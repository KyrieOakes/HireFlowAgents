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
  total: number;
  has_conditions: boolean;
  model_mode: "local" | "cloud";
  recommended: string[];
  fingerprint: string;
  rows: ScreenRow[];
  added: string[];
  displaced: string[];
}
export interface ScreenChoice { pinned_ids: string[]; fingerprint: string }
export interface ScreenAdvice {
  reviewed: string[];
  suggestions: { candidate_id: string; excerpt: string; reason: string }[];
}
