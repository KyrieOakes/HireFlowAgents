// ================================================================
// 单候选人面试工作台
// 负责加载并隔离一个 jobId + candidateId 下的面试题、评价和邮件草稿。
// ================================================================

import { Avatar, Icon, Ring } from "@/components/Workspace";
import { interviewRecommendation } from "@/utils/displayZh";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type {
  Candidate,
  EmailDraft,
  InterviewEvaluation,
  InterviewQuestion,
  Job,
  MatchDetail,
} from "@/types";
import {
  approveEmailDraft,
  createEmailDraft,
  generateInterviewQuestions,
  getCandidate,
  getEmailDrafts,
  getInterviewEvaluation,
  getInterviewQuestions,
  getJob,
  getMatchDetail,
  submitInterviewEvaluation,
} from "@/services/api";
import ErrorMessage from "@/components/ErrorMessage";
import LoadingButton from "@/components/LoadingButton";
import Modal from "@/components/Modal";
import { MatchDetailContent } from "@/components/ScoreBar";
import StatusBadge from "@/components/StatusBadge";


/** 邮件类型使用固定联合类型，防止把任意字符串提交给后端。 */
type EmailType = "interview_invite" | "rejection" | "follow_up" | "next_round";


interface Props {
  /** 当前岗位 ID。 */
  jobId: string;
  /** 当前候选人 ID。 */
  candidateId: string;
  /** 返回名单页时需要恢复的 LangGraph checkpoint。 */
  returnThreadId?: string;
}


/**
 * 展示单个候选人的完整面试生命周期。
 * 路由参数变化时会先清空旧状态，再重新从数据库加载，避免显示上一位候选人的内容。
 */
