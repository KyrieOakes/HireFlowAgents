// 评测页的只读数据契约：展示数值与Python发布快照一一对应。

export type ReviewVerdict = "supported" | "unsupported" | "not_applicable";

export interface EvaluationReview {
  number: number;
  case_id: string;
  repetition: number;
  prediction_hash: string;
  candidate_id: string;
  claim_id: string;
  text: string;
  fields: string[];
  verdict: ReviewVerdict;
  reviewer: string;
  reviewer_type: "ai";
  reviewer_model: string;
  rubric_version: string;
  reason: string;
  critical: boolean;
  source_excerpts: string[];
  issue_type: string;
  issue_label: string;
}

// 引用按条核对，同一句结论可能关联多条引用，不能把两个分母混用。
export interface CitationCheck {
  candidate_id: string;
  claim_id: string | null;
  text: string;
  valid: boolean;
}

export interface RankingMetrics {
  shortlist_count?: number;
  correct_abstention?: boolean | null;
  precision_at_k: number | null;
  ndcg_at_k: number | null;
  prescreen_recall: number | null;
  shortlist_precision: number | null;
  shortlist_recall: number | null;
  relevant_count: number;
}

export interface EvaluationCandidate {
  candidate_id: string;
  resume_text: string;
  grade: number;
  label_rationale: string;
  recalled: boolean;
  profile: {
    name?: string;
    skills?: string[];
    estimated_years_of_experience?: number | null;
    projects?: { name: string; description: string; technologies?: string[] }[];
    education?: unknown[];
    work_experience?: unknown[];
  } | null;
}

export interface EvaluationCase {
  // 仅在独立复查快照与原实验逐项一致时，由只读接口补充入围编号。
  reviewed_ids?: string[];
  case_id: string;
  job_id: string;
  title: string;
  description: string;
  jd_text: string;
  jd_profile: { required_skills?: string[]; experience_requirements?: string } | null;
  k: number;
  baseline: RankingMetrics;
  candidates: EvaluationCandidate[];
}

export interface ExperimentStage {
  experiment_id: string;
  label: string;
  candidate_count: number;
  score_issues: number;
  ranking: RankingMetrics;
  duration_seconds: number;
  output_sources: { llm: number; rule_fallback: number; unknown: number };
  configuration: { model?: string; model_mode?: string; input_mode?: string; [key: string]: unknown };
  created_at: string;
}

export interface EvaluationDashboard {
  schema_version: "1.1";
  snapshot_id: string;
  published_at: string;
  scope: { dataset_kind: "synthetic"; reviewer_type: "ai"; reviewed_case_id: string; reviewed_candidates: number; dataset_cases: number; dataset_pairs: number; formal_labels: false };
  review: {
    supported: number; unsupported: number; not_applicable: number; total: number;
    coverage: number; faithfulness: number | null; citation_source_validity: number | null;
    critical_unsupported: number; quality_pass: boolean | null; method: string;
    human_faithfulness: null; reviewer: string; rubric_version: string;
    // 兼容旧版 1.1 快照。缺少明细时只显示实际已有的汇总。
    citations?: CitationCheck[];
    minimum_support?: number;
    minimum_precision?: number | null;
    issue_breakdown: { type: string; label: string; count: number }[];
  };
  comparison: {
    before: ExperimentStage;
    after: ExperimentStage;
    score_example?: {
      candidate_id: string; positive: number; maximum: number; penalty: number; total: number;
      dimensions: { key: string; points: number; maximum: number }[];
    } | null;
  };
  baseline: { experiment_id: string; unique_jobs: number; attempted_runs: number; failed_runs: number };
  dataset: { dataset_id: string; version: string; sha256: string; annotation_source: string; cases: EvaluationCase[] };
  reviews: EvaluationReview[];
  verification: { passed: number; warnings: number; command: string; elapsed_seconds: number; checked_at: string } | null;
  lineage: { reviewed_experiment: string; prediction_hash: string; source_code_sha256: string; git_commit: string; source_experiments: Record<string, string> };
  method: { formula: string; scope_note: string; compound_rule: string; upstream_note: string; citation_note: string; limits: string[] };
}
