// 岗位录入、条件预演、候选池复查的 API 契约。off 只存在于浏览器编辑阶段。
import type { JDProfile } from "./index";

export type Priority = "required" | "preferred" | "interview";
export type DraftMode = "ai" | "template";
export interface Criterion { label: string; level: Priority }
export interface Option {
  label: string;
  level: Priority | "off";
  suggested?: boolean;
  reason?: string;
}
export interface Draft {
  mode: DraftMode;
  title: string;
  revised_text: string;
  profile: JDProfile;
  options: Option[];
}
export interface Confirmation {
  version: DraftMode | "original";
  title: string;
  jd_text: string;
  revised_text: string;
  criteria: Criterion[];
  profile: JDProfile;
}
interface Counts { found: number; negative: number; unknown: number }
type Coverage = "found" | "unknown" | "negative" | "none";
export interface Impact {
  changed: number;
  changes: { candidate_id: string; name: string; before: Coverage; after: Coverage; labels: string[] }[];
  total: number;
  conditions: Record<string, Counts>;
  all_required: Counts;
}

export interface ScreenRow {
  candidate_id: string;
  name: string;
  matched: string[];
  matched_clues?: string[];
  extra_matches: string[];
  negative: string[];
  reason: string;
  unverified: string[];
  original: boolean;
  project: boolean;
  excerpt: string;
  source: string;
  tied: boolean;
  included: boolean;
  pinned: boolean;
}
export interface ScreenPlan {
  budget: number;
  default_budget: number;
  scoring_limit?: number | null;
  total: number;
  duplicate_groups?: string[][];
  one_per_resume?: boolean;
  condition_notes?: string[];
  has_conditions: boolean;
  model_mode: "local" | "cloud";
  recommended: string[];
  fingerprint: string;
  rows: ScreenRow[];
  added: string[];
  displaced: string[];
}
export interface ScreenChoice { pinned_ids: string[]; fingerprint: string; one_per_resume?: boolean; scoring_limit?: number }
export interface ScreenAdvice {
  reviewed: string[];
  suggestions: { candidate_id: string; excerpt: string; reason: string }[];
}

// 调整排名使用当前批次的评分。请求中不传分数，后端会对照自己保留的完整评分复算名单。
export type OrderPriority = "total" | "technical_skills" | "project_relevance" | "experience";
export interface ReviewRule {
  priority: OrderPriority;
  one_per_resume: boolean;
  excluded_ids: string[];
}
export interface ReviewRequest extends ReviewRule {
  source_status: "completed" | "pending_review";
  limit: number;
  expected_ids: string[];
  draft_ids: string[];
}
export interface AppliedReview extends ReviewRule {
  parent_thread_id: string;
  draft_ids?: string[] | null;
  added: string[];
  displaced: string[];
}