export default function InterviewWorkspace({ jobId, candidateId, returnThreadId = "" }: Props) {
  const [job, setJob] = useState<Job | null>(null);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [detail, setDetail] = useState<MatchDetail | null>(null);
  const [questions, setQuestions] = useState<InterviewQuestion[]>([]);
  const [evaluation, setEvaluation] = useState<InterviewEvaluation | null>(null);
  const [drafts, setDrafts] = useState<EmailDraft[]>([]);
  const [feedback, setFeedback] = useState("");
  const [emailType, setEmailType] = useState<EmailType>("interview_invite");
  const [pageLoading, setPageLoading] = useState(true);
  const [stageLoading, setStageLoading] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [scoreModalOpen, setScoreModalOpen] = useState(false);
  // React state 更新不是同步锁，因此额外用 Set 防止用户快速双击造成重复的大模型调用。
  const actionLocksRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;

    /** 从后端恢复当前候选人已经保存的全部面试数据。 */
    async function loadWorkspace() {
      setPageLoading(true);
      setError(null);
      // 路由切换后立即清空旧候选人的信息，不能等新请求返回后再覆盖。
      setJob(null);
      setCandidate(null);
      setDetail(null);
      setQuestions([]);
      setEvaluation(null);
      setDrafts([]);
      setFeedback("");
      setScoreModalOpen(false);
      setStep(0);

      try {
        // 基础信息、匹配详情、历史问题和邮件互不依赖，可以并发读取以缩短等待时间。
        const [jobData, candidateData, matchData, questionData, draftData] = await Promise.all([
          getJob(jobId),
          getCandidate(candidateId),
          getMatchDetail(jobId, candidateId),
          getInterviewQuestions(jobId, candidateId),
          getEmailDrafts(jobId, candidateId),
        ]);
        if (cancelled) return;

        setJob(jobData);
        setCandidate(candidateData);
        setDetail(matchData);
        setQuestions(questionData.questions);
        setDrafts(draftData.drafts);

        // “尚无评价”是新候选人的正常状态，因此不能让 404 阻断整个工作台。
        try {
          const evaluationData = await getInterviewEvaluation(jobId, candidateId);
          if (!cancelled) {
            setEvaluation(evaluationData.evaluation);
            setFeedback(evaluationData.feedback_text || "");
          }
        } catch (evaluationError: any) {
          const message = evaluationError?.message || "";
          if (!message.includes("还没有面试评价") && !cancelled) {
            setError(`面试评价读取失败：${message}`);
          }
        }
      } catch (loadError: any) {
        if (!cancelled) setError(loadError?.message || "面试工作台加载失败");
      } finally {
        if (!cancelled) setPageLoading(false);
      }
    }

    void loadWorkspace();
    return () => {
      cancelled = true;
    };
  }, [jobId, candidateId]);

  /** 给单个异步操作添加按钮加载状态、错误处理和同步防重复锁。 */
  async function withStageLoading(key: string, action: () => Promise<void>) {
    if (actionLocksRef.current.has(key)) return;
    actionLocksRef.current.add(key);
    setStageLoading((current) => ({ ...current, [key]: true }));
    setError(null);
    try {
      await action();
    } catch (actionError: any) {
      setError(actionError?.message || "操作失败，请稍后重试");
    } finally {
      actionLocksRef.current.delete(key);
      setStageLoading((current) => ({ ...current, [key]: false }));
    }
  }

  /** 调用 Interview Agent，并用后端返回结果替换当前问题列表。 */
  async function handleGenerateQuestions() {
    await withStageLoading("questions", async () => {
      const response = await generateInterviewQuestions(jobId, candidateId);
      setQuestions(response.questions);
    });
  }

  /** 提交 HR 的真实面试记录，再显示 Evaluation Agent 的结构化评价。 */
  async function handleSubmitEvaluation() {
    const cleanFeedback = feedback.trim();
    if (!cleanFeedback) return;
    await withStageLoading("evaluation", async () => {
      const response = await submitInterviewEvaluation(jobId, candidateId, cleanFeedback);
      setEvaluation(response.evaluation);
    });
  }

  /** 创建草稿后重新读取列表，保证新草稿和历史草稿使用同一数据源。 */
  async function handleCreateDraft() {
    await withStageLoading("draft", async () => {
      await createEmailDraft(jobId, candidateId, emailType);
      const response = await getEmailDrafts(jobId, candidateId);
      setDrafts(response.drafts);
    });
  }

  /** 人工批准只改变草稿状态，不会真正发送邮件。 */
  async function handleApproveDraft(emailId: string) {
    await withStageLoading(`approve-${emailId}`, async () => {
      await approveEmailDraft(emailId);
      const response = await getEmailDrafts(jobId, candidateId);
      setDrafts(response.drafts);
    });
  }

  // 返回链接携带明确的 checkpoint；名单页只在这种场景下自动恢复当前结果。
  const returnHref = returnThreadId
    ? {
        pathname: "/matching",
        query: { returnJobId: jobId, returnThreadId },
      }
    : "/matching";

  if (pageLoading) {
    return (
      <div className="glass-pad flex min-h-64 items-center justify-center">
        <div className="text-center">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-slate-200 border-t-slate-900" />
          <p className="mt-3 text-sm text-slate-500">正在加载候选人面试工作台...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="interview-desk">
      <Link href={returnHref} className="text-action"><Icon name="back" size={16} />返回面试名单</Link>
      {error && <ErrorMessage message={error} />}
      <section className="interview-identity">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar name={candidate?.name || candidateId} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1>{candidate?.name || candidateId}</h1>
              {detail && <StatusBadge level={detail.recommendation} />}
            </div>
            <p className="mt-1 text-sm text-slate-600">{job?.title || jobId} · 编号 {candidateId}</p>
          </div>
        </div>
        {detail && <button className="btn" onClick={() => setScoreModalOpen(true)}>
          <Ring value={detail.total_score} size={24} />匹配 {detail.total_score} 分 · 查看详细评分<Icon name="next" size={14} />
        </button>}
      </section>
      {(detail || !!candidate?.profile?.skills?.length) && <details className="interview-notes surface">
        <summary>
          <strong>面试参考</strong>
          <span className="truncate">{detail?.risks?.length ? `待核实 ${detail.risks.length} 项 · ${detail.risks[0]}` : "查看技能和匹配优势"}</span>
          <Icon name="down" />
        </summary>
        <div className="space-y-4 p-5 pt-0">
          {!!candidate?.profile?.skills?.length && <div className="flex flex-wrap gap-2">
            {candidate.profile.skills.map((skill, i) => <span key={i} className="chip">{skill}</span>)}
          </div>}
          {detail && <div className="grid gap-4 md:grid-cols-2">
            <SummaryList title="匹配优势" items={detail.strengths} tone="positive" />
            <SummaryList title="待核实" items={detail.risks} tone="negative" />
          </div>}
        </div>
      </details>}

      {/* 仅改变可见步骤，不卸载输入框。切回面试记录时保留未提交的文字。 */}
      <div className="interview-steps" role="group" aria-label="面试步骤">
        {["准备面试题", "记录与评价", "邮件跟进"].map((label, index) => (
          <button key={label} aria-pressed={step === index} onClick={() => setStep(index)}>
            <span>{index + 1}</span>{label}
          </button>
        ))}
      </div>
      <section hidden={step !== 0} id="interview-questions" className="surface interview-section">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="mt-2 text-lg font-semibold text-slate-950">面试问题</h2>
            {!!questions.length && <p className="mt-1 text-sm text-slate-500">共 {questions.length} 题，展开可查看考察目的。</p>}
          </div>
          <LoadingButton
            onClick={handleGenerateQuestions}
            loading={Boolean(stageLoading.questions)}
            variant={questions.length > 0 ? "secondary" : "primary"}
          >
            {questions.length > 0 ? "重新生成面试题" : "生成面试题"}
          </LoadingButton>
        </div>

        {!!job?.jd_profile?.interview_checks?.length && (
          <div className="mb-5 rounded-2xl bg-blue-50 px-5 py-3 text-sm leading-6 text-slate-700">
            <p className="font-semibold text-blue-800">本岗位需要当面确认</p>
            <p className="break-words">{job.jd_profile.interview_checks.join("、")}</p>
            <p className="text-xs text-slate-500">这些条件留给面试时追问。请结合候选人的回答记录证据。</p>
          </div>
        )}
        {questions.length > 0 ? (
          <div className="question-stack">
            {questions.map((question, index) => (
              <details key={question.question_id || index}>
                <summary>
                  <span className="question-number">{String(index + 1).padStart(2, "0")}</span>
                  <span className="question-type">{questionTypeLabel(question.question_type)}</span>
                  <strong>{question.question}</strong><Icon name="down" />
                </summary>
                <p><b>考察目的</b>{question.purpose || "暂无说明"}</p>
              </details>
            ))}
            <div className="flex justify-end pt-5">
              <button className="btn-solid" onClick={() => setStep(1)}>记录面试反馈<Icon name="arrow" /></button>
            </div>
          </div>
        ) : (
          <WorkspaceEmpty
            title="还没有面试问题"
            description="点击“生成面试题”后，问题会保存在当前岗位与候选人名下。"
          />
        )}
      </section>

      <section hidden={step !== 1} id="interview-evaluation" className="surface interview-section">
        <div>
          <h2 className="mt-2 text-lg font-semibold text-slate-950">面试记录与评价</h2>
          <p className="mt-1 text-sm text-slate-500">填写实际面试记录，生成的评价供面试官复核。</p>
        </div>

        <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(320px,0.8fr)]">
          <div>
            <label className="text-sm font-semibold text-slate-800" htmlFor="interview-feedback">面试官反馈</label>
            <textarea
              id="interview-feedback"
              value={feedback}
              onChange={(event) => setFeedback(event.target.value)}
              rows={9}
              className="field mt-2 resize-y"
              placeholder="填写技术回答、项目追问、沟通表现，以及风险点是否得到澄清..."
            />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <span className="text-[13px] text-slate-600">评价结果需由招聘人员审核，系统不会自动做出录用决定。</span>
              <LoadingButton
                onClick={handleSubmitEvaluation}
                loading={Boolean(stageLoading.evaluation)}
                disabled={!feedback.trim()}
              >
                {evaluation ? "重新生成评价" : "生成结构化评价"}
              </LoadingButton>
            </div>
          </div>

          {evaluation ? (
            <div className="rounded-lg border border-slate-200 bg-white/80 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-[13px] text-slate-600">辅助建议</p>
                  <p className="mt-1 font-semibold text-slate-950">{interviewRecommendation(evaluation.recommendation)}</p>
                </div>
                {evaluation.requires_human_review && <span className="chip">需人工审核</span>}
              </div>
              <p className="mt-4 text-sm leading-6 text-slate-600">{evaluation.summary}</p>
              <div className="mt-4 grid grid-cols-3 gap-2">
                <EvaluationScore label="技术深度" score={evaluation.technical_depth_score} />
                <EvaluationScore label="沟通表达" score={evaluation.communication_score} />
                <EvaluationScore label="问题解决" score={evaluation.problem_solving_score} />
              </div>
              {evaluation.concerns?.length > 0 && (
                <div className="mt-4 rounded-md bg-rose-50 p-3">
                  <p className="text-xs font-semibold text-rose-700">仍需关注</p>
                  <ul className="mt-2 space-y-1 text-sm leading-6 text-slate-700">
                    {evaluation.concerns.map((concern) => <li key={concern}>• {concern}</li>)}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <WorkspaceEmpty title="尚未生成评价" description="填写面试反馈后即可生成评价。" compact />
          )}
        </div>
      </section>

      <section hidden={step !== 2} id="email-follow-up" className="surface interview-section">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="mt-2 text-lg font-semibold text-slate-950">邮件跟进</h2>
            <p className="mt-1 text-sm text-slate-500">批准草稿后，邮件仍需人工发送。</p>
          </div>
          <div className="flex w-full gap-2 sm:w-auto">
            <select
              aria-label="邮件类型"
              value={emailType}
              onChange={(event) => setEmailType(event.target.value as EmailType)}
              className="field min-w-40"
            >
              <option value="interview_invite">面试邀请</option>
              <option value="next_round">下一轮通知</option>
              <option value="follow_up">跟进邮件</option>
              <option value="rejection">拒信</option>
            </select>
            <LoadingButton onClick={handleCreateDraft} loading={Boolean(stageLoading.draft)}>
              生成草稿
            </LoadingButton>
          </div>
        </div>

        {drafts.length > 0 ? (
          <div className="mt-5 space-y-3">
            {drafts.map((draft) => (
              <article key={draft.email_id} className="rounded-lg border border-slate-200 bg-white/80 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[13px] text-slate-600">邮件主题</p>
                    <h3 className="mt-1 text-sm font-semibold text-slate-950">{draft.subject}</h3>
                  </div>
                  <span className={draft.status === "approved" ? "chip-green" : "chip"}>
                    {draft.status === "approved" ? "已批准（未发送）" : "待人工批准"}
                  </span>
                </div>
                <pre className="mt-4 max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-slate-50 p-4 font-sans text-sm leading-6 text-slate-600">
                  {draft.body}
                </pre>
                {draft.status !== "approved" && (
                  <div className="mt-3 text-right">
                    <LoadingButton
                      onClick={() => handleApproveDraft(draft.email_id)}
                      loading={Boolean(stageLoading[`approve-${draft.email_id}`])}
                      variant="secondary"
                    >
                      人工批准草稿
                    </LoadingButton>
                  </div>
                )}
              </article>
            ))}
          </div>
        ) : (
          <WorkspaceEmpty title="还没有邮件草稿" description="选择邮件类型后生成草稿，再由招聘人员审核内容。" />
        )}
      </section>

      <Modal
        open={scoreModalOpen && Boolean(detail)}
        onClose={() => setScoreModalOpen(false)}
        title={`详细评分 · ${candidate?.name || candidateId}`}
        maxWidthClass="max-w-2xl"
      >
        {detail && <MatchDetailContent detail={detail} />}
      </Modal>
    </div>
  );
}


/** 工作台顶部的优势或风险摘要。 */
function SummaryList({
  title,
  items,
  tone,
}: {
  title: string;
  items: string[];
  tone: "positive" | "negative";
}) {
  const toneClass = tone === "positive"
    ? "border-emerald-100 bg-emerald-50/70 text-emerald-700"
    : "border-rose-100 bg-rose-50/70 text-rose-700";
  return (
    <div className={`rounded-lg border p-4 ${toneClass}`}>
      <p className="text-xs font-semibold">{title}</p>
      {items?.length > 0 ? (
        <ul className="mt-2 space-y-1 text-sm leading-6 text-slate-700">
          {items.map((item) => <li key={item}>• {item}</li>)}
        </ul>
      ) : (
        <p className="mt-2 text-[13px] text-slate-600">暂无</p>
      )}
    </div>
  );
}


/** 工作台内统一的空状态，避免用大块空白代替业务提示。 */
function WorkspaceEmpty({
  title,
  description,
  compact = false,
}: {
  title: string;
  description: string;
  compact?: boolean;
}) {
  return (
    <div className={`rounded-lg border border-dashed border-slate-300 bg-slate-50/70 text-center ${compact ? "flex min-h-56 flex-col justify-center p-5" : "mt-5 p-8"}`}>
      <p className="text-sm font-semibold text-slate-700">{title}</p>
      <p className="mt-1 text-xs leading-5 text-slate-500">{description}</p>
    </div>
  );
}


/** 评价分数字段可能为空；为空时明确展示占位符而不是伪造 0 分。 */
function EvaluationScore({ label, score }: { label: string; score?: number }) {
  return (
    <div className="rounded-md bg-slate-50 p-3 text-center">
      <p className="text-lg font-semibold text-slate-900">{score ?? "--"}</p>
      <p className="mt-1 text-[11px] text-slate-500">{label}</p>
    </div>
  );
}


/** 把后端稳定的面试问题类型转换为中文标签。 */
function questionTypeLabel(type: string): string {
  const labels: Record<string, string> = {
    technical: "技术",
    project_deep_dive: "项目深挖",
    behavioral: "行为",
    risk_verification: "风险验证",
  };
  return labels[type] || (/[一-龥]/.test(type) ? type : "其他问题");
}
