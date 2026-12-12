// 使用公开合成报告验证展示逻辑。Node.js 原生支持 TypeScript 时可直接运行 node --test tests/*.mjs。
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  caseStats, exampleFor, filterReviews, initialFilters, percent, validDashboard, withScreeningResults,
} from "../utils/evaluation.ts";

const data = JSON.parse(readFileSync(new URL("../../evaluation/published/dashboard.json", import.meta.url), "utf8"));

test("不同分母分别核对，能定位原文的引用也可能得出没有依据的结论", () => {
  assert.equal(validDashboard(data), true);
  assert.equal(percent(data.review.faithfulness, 1), "43.9%");
  assert.equal(percent(data.review.citation_source_validity), "50%");
  const row = exampleFor(data, "missing_as_negative");
  assert.equal(row.number, 27);
  assert.equal(row.verdict, "unsupported");
  assert.equal(data.review.citations.find(item => item.claim_id === row.claim_id).valid, true);
  assert.equal(exampleFor(data, "not-a-category"), undefined);
});

test("同义表达漏掉三人，合格者不足与无人合格分开处理", () => {
  const [regular, semantic, none, few] = data.dataset.cases.map(caseStats);
  assert.deepEqual([regular.kept, regular.qualified], [5, 5]);
  assert.equal(semantic.pool, 15);
  assert.deepEqual(semantic.missed.map(row => row.candidate_id), ["S2-16", "S2-17", "S2-18"]);
  assert.equal(none.qualified, 0);
  assert.equal(percent(data.dataset.cases[2].baseline.prescreen_recall), "不适用");
  assert.equal(percent(0), "0%");
  assert.equal(few.qualified, 2);
  assert.equal(few.kept, 2);
});

test("核验列表支持问题类型、候选人、原文、关键问题及编号组合搜索", () => {
  const select = filters => filterReviews(data.reviews, { ...initialFilters, ...filters });
  assert.equal(select({ verdict: "unsupported" }).length, 32);
  assert.equal(select({ criticalOnly: true }).length, 31);
  assert.equal(select({ issue: "missing_as_negative" }).length, 21);
  assert.equal(select({ query: "第27条", candidate: "S4-03", issue: "missing_as_negative" })[0].number, 27);
  assert.equal(select({ query: "#04" })[0].number, 4);
  assert.deepEqual(select({ query: "27", verdict: "supported" }), []);
  assert.ok(select({ query: "技能: excel" }).length > 0);
  assert.equal(select({ candidate: "__ranking__" }).length, 1);
});

test("拒绝篡改判定、引用、样本范围、数据来源和分母", () => {
  for (const change of [
    copy => { copy.review.faithfulness = .99; },
    copy => { copy.review.citations[0].valid = !copy.review.citations[0].valid; },
    copy => { copy.reviews[0].verdict = "unsupported"; },
    copy => { copy.reviews[1] = copy.reviews[0]; },
    copy => { copy.reviews[0].reviewer_type = "human"; },
    copy => { copy.reviews[0].prediction_hash = "other"; },
    copy => { copy.scope.dataset_pairs += 1; },
    copy => { copy.scope.dataset_kind = "real"; },
    copy => { copy.scope.reviewed_candidates = 48; },
    copy => { copy.dataset.annotation_source = "private"; },
  ]) {
    const copy = structuredClone(data);
    change(copy);
    assert.equal(validDashboard(copy), false);
  }
});

test("旧快照仍可浏览，无引用明细时不假设分母", () => {
  const copy = structuredClone(data);
  delete copy.review.citations;
  delete copy.review.minimum_support;
  delete copy.comparison.score_example;
  assert.equal(validDashboard(copy), true);
  assert.equal(exampleFor(copy, "missing_as_negative").verdict, "unsupported");
});

test("复查实验只展示同一份快照、相同人数且无重复编号的结果", () => {
  const source = readFileSync(new URL("../../evaluation/published/dashboard.json", import.meta.url));
  const sha = createHash("sha256").update(source).digest("hex");
  const report = JSON.parse(readFileSync(new URL("../../evaluation/published/screening.json", import.meta.url), "utf8"));
  const cases = data.dataset.cases;
  const next = withScreeningResults(cases, sha, report);
  assert.notEqual(next, cases);
  assert.equal(next[1].reviewed_ids.length, 15);
  assert.equal(caseStats(next[1]).kept, 0);
  assert.equal(caseStats(next[1]).missed.filter(c => next[1].reviewed_ids.includes(c.candidate_id)).length, 3);
  assert.equal(withScreeningResults(cases, "过时", report), cases);
  const ids = report.recommended.semantic_recall;
  ids[1] = ids[0];
  assert.equal(withScreeningResults(cases, sha, report), cases);
  ids[1] = "其他样例的编号";
  assert.equal(withScreeningResults(cases, sha, report), cases);
  ids.pop();
  assert.equal(withScreeningResults(cases, sha, report), cases);
});
