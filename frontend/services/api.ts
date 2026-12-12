// ================================================================
// HireFlow API 服务层
// 封装所有后端 API 请求，统一处理 URL、JSON 解析和错误
// ================================================================

import type {
  Job,
  JDProfile,
  Candidate,
  CandidateProfile,
  RankingResult,
  MatchDetail,
  InterviewQuestion,
  InterviewEvaluation,
  EmailDraft,
  WorkflowResponse,
  WorkflowStartResponse,
  WorkflowProgressEvent,
  WorkflowResumeAction,
} from "@/types";

import type { Confirmation, Criterion, Draft, Impact, ReviewRequest, Option, ScreenAdvice, ScreenChoice, ScreenPlan } from "@/types/selection";

// --- 配置 ---
// NEXT_PUBLIC_API_BASE_URL 从环境变量读取，默认指向本地后端
const BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";

// --- 工具函数 ---

/** 统一 fetch + 错误处理 */
async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const url = `${BASE_URL}${path}`;
  const res = await fetch(url, {
    headers: options?.body instanceof FormData ? undefined : { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    const detail = await res.json().then((d) => d.detail).catch(() => `${res.status} ${res.statusText}`);
    if (Array.isArray(detail)) {
      const message = String(detail[0]?.msg || "").replace(/^Value error, /, "");
      throw new Error(/[\u4e00-\u9fff]/.test(message) ? message : "请检查输入内容是否完整、长度是否合适。");
    }
    throw new Error(typeof detail === "string" ? detail : "请求未完成，请稍后重试。");
  }
  return res.json();
}

// ================================================================
// 岗位 API
// ================================================================

/** 获取所有岗位 */
export async function listJobs(): Promise<Job[]> {
  return request<Job[]>("/jobs/");
}

/** 上传/创建岗位 */
export async function uploadJob(jdText: string, title?: string): Promise<{ job_id: string; title: string | null; message: string }> {
  return request("/jobs/upload", {
    method: "POST",
    body: JSON.stringify({ jd_text: jdText, title }),
  });
}

/** 文件只用于识别。边界由浏览器按 FormData 自动生成。 */
export function extractJob(file: File, signal: AbortSignal) {
  const body = new FormData();
  body.append("file", file);
  return request<{ text: string; pages: number; ocr_pages: number[] }>("/jobs/extract", { method: "POST", body, signal });
}

/** 草稿仅用于对比。保存选中版本才会产生岗位。 */
export function previewJob(title: string, jd_text: string, signal: AbortSignal) {
  return request<Draft>("/jobs/preview", { method: "POST", body: JSON.stringify({ title, jd_text }), signal });
}

/** 用户改过整理稿后用本地规则重新核对技术词，不产生第二次模型调用。 */
export function checkEditedDraft(title: string, jd_text: string, draft: Draft, signal: AbortSignal) {
  const { revised_text, profile } = draft;
  return request<Option[]>("/jobs/options", {
    method: "POST", body: JSON.stringify({ title, jd_text, revised_text, profile }), signal,
  });
}

/** 只在最后一步创建岗位，未采用的建议不会作为条件提交。 */
export function confirmJob(input: Confirmation) {
  return request<Job>("/jobs/confirm", { method: "POST", body: JSON.stringify(input) });
}

/** 调整已有岗位，已结束的匹配结果不会因此重算。 */
export function updateCriteria(jobId: string, criteria: Criterion[]) {
  return request<Job>(`/jobs/${jobId}/criteria`, { method: "PATCH", body: JSON.stringify({ criteria }) });
}

/** 初次只取统计。主动展开时才请求状态变化的名单，不会启动一次真实匹配。 */
export function previewImpact(criteria: Criterion[], initial_required: string[], include_changes: boolean, signal: AbortSignal) {
  return request<Impact>("/jobs/impact", {
    method: "POST", body: JSON.stringify({ criteria, initial_required, include_changes }), signal,
  });
}

/** 解析岗位 */
export async function parseJob(jobId: string): Promise<{ job_id: string; jd_profile: JDProfile }> {
  return request(`/jobs/${jobId}/parse`, { method: "POST" });
}

/** 获取岗位详情 */
export async function getJob(jobId: string): Promise<Job> {
  return request(`/jobs/${jobId}`);
}

/** 人工修改岗位名称，并同步后端结构化 JD */
export async function updateJobTitle(
  jobId: string,
  title: string,
): Promise<{ job_id: string; title: string; jd_profile?: JDProfile | null; message: string }> {
  return request(`/jobs/${jobId}`, {
    method: "PATCH",
    body: JSON.stringify({ title }),
  });
}

// ================================================================
// 简历 API
// ================================================================

/** 获取所有候选人 */
export async function listCandidates(): Promise<Candidate[]> {
  return request<Candidate[]>("/resumes/");
}

/** 上传简历文本 */
export async function uploadResume(
  resumeText: string,
  name?: string,
  filename?: string,
): Promise<{ candidate_id: string; name: string | null; message: string }> {
  return request("/resumes/upload", {
    method: "POST",
    body: JSON.stringify({ resume_text: resumeText, name, filename }),
  });
}

/** 解析简历 */
export async function parseResume(candidateId: string): Promise<{
  candidate_id: string;
  profile: CandidateProfile;
  rag_indexed: boolean;
  rag_index_warning: string | null;
}> {
  return request(`/resumes/${candidateId}/parse`, { method: "POST" });
}

/** 只重建简历证据索引，保留已经解析的画像，避免重复调用大模型。 */
export async function reindexResume(candidateId: string): Promise<{ candidate_id: string; rag_indexed: boolean }> {
  return request(`/resumes/${candidateId}/index`, { method: "POST" });
}

/** 上传 PDF/DOCX/TXT 简历文件 (multipart) */
export async function uploadResumeFile(
  file: File,
  name?: string,
): Promise<{ candidate_id: string; name: string; filename: string; text_length: number; text_preview: string; message: string }> {
  const formData = new FormData();
  formData.append("file", file);
  if (name) formData.append("name", name);
  const url = `${BASE_URL}/resumes/upload-file`;
  const res = await fetch(url, { method: "POST", body: formData });
  if (!res.ok) {
    const detail = await res.json().then((d) => d.detail).catch(() => `${res.status}`);
    throw new Error(typeof detail === "string" ? detail : "上传失败");
  }
  return res.json();
}

/** 获取候选人详情 */
export async function getCandidate(candidateId: string): Promise<Candidate> {
  return request(`/resumes/${candidateId}`);
}

/** 人工修改候选人姓名，并同步后端结构化画像 */
export async function updateCandidateName(
  candidateId: string,
  name: string,
): Promise<{ candidate_id: string; name: string; profile?: CandidateProfile | null; message: string }> {
  return request(`/resumes/${candidateId}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

// ================================================================
// 匹配 API
// ================================================================

/** 初筛预览无需调用模型，AI 复查则由 HR 单独操作。 */
export function previewScreening(job_id: string, limit: number, signal: AbortSignal, one_per_resume = false, scoring_limit?: number) {
  return request<ScreenPlan>("/workflow/screening", { method: "POST", body: JSON.stringify({ job_id, limit, one_per_resume, scoring_limit }), signal });
}

export function reviewScreening(job_id: string, limit: number, fingerprint: string, signal: AbortSignal, one_per_resume = false, scoring_limit?: number) {
  return request<ScreenAdvice>("/workflow/screening/ai", {
    method: "POST", body: JSON.stringify({ job_id, limit, fingerprint, one_per_resume, scoring_limit }), signal,
  });
}

/** 人工调整只在已有打分中重排，直接返回待确认的新版本。 */
export function reorderWorkflow(threadId: string, order: ReviewRequest) {
  return request<WorkflowResponse>(`/workflow/${encodeURIComponent(threadId)}/rerank`, {
    method: "POST", body: JSON.stringify(order),
  });
}

/** 启动 LangGraph 主匹配流程，并运行到证据审核或最终排名审核中断点。 */
export async function startMatchingWorkflow(
  jobId: string,
  limit: number = 0,
  choice?: ScreenChoice,
): Promise<WorkflowStartResponse> {
  return request("/workflow/run", {
    method: "POST",
    body: JSON.stringify({ job_id: jobId, limit, ...choice }),
  });
}

/**
 * 订阅一次后台匹配任务的 SSE：progress 事件实时更新页面，result 事件结束 Promise。
 * EventSource 会在短暂断网时按浏览器标准自动重连，后端则会回放尚未接收的事件。
 */
export function streamMatchingWorkflow(
  threadId: string,
  onProgress: (event: WorkflowProgressEvent) => void,
  signal?: AbortSignal,
): Promise<WorkflowResponse> {
  return new Promise((resolve, reject) => {
    const source = new EventSource(`${BASE_URL}/workflow/${threadId}/events`);
    let settled = false;

    const close = () => {
      source.close();
      signal?.removeEventListener("abort", handleAbort);
    };

    const handleAbort = () => {
      if (settled) return;
      settled = true;
      close();
      reject(new DOMException("匹配进度订阅已取消", "AbortError"));
    };

    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data);
        if (event.type === "progress") {
          onProgress(event as WorkflowProgressEvent);
          return;
        }
        if (event.type === "result") {
          settled = true;
          close();
          resolve(event.response as WorkflowResponse);
        }
      } catch {
        // 单条格式异常不能关闭整个流；后续事件仍可能包含最终结果。
      }
    };

    source.onerror = () => {
      // CONNECTING 表示浏览器正在自动重连；只有明确 CLOSED 才交给页面报错。
      if (!settled && source.readyState === EventSource.CLOSED) {
        settled = true;
        close();
        reject(new Error("实时进度连接已关闭，请尝试恢复该任务"));
      }
    };

    signal?.addEventListener("abort", handleAbort, { once: true });
    if (signal?.aborted) handleAbort();
  });
}

/** 提交人工决定，让 LangGraph 从 PostgreSQL checkpoint 恢复执行。 */
export async function resumeMatchingWorkflow(
  threadId: string,
  action: WorkflowResumeAction,
  selectedCandidateIds: string[] = [],
  comment: string = "",
): Promise<WorkflowStartResponse> {
  return request(`/workflow/${threadId}/resume`, {
    method: "POST",
    body: JSON.stringify({
      action,
      selected_candidate_ids: selectedCandidateIds,
      comment,
    }),
  });
}

/** 读取持久化工作流，页面刷新后仍可恢复审核现场。 */
export async function getMatchingWorkflowState(threadId: string): Promise<WorkflowResponse> {
  return request(`/workflow/${threadId}/state`);
}

/** 获取排名结果 (limit=0 返回全部) */
export async function getRanking(jobId: string, limit: number = 0): Promise<RankingResult> {
  const params = limit > 0 ? `?limit=${limit}` : "";
  return request(`/jobs/${jobId}/ranking${params}`);
}

/** 获取单个候选人详细评分 */
export async function getMatchDetail(jobId: string, candidateId: string): Promise<MatchDetail> {
  return request(`/jobs/${jobId}/candidates/${candidateId}/detail`);
}

// ================================================================
// 面试 / 评价 / 邮件 API
// ================================================================

/** 生成候选人的面试问题 */
export async function generateInterviewQuestions(
  jobId: string,
  candidateId: string,
): Promise<{ job_id: string; candidate_id: string; questions: InterviewQuestion[] }> {
  return request(`/jobs/${jobId}/candidates/${candidateId}/questions`, {
    method: "POST",
  });
}

/** 获取候选人的面试问题 */
export async function getInterviewQuestions(
  jobId: string,
  candidateId: string,
): Promise<{ job_id: string; candidate_id: string; questions: InterviewQuestion[] }> {
  return request(`/jobs/${jobId}/candidates/${candidateId}/questions`);
}

/** 提交面试反馈并生成结构化评价 */
export async function submitInterviewEvaluation(
  jobId: string,
  candidateId: string,
  interviewFeedback: string,
): Promise<{ job_id: string; candidate_id: string; evaluation: InterviewEvaluation }> {
  return request(`/jobs/${jobId}/candidates/${candidateId}/evaluate`, {
    method: "POST",
    body: JSON.stringify({ interview_feedback: interviewFeedback }),
  });
}

/** 获取候选人的结构化面试评价 */
export async function getInterviewEvaluation(
  jobId: string,
  candidateId: string,
): Promise<{
  job_id: string;
  candidate_id: string;
  feedback_text: string;
  evaluation: InterviewEvaluation | null;
  final_recommendation: string | null;
}> {
  return request(`/jobs/${jobId}/candidates/${candidateId}/evaluation?allow_empty=true`);
}

/** 生成 HR 邮件草稿 */
export async function createEmailDraft(
  jobId: string,
  candidateId: string,
  emailType: "interview_invite" | "rejection" | "follow_up" | "next_round",
): Promise<EmailDraft & { job_id: string; candidate_id: string; message?: string }> {
  return request(`/jobs/${jobId}/candidates/${candidateId}/email-draft`, {
    method: "POST",
    body: JSON.stringify({ email_type: emailType }),
  });
}

/** 获取候选人的邮件草稿列表 */
export async function getEmailDrafts(
  jobId: string,
  candidateId: string,
): Promise<{ job_id: string; candidate_id: string; drafts: EmailDraft[] }> {
  return request(`/jobs/${jobId}/candidates/${candidateId}/email-draft`);
}

/** 批准邮件草稿；系统只改状态，不发送邮件 */
export async function approveEmailDraft(emailId: string): Promise<{ email_id: string; status: string; message: string }> {
  return request(`/email-drafts/${emailId}/approve`, { method: "POST" });
}

// ================================================================
// 删除 API
// ================================================================

/** 删除岗位 */
export async function deleteJob(jobId: string): Promise<{ message: string }> {
  return request(`/jobs/${jobId}`, { method: "DELETE" });
}

/** 删除候选人 */
export async function deleteCandidate(candidateId: string): Promise<{ message: string }> {
  return request(`/resumes/${candidateId}`, { method: "DELETE" });
}
