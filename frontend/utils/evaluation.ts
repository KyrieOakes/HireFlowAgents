// 评测页公用的展示逻辑。所有数字都来自公开快照，空值不能被解释为 0 或通过。
import type { EvaluationCase, EvaluationDashboard, EvaluationReview, ReviewVerdict } from "../types/evaluation";

export const VERDICTS: Record<ReviewVerdict, string> = {
  supported: "有依据", unsupported: "依据不足", not_applicable: "不适用",
};

const ISSUE_TEXT: Record<string, string> = {
  missing_as_negative: "把“没写”当成“不会”",
  profile_source_mismatch: "把估算年限当成事实",
  unsupported_seniority: "资历判断缺少依据",
  capability_overreach: "从一次经历推断整体能力",
};

/** 保留后端类型用于筛选和导出，给阅读者展示更短的中文。 */
export function issueName(type: string, label: string) {
  return ISSUE_TEXT[type] || label;
}

/** 同一比例在各视图保持一致。没有合格者时，召回率不能写成 0%。 */
export function percent(rate: number | null | undefined, digits = 0) {
  return rate == null ? "不适用" : `${(rate * 100).toFixed(digits)}%`;
}

/** 按预设等级找出应该进入下一轮的人，单列关键词初筛漏掉的样本。 */
export function caseStats(item: EvaluationCase) {
  const qualified = item.candidates.filter(candidate => candidate.grade >= 2);
  const missed = qualified.filter(candidate => !candidate.recalled);
  return {
    qualified: qualified.length, kept: qualified.length - missed.length,
    pool: item.candidates.filter(candidate => candidate.recalled).length,
    missed,
  };
}

/** 优先展示可以定位原文、但推论站不住的反例。按关联编号选择，不依赖行序号。 */
export function exampleFor(data: EvaluationDashboard, issue: string) {
  const records = data.reviews.filter(record => record.verdict === "unsupported" && record.issue_type === issue);
  const matching = records.find(record => data.review.citations?.some(citation =>
    citation.valid && citation.candidate_id === record.candidate_id && citation.claim_id === record.claim_id));
  return matching || records[0];
}

export interface ReviewFilters {
  query: string;
  verdict: ReviewVerdict | "all";
  candidate: string;
  issue: string;
  criticalOnly: boolean;
}

export const initialFilters: ReviewFilters = {
  query: "", verdict: "all", candidate: "all", issue: "", criticalOnly: false,
};

/** 搜索涵盖原文、结论、判定与编号，屏幕和导出共用这一份结果。 */
export function filterReviews(reviews: EvaluationReview[], filters: ReviewFilters) {
  const { verdict, candidate, issue, criticalOnly } = filters;
  const query = filters.query.trim().toLowerCase();
  const byNumber = query.match(/^(?:第|#)?(\d+)条?$/);
  return reviews.filter(record => {
    if (verdict !== "all" && record.verdict !== verdict) return false;
    if (candidate !== "all" && record.candidate_id !== candidate) return false;
    if (issue && record.issue_type !== issue) return false;
    if (criticalOnly && !(record.critical && record.verdict === "unsupported")) return false;
    if (byNumber) return record.number === Number(byNumber[1]);
    const text = [record.text, record.reason, record.candidate_id, ...record.source_excerpts].join(" ");
    return text.toLowerCase().includes(query);
  });
}

/** 在只读接口中核对快照汇总与明细。文件损坏时返回不可用，避免展示自相矛盾的数字。 */
export function validDashboard(data: EvaluationDashboard) {
  const { scope, review, reviews, dataset, comparison } = data;
  if (data.schema_version !== "1.1" || scope?.dataset_kind !== "synthetic" || scope.reviewer_type !== "ai"
    || scope.formal_labels !== false || dataset?.annotation_source !== "synthetic_assertions"
    || !comparison?.before || !comparison.after || !Array.isArray(reviews) || !review
    || reviews.length !== review.total || review.total !== review.supported + review.unsupported + review.not_applicable
    || !Array.isArray(dataset.cases) || dataset.cases.length !== scope.dataset_cases
    || dataset.cases.reduce((sum, item) => sum + item.candidates.length, 0) !== scope.dataset_pairs
    || dataset.cases.find(item => item.case_id === scope.reviewed_case_id)?.candidates.length !== scope.reviewed_candidates) return false;

  const applicable = review.supported + review.unsupported;
  const unsupported = reviews.filter(row => row.verdict === "unsupported");
  if (reviews.some(row => row.reviewer_type !== "ai" || row.case_id !== scope.reviewed_case_id || row.prediction_hash !== data.lineage.prediction_hash)
    || new Set(reviews.map(row => row.claim_id)).size !== reviews.length
    || review.supported !== reviews.filter(row => row.verdict === "supported").length
    || review.unsupported !== unsupported.length
    || review.not_applicable !== reviews.filter(row => row.verdict === "not_applicable").length
    || review.critical_unsupported !== unsupported.filter(row => row.critical).length
    || review.faithfulness !== (applicable ? review.supported / applicable : null)
    || review.issue_breakdown.reduce((sum, item) => sum + item.count, 0) !== unsupported.length
    || review.issue_breakdown.some(item => item.count !== unsupported.filter(row => row.issue_type === item.type).length)) return false;

  // 旧快照只保存了引用比例。新快照的每一条引用都必须能和汇总对上。
  const citations = review.citations;
  if (citations === undefined) return true;
  if (!Array.isArray(citations) || citations.some(item => typeof item.valid !== "boolean")) return false;
  const valid = citations.filter(item => item.valid).length;
  return review.citation_source_validity === (citations.length ? valid / citations.length : null);
}

/** 新的复查实验必须来自正在展示的快照，不能串用样本、重复入围或扩大名额。 */
export function withScreeningResults(cases: EvaluationCase[], expectedHash: string, result: unknown): EvaluationCase[] {
  const record = result as { source_sha256?: string; recommended?: Record<string, unknown> } | null;
  const entries = record?.recommended;
  if (!entries || record?.source_sha256 !== expectedHash || Object.keys(entries).length !== cases.length) return cases;
  const valid = cases.every(item => {
    const ids = entries[item.case_id];
    const known = new Set(item.candidates.map(person => person.candidate_id));
    return Array.isArray(ids) && ids.length === caseStats(item).pool && ids.length === new Set(ids).size
      && ids.every(id => typeof id === "string" && known.has(id));
  });
  return valid ? cases.map(item => ({ ...item, reviewed_ids: entries[item.case_id] as string[] })) : cases;
}
