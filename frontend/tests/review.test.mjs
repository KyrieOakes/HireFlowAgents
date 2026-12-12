// 用合成记录检查前端预览和服务端共用的排序约定，不发送请求。
import test from "node:test";
import assert from "node:assert/strict";
import { previewOrder, scoredGroups } from "../utils/review.ts";
import { selectionFor } from "../utils/selection.ts";

const candidates = [..."ABCDEFG"].map((id, i) => ({
  candidate_id: id,
  total_score: [90, 84, 83, 79, 69.2, 67, 52][i],
  dimension_scores: { project_relevance: [11, 14, 18, 15, 16, 20, 13][i], technical_skills: 24, experience: 9 },
}));
const prior = [..."ABCDE"];
const groups = [["B", "E"]];
const rule = { priority: "total", one_per_resume: false, excluded_ids: [] };

/** 同一份数据分别预览几种操作，验证不会修改原记录或已确认名单。 */
function preview(options = {}, limit = 5, pool = candidates) {
  return previewOrder(pool, prior, groups, { ...rule, ...options }, limit);
}

test("名额之外仍有名次，分差保留一位小数，未变更时不创建副本", () => {
  const result = preview();
  assert.equal(result.entries[5].position, 6);
  assert.equal(result.entries[5].rank, undefined);
  assert.equal(result.gap, 2.2);
  assert.equal(result.changed, false);
  assert.deepEqual(result.ids, prior);
  assert.deepEqual(result.suggested, prior);
  const tied = candidates.map(r => r.candidate_id === "E" ? {...r, total_score: 67} : r);
  assert.equal(preview({}, 5, tied).gap, 0);
  assert.deepEqual(preview({}, 5, tied).ids, prior);
});

test("同文占位、主动暂缓与恢复都可预览", () => {
  const one = preview({one_per_resume: true});
  assert.deepEqual(one.ids, [..."ABCDF"]);
  assert.deepEqual(one.added, ["F"]);
  assert.deepEqual(one.displaced, ["E"]);
  assert.equal(one.entries.find(e => e.id === "E").sameAs, "B");
  const reverse = preview({one_per_resume: true, excluded_ids: ["B"]});
  assert.deepEqual(reverse.ids, [..."ACDEF"]);
  assert.deepEqual(preview({excluded_ids: ["E"]}).ids, one.ids);
  assert.deepEqual(preview().ids, prior);
  assert.deepEqual(preview({excluded_ids: [..."ABCDEFG"]}).ids, []);
});

test("同一组在名额外也不重复计名次，未评分的记录不参与复核", () => {
  const duplicates = scoredGroups([["G", "F", "X"], ["Y", "Z"], ["B", "K"]], candidates);
  assert.deepEqual(duplicates, [["G", "F"]]);
  const result = previewOrder(candidates, prior, duplicates, {...rule, one_per_resume: true}, 5);
  assert.equal(result.entries.find(e => e.id === "G").sameAs, "F");
  assert.equal(result.entries.find(e => e.id === "F").position, 6);
});

test("按项目分优先时分数保持原值，总分差不误导，技术同分按总分排序", () => {
  const result = preview({priority: "project_relevance"});
  assert.deepEqual(result.ids, [..."FCEDB"]);
  assert.equal(result.entries[0].row.total_score, 67);
  assert.equal(result.gap, undefined);
  assert.equal(preview({priority: "technical_skills"}).changed, false);
  assert.deepEqual(candidates.map(r => r.candidate_id), [..."ABCDEFG"]);
});

test("查看全部不改变建议线，低于建议线的人可人工选择", () => {
  const result = preview({}, 0);
  assert.deepEqual(result.ids, [..."ABCDEFG"]);
  assert.deepEqual(result.suggested, [..."ABCDEF"]);
  assert.equal(result.gap, undefined);
});

test("初筛改选相同正文的另一条，仅替换本组", () => {
  const plan = {budget: 4, recommended: [..."ABCD"], duplicate_groups: groups, one_per_resume: true};
  assert.deepEqual([...selectionFor(plan, ["E"])], [..."EACD"]);
  assert.deepEqual([...selectionFor(plan, ["F", "E"])], [..."FEAC"]);
  assert.deepEqual([...selectionFor(plan, [])], [..."ABCD"]);
});
