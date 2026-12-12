// ================================================================
// 匹配排名页 — 选择岗位 → 触发匹配 → 人工确认名单 → 进入独立面试工作台
// ================================================================

import { useEffect, useState, useRef } from "react";
import { useRouter } from "next/router";
import type {
  AgentInterventionAction,
  Candidate,
  EvidenceAgentRun,
  EvidenceIntervention,
  Job,
  MatchResult,
  RankedCandidate,
  WorkflowProgressEvent,
  WorkflowResponse,
  WorkflowStatus,
} from "@/types";
import {
  listJobs,
  getJob,
  listCandidates,
  startMatchingWorkflow,
  streamMatchingWorkflow,
  resumeMatchingWorkflow,
  getMatchingWorkflowState,
} from "@/services/api";
import LoadingButton from "@/components/LoadingButton";
import ErrorMessage from "@/components/ErrorMessage";
import EmptyState from "@/components/EmptyState";
import Link from "next/link";
import { Icon, JobIcon } from "@/components/Workspace";
import MatchResults from "@/components/MatchResults";
import { progressText } from "@/utils/displayZh";
import JobComposer from "@/components/JobComposer";
import ScreeningReview from "@/components/ScreeningReview";
import type { AppliedReview, ScreenChoice } from "@/types/selection";
import ReviewOrder from "@/components/ReviewOrder";
import { scoredGroups } from "@/utils/review";
import AgentTracePanel from "@/components/AgentTracePanel";
import traceStyles from "@/styles/trace.module.css";


// 后端 phase 使用稳定英文值，页面集中映射为用户能直接理解的中文阶段名。
const PROGRESS_PHASE_LABELS: Record<string, string> = {
  loading: "读取数据",
  prescreening: "初筛复查",
  indexing: "证据索引检查",
  evidence: "核对简历证据",
  matching: "评估匹配度",
  ranking: "生成排名",
};

export default function MatchingPage() {
  const router = useRouter();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [calibrating, setCalibrating] = useState<Job>();
  const preselected = useRef("");
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string>("");
  const [limit, setLimit] = useState<number>(5);  // 匹配人数限制, 默认Top5
  const [matching, setMatching] = useState(false);
  const matchLock = useRef(false);        // 匹配防抖锁
  const [ranked, setRanked] = useState<RankedCandidate[]>([]);
  const [results, setResults] = useState<MatchResult[]>([]);
  // 上方“开始新匹配”的人数可以随手改。复盘原排名时仍从原任务人数起步。
  const [originalLimit, setOriginalLimit] = useState(5);
  const [showOrder, setShowOrder] = useState(false);
  const [review, setReview] = useState<AppliedReview>();
  const [nextVersion, setNextVersion] = useState("");
  const [reviewingPool, setReviewingPool] = useState(false);
  const [screenQuery, setScreenQuery] = useState("");
  const [adjusting, setAdjusting] = useState(false);
  const [elapsed, setElapsed] = useState(0);  // 匹配耗时计时器
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  // 切换岗位或组件卸载时关闭旧 SSE，避免不同任务的事件写进同一个页面。
  const progressAbortRef = useRef<AbortController | null>(null);
  // 从面试工作台返回时只恢复 URL 明确指定的任务，不能把普通进页面误判为恢复历史缓存。
  const returnRestoreHandledRef = useRef(false);
  // Evidence Agent 的执行轨迹与人工介入状态会直接显示在匹配结果上方。
  const [agentRuns, setAgentRuns] = useState<EvidenceAgentRun[]>([]);
  const [agentInterventions, setAgentInterventions] = useState<EvidenceIntervention[]>([]);
  const [agentMessage, setAgentMessage] = useState("");
  // LangGraph thread_id 是 PostgreSQL checkpoint 的恢复钥匙，页面刷新后也会复用。
  const [workflowThreadId, setWorkflowThreadId] = useState("");
  const [workflowStatus, setWorkflowStatus] = useState<WorkflowStatus | "">("");
  // 最终人工审核允许 HR 勾选真正进入面试的候选人。
  const [reviewCandidateIds, setReviewCandidateIds] = useState<string[]>([]);
  const [defaultShortlistIds, setDefaultShortlistIds] = useState<string[]>([]);
  // 三个数字分别展示粗排召回、LLM 精排和最终返回人数，方便验证两阶段排序真实发生。
  const [pipelineStats, setPipelineStats] = useState<Pick<WorkflowResponse, "total_in_db" | "prescreened" | "llm_scored" | "returned" | "screening">>({});
  // 这个编号只决定查看对象，修改勾选仍由 reviewCandidateIds 单独处理。
  const [focusId, setFocusId] = useState("");
  // 选择岗位后只提示存在旧任务，由用户明确决定恢复还是开始新匹配。
  const [savedWorkflowThreadId, setSavedWorkflowThreadId] = useState("");
  const [workflowProgress, setWorkflowProgress] = useState<WorkflowProgressEvent | null>(null);

  // 动态路由参数可能是 string[]；这里只接受单个字符串，避免把错误参数传给后端。
  const returnJobId = typeof router.query.returnJobId === "string" ? router.query.returnJobId : "";
  const returnThreadId = typeof router.query.returnThreadId === "string" ? router.query.returnThreadId : "";

  // candidate_id → name 映射表 (用于显示姓名而非ID)
  const nameMap: Record<string, string> = {};
  candidates.forEach((c) => { nameMap[c.candidate_id] = c.name || c.candidate_id; });

  // 人工审核前展示完整排名，方便 HR 对比和勾选；审核完成后只展示最终入选名单。
  const visibleRanked = workflowStatus === "completed"
    ? ranked.filter((candidate) => reviewCandidateIds.includes(candidate.candidate_id))
    : ranked;

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const [jobList, candidateList] = await Promise.all([listJobs(), listCandidates()]);
        setJobs(jobList);
        setCandidates(candidateList);
      } catch (e: any) {
        setError(e.message);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // 来自岗位页的深链接只预选岗位，仍由用户决定恢复上次任务还是重新开始。
  const requestedJob = router.query.jobId;
  useEffect(() => {
    if (router.isReady && !returnJobId && typeof requestedJob === "string" && preselected.current !== requestedJob &&
        jobs.some(job => job.job_id === requestedJob && (job.has_profile || job.jd_profile))) {
      preselected.current = requestedJob;
      setSelectedJobId(requestedJob);
    }
  }, [router.isReady, requestedJob, returnJobId, jobs]);

  // 用户点击工作台里的“返回面试名单”时，自动选回原岗位。
  // 这个行为依赖显式 URL 参数，不影响用户从导航栏新进入页面时的空白状态。
  useEffect(() => {
    if (!router.isReady || !returnJobId || !returnThreadId || returnRestoreHandledRef.current) return;
    setSelectedJobId(returnJobId);
  }, [router.isReady, returnJobId, returnThreadId]);

  // 用户切换岗位时清空当前展示；发现历史 thread_id 只显示选择框，不自动灌入旧排名。
  useEffect(() => {
    progressAbortRef.current?.abort();
    progressAbortRef.current = null;
    finishWorkflowRequest();
    resetWorkflowDisplay();

    if (!selectedJobId) {
      setSavedWorkflowThreadId("");
      return;
    }
    // 只有从独立面试工作台返回时才自动恢复本轮名单，保持返回动作的上下文连续性。
    if (
      returnJobId === selectedJobId
      && returnThreadId
      && !returnRestoreHandledRef.current
    ) {
      returnRestoreHandledRef.current = true;
      setSavedWorkflowThreadId("");
      void restoreWorkflowById(returnThreadId, selectedJobId);
      return;
    }

    const savedThreadId = window.localStorage.getItem(`hireflow-workflow:${selectedJobId}`) || "";
    setSavedWorkflowThreadId(savedThreadId);
  }, [selectedJobId, returnJobId, returnThreadId]);

  // 离开页面时关闭计时器和 SSE；后端任务仍可继续并保存 checkpoint。
  useEffect(() => () => {
    progressAbortRef.current?.abort();
    if (timerRef.current) clearInterval(timerRef.current);
  }, []);

  /** 清空某个岗位之前显示的排名和 Agent 轨迹。 */
  function resetWorkflowDisplay() {
    setRanked([]);
    setResults([]);
    setReview(undefined);
    setNextVersion("");
    setShowOrder(false);
    setReviewingPool(false);
    setScreenQuery("");
    setAdjusting(false);
    setAgentRuns([]);
    setAgentInterventions([]);
    setAgentMessage("");
    setWorkflowStatus("");
    setWorkflowThreadId("");
    setReviewCandidateIds([]);
    setDefaultShortlistIds([]);
    setPipelineStats({});
    setFocusId("");
    setWorkflowProgress(null);
  }

  /** 把启动、恢复、状态查询的统一响应同步到页面。 */
  function applyWorkflowResponse(response: WorkflowResponse) {
    setWorkflowThreadId(response.thread_id || "");
    setWorkflowStatus(response.status);
    setAgentRuns(response.agent_runs || []);
    setAgentInterventions(response.interventions || []);
    setAgentMessage(response.message || "");
    setPipelineStats({
      total_in_db: response.total_in_db,
      screening: response.screening,
      prescreened: response.prescreened,
      llm_scored: response.llm_scored ?? response.match_results?.length,
      returned: response.returned ?? response.ranking?.ranked_candidates?.length,
    });

    setResults(response.match_results || []);
    if (typeof response.limit === "number" && [0, 5, 10, 15].includes(response.limit)) setLimit(response.limit);
    const ranking = response.ranking;
    setOriginalLimit(response.limit ?? 0);
    setReview(ranking?.review);
    // 只在本标签页记住最近查看的下一版编号，来回比对不必再次生成名单。
    const parent = ranking?.review?.parent_thread_id;
    if (parent) window.sessionStorage.setItem("hireflow-next:" + parent, response.thread_id);
    setNextVersion(window.sessionStorage.getItem("hireflow-next:" + response.thread_id) || "");
    if (!ranking?.ranked_candidates) setRanked([]);
    if (ranking?.ranked_candidates) {
      setRanked(ranking.ranked_candidates);
      const shortlist = ranking.shortlist || [];
      setDefaultShortlistIds(shortlist);
      setReviewCandidateIds(
        response.status === "completed"
          ? response.selected_candidate_ids || []
          : response.selected_candidate_ids?.length ? response.selected_candidate_ids : ranking.review?.draft_ids ?? shortlist,
      );
    }

    if (response.errors?.length) {
      setError(response.errors.join("；"));
    }
  }

  /** 应用本地预览，不触发 SSE 或新评分。保留上一版的任务编号，可随时查看。 */
  function showReordered(response: WorkflowResponse) {
    setShowOrder(false);
    setAdjusting(false);
    setError(null);
    setFocusId(response.ranking?.review?.added[0] || response.ranking?.ranked_candidates?.[0]?.candidate_id || "");
    applyWorkflowResponse(response);
    window.localStorage.setItem(`hireflow-workflow:${selectedJobId}`, response.thread_id);
    window.scrollTo({ top: 0 });
  }

  /** 开始一次耗时的 LangGraph 请求，并启动页面计时器。 */
  function beginWorkflowRequest() {
    matchLock.current = true;
    setMatching(true);
    setError(null);
    setElapsed(0);
    setWorkflowProgress(null);
    timerRef.current = setInterval(() => setElapsed((e) => e + 1), 1000);
  }

  /** 结束 LangGraph 请求，释放防重复点击锁。 */
  function finishWorkflowRequest() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    matchLock.current = false;
    setMatching(false);
  }

  /** 直接在匹配页校准当前岗位，避免来回切页。关闭时不会触发匹配。 */
  async function calibrate(id: string) {
    try {
      const record = await getJob(id);
      setError(null);
      setCalibrating(record);
    } catch {
      setError("暂时无法读取岗位，请刷新后重试。");
    }
  }

  // 执行匹配：现在正式从 /workflow/run 进入 LangGraph，而不是直连 /jobs/{id}/match。
  async function handleMatch(choice?: ScreenChoice) {
    if (!selectedJobId || matchLock.current) return;
    // 没有可排序的条件且名额不足时，先让用户看到实际名单，不能静默截掉简历。
    if (!choice && job?.screening_count === 0 && limit > 0 && ready > Math.max(15, limit * 3)) {
      setReviewingPool(true);
      return;
    }
    beginWorkflowRequest();
    try {
      const started = await startMatchingWorkflow(selectedJobId, limit, choice);
      // 后端接受新任务后再收起旧名单。预览失效、网络异常时仍可核对之前的结果。
      resetWorkflowDisplay();
      setSavedWorkflowThreadId("");
      setWorkflowThreadId(started.thread_id);
      setWorkflowStatus(started.status);
      // POST 已经快速拿到 thread_id，此时立即保存；刷新后可以主动恢复后台任务。
      window.localStorage.setItem(`hireflow-workflow:${selectedJobId}`, started.thread_id);

      const controller = new AbortController();
      progressAbortRef.current = controller;
      const response = await streamMatchingWorkflow(
        started.thread_id,
        setWorkflowProgress,
        controller.signal,
      );
      applyWorkflowResponse(response);
    } catch (e: any) {
      if (e?.name !== "AbortError") setError(e.message);
    } finally {
      progressAbortRef.current = null;
      finishWorkflowRequest();
    }
  }

  /**
   * 按 thread_id 恢复一次任务。
   * jobId 参数用于清理失效的本地记录，既支持页面按钮，也支持从面试工作台返回。
   */
  async function restoreWorkflowById(threadId: string, jobId: string) {
    if (!threadId || matchLock.current) return;
    beginWorkflowRequest();
    try {
      const response = await getMatchingWorkflowState(threadId);
      if (response.status === "not_found") {
        if (window.localStorage.getItem(`hireflow-workflow:${jobId}`) === threadId) {
          window.localStorage.removeItem(`hireflow-workflow:${jobId}`);
          setSavedWorkflowThreadId("");
        }
        if (nextVersion === threadId) {
          window.sessionStorage.removeItem("hireflow-next:" + workflowThreadId);
          setNextVersion("");
        }
        throw new Error("未找到这版名单，其他版本仍可使用。");
      }

      if (response.job_id && response.job_id !== jobId) throw new Error("这份名单属于其他岗位。");
      setWorkflowThreadId(threadId);
      if (response.progress) setWorkflowProgress(response.progress);
      if (response.status === "queued" || response.status === "running") {
        const controller = new AbortController();
        progressAbortRef.current = controller;
        const finalResponse = await streamMatchingWorkflow(
          threadId,
          setWorkflowProgress,
          controller.signal,
        );
        applyWorkflowResponse(finalResponse);
      } else {
        applyWorkflowResponse(response);
      }
      window.localStorage.setItem(`hireflow-workflow:${jobId}`, threadId);
      setSavedWorkflowThreadId("");
    } catch (e: any) {
      if (e?.name !== "AbortError") setError(e.message);
    } finally {
      progressAbortRef.current = null;
      finishWorkflowRequest();
    }
  }

  /** 用户明确选择“恢复上次任务”后，才读取 checkpoint 或重新订阅正在运行的 SSE。 */
  async function handleRestoreWorkflow() {
    await restoreWorkflowById(savedWorkflowThreadId, selectedJobId);
  }

  /** 从当前 interrupt 恢复工作流；证据处理和最终排名审核都复用此函数。 */
  async function continueWorkflow(
    action: AgentInterventionAction | "approve_shortlist" | "modify",
    selectedIds: string[] = [],
  ) {
    if (!workflowThreadId || matchLock.current) return;
    beginWorkflowRequest();
    try {
      const started = await resumeMatchingWorkflow(workflowThreadId, action, selectedIds);
      const controller = new AbortController();
      progressAbortRef.current = controller;
      const response = await streamMatchingWorkflow(
        started.thread_id,
        setWorkflowProgress,
        controller.signal,
      );
      applyWorkflowResponse(response);
    } catch (e: any) {
      if (e?.name !== "AbortError") setError(e.message);
    } finally {
      progressAbortRef.current = null;
      finishWorkflowRequest();
    }
  }

  /** Evidence Agent 失败后，把按钮选择交给同一个 LangGraph checkpoint。 */
  async function handleAgentResolution(action: AgentInterventionAction) {
    await continueWorkflow(action);
  }

  /** 人工确认默认 shortlist；手动改动过名单时使用 modify 动作。 */
  async function handleApproveRanking() {
    const current = [...reviewCandidateIds].sort().join(",");
    const original = [...defaultShortlistIds].sort().join(",");
    await continueWorkflow(
      current === original ? "approve_shortlist" : "modify",
      reviewCandidateIds,
    );
  }

  /** 勾选或取消一名候选人进入最终面试名单。 */
  function toggleReviewCandidate(candidateId: string) {
    setReviewCandidateIds((current) =>
      current.includes(candidateId)
        ? current.filter((id) => id !== candidateId)
        : [...current, candidateId],
    );
  }

  const headerRef = useRef<HTMLDivElement>(null);
  // 岗位名换行、侧栏收起都会改变标题高度，用实际高度给下方吸顶的候选人明细留空间。
  useEffect(() => {
    const header = headerRef.current;
    const page = header?.parentElement;
    if (!header || !page) return;
    const observer = new ResizeObserver(() => {
      page.style.setProperty("--trace-header-height", `${header.offsetHeight}px`);
    });
    observer.observe(header);
    return () => observer.disconnect();
  }, [loading]);

  if (loading) return <p className="py-12 text-center text-slate-500" role="status">正在读取岗位和候选人…</p>;

  const available = jobs.filter(j => j.has_profile || j.jd_profile);
  const job = available.find(j => j.job_id === selectedJobId);
  const ready = candidates.filter(c => c.has_profile || c.profile).length;
  const viewing = visibleRanked.length > 0;
  const budget = limit ? Math.min(ready, Math.max(15, limit * 3)) : ready;
  const groups = scoredGroups(pipelineStats.screening?.duplicate_groups, results);
  const allRanked = ranked.map(r => r.candidate_id);
  // 常用岗位较少时直接展示选择项；岗位很多时仍用原生选择器以节省空间。
  const showChoices = !viewing && available.length > 0 && available.length <= 8;
  const pending = workflowStatus === "pending_review";
  const completed = workflowStatus === "completed";
  const hasTrace = Boolean(workflowThreadId || agentRuns.length || agentInterventions.length || viewing);
  // 恢复旧名单或人工确认后，原选中人可能已不在可见范围，保持与右侧明细一致。
  const currentId = visibleRanked.find(person => person.candidate_id === focusId)?.candidate_id
    ?? visibleRanked[0]?.candidate_id;

  return (
    <div className="space-y-5">
      <div ref={headerRef} className={`workspace-head ${hasTrace ? traceStyles.header : ""}`}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 title={viewing && job ? job.title || job.job_id : undefined}>{viewing && job ? job.title || job.job_id : "匹配与面试"}</h1>
            {pending && <span className="state-label bg-amber-50 text-amber-800">名单待确认</span>}
            {completed && viewing && <span className="state-label bg-emerald-50 text-emerald-800">已确认</span>}
          </div>
          <p>{agentInterventions.length ? <strong role="alert" className="text-rose-700">证据检索已暂停，{agentInterventions.length} 人待处理。请打开匹配过程与证据记录。</strong> : pending ? "点选姓名核对依据，勾选候选人加入面试名单。" :
            completed && viewing ? "名单已确认，选择候选人进入面试工作台。" :
            "按匹配度推荐候选人，由你确认面试名单。"}</p>
        </div>
        <div className={traceStyles.actions}>
          {viewing && <button className="btn" disabled={matching} aria-expanded={adjusting} onClick={() => setAdjusting(!adjusting)}>
            {adjusting ? "收起设置" : "新匹配设置"}
          </button>}
          {hasTrace && <AgentTracePanel
            key={workflowThreadId}
            runs={agentRuns}
            interventions={agentInterventions}
            candidateNames={nameMap}
            currentId={currentId}
            threadId={workflowThreadId}
            stats={pipelineStats}
            message={matching ? workflowProgress?.message || "正在匹配候选人…" : agentMessage}
            loading={matching}
            onResolve={handleAgentResolution}
          />}
        </div>
      </div>

      {error && <ErrorMessage message={error} />}
      {available.length > 0 && (!viewing || adjusting) && (
        <section className={viewing ? "surface p-5" : "surface setup-match"}>
          {viewing && <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-sm">
            <p className="text-slate-600">新匹配会按最新简历重新检索和评分。只查看已评分的人或换排序，可用「调整排名」。</p>
            {job && <button className="text-action" disabled={matching} onClick={() => calibrate(job.job_id)}>校准岗位条件</button>}
          </div>}
          {!viewing && <div className="match-step"><h2>{showChoices ? "选择岗位" : "匹配条件"}</h2>
            <span>{ready} 份简历可参与匹配</span></div>}
          {showChoices && <div className="job-options" role="group" aria-label="选择岗位">
            {available.map(item => {
              const selected = item.job_id === selectedJobId;
              return <button key={item.job_id} disabled={matching} aria-pressed={selected}
                onClick={() => setSelectedJobId(item.job_id)}>
                <JobIcon title={item.title || ""} /><strong>{item.title || item.job_id}</strong>
                <span className="job-radio">{selected && <Icon name="check" size={15} />}</span>
              </button>;
            })}
          </div>}
          <div className="flex flex-wrap items-end justify-between gap-4">
            {!showChoices && <label className="min-w-0 grow basis-64 text-sm font-medium">选择岗位
              <select value={selectedJobId} disabled={matching} onChange={e => setSelectedJobId(e.target.value)} className="field mt-2">
                <option value="">请选择已解析的岗位</option>
                {available.map(j => <option key={j.job_id} value={j.job_id}>{j.title || j.job_id}</option>)}
              </select>
            </label>}
            <fieldset className="min-w-0 text-sm font-medium">
              <legend>显示人数</legend>
              <div className="segments mt-2">
                {[5, 10, 15, 0].map(n => <button key={n} disabled={matching} onClick={() => setLimit(n)}
                  aria-pressed={limit === n}>{n ? `前 ${n} 人` : "全部"}</button>)}
              </div>
            </fieldset>
            <div className="flex flex-wrap items-center gap-3">
            {job && !!ready && !matching && <button className="btn" onClick={() => setReviewingPool(true)}>
              <Icon name="search" />初筛复查</button>}
            {!savedWorkflowThreadId && <LoadingButton onClick={() => handleMatch()} loading={matching} disabled={!job || !ready}>
              {viewing ? "开始新匹配" : "开始匹配"}
            </LoadingButton>}
            </div>
          </div>
          {job && !!ready && !matching && <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
            <span className="text-slate-600">默认详细评分 <b>{budget}</b> 人{limit ? "，显示前 " + Math.min(limit, ready) + " 人" : "，显示全部"}。{ready > limit && limit > 0 ? "可在初筛复查中减少评分人数。" : "可在初筛复查中核对相同正文。"}</span>
          </div>}
          {job && !matching && !viewing && job.screening_count != null && <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
            {job.screening_count ? <span className="text-slate-500">{job.screening_count} 项条件参与初筛</span> :
              <span className="text-amber-800">还没有必备或加分项。可以补充条件，或选“全部”核对每份简历。</span>}
            <button className="text-action" onClick={() => calibrate(job.job_id)}>校准条件</button>
          </div>}
          {savedWorkflowThreadId && !matching ? (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-blue-50 p-4">
              <div>
                <h2 className="font-semibold">这个岗位有上次匹配记录</h2>
                <p className="mt-1 text-sm text-slate-600">恢复任务可查看原有进度和名单。新匹配将使用当前条件。</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button className="btn" disabled={!ready} onClick={() => handleMatch()}>开始新匹配</button>
                <button className="btn-solid" onClick={handleRestoreWorkflow}>恢复上次任务</button>
              </div>
            </div>
          ) : null}
        </section>
      )}

      {calibrating && <JobComposer existing={calibrating} onClose={() => setCalibrating(undefined)}
        onSaved={() => {
          setCalibrating(undefined);
          void listJobs().then(setJobs).catch(() => setError("条件已保存，请刷新岗位列表。"));
        }} />}
      {reviewingPool && job && <ScreeningReview key={selectedJobId + ":" + limit}
        jobId={selectedJobId} limit={limit} initialQuery={screenQuery}
        onClose={() => { setReviewingPool(false); setScreenQuery(""); }}
        onStart={choice => { setReviewingPool(false); setScreenQuery(""); void handleMatch(choice); }} />}

      {/* 匹配进度提示 */}
      {matching && (
        <div className="mt-4 rounded-lg border border-sky-200 bg-sky-50/80 p-4 backdrop-blur">
          <div className="flex items-start gap-3">
            <svg className="animate-spin h-5 w-5 text-blue-600" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
            </svg>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-sky-800">
                  {workflowProgress
                    ? PROGRESS_PHASE_LABELS[workflowProgress.phase] || "正在处理匹配任务"
                    : "正在处理匹配任务"}
                </span>
                <span className="text-xs text-sky-600">已等待 {elapsed} 秒</span>
              </div>
              <p className="mt-1 text-sm text-sky-700">
                {workflowProgress?.message ? progressText(workflowProgress.message) : "正在准备候选人和岗位信息…"}
              </p>
              {workflowProgress && workflowProgress.total > 0 && (
                <div className="mt-3">
                  <div className="mb-1 flex justify-between text-xs text-sky-600">
                    <span>{workflowProgress.candidate_name || "阶段进度"}</span>
                    <span>{workflowProgress.completed} / {workflowProgress.total}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-sky-100">
                    <div
                      className="h-full rounded-full bg-sky-500 transition-all duration-300"
                      style={{
                        width: `${Math.min(100, Math.max(0, workflowProgress.completed / workflowProgress.total * 100))}%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* 名单与弹窗是同级元素，必须区分标识，防止应用新版本后上一版留在页面上。 */}
      {viewing && (
        <MatchResults key={"ranking:" + workflowThreadId} jobId={selectedJobId} threadId={workflowThreadId}
          focusId={currentId || ""} onFocusCandidate={setFocusId}
          names={nameMap} ranked={visibleRanked} results={results} selected={reviewCandidateIds}
          pending={pending} completed={completed} busy={matching} onToggle={toggleReviewCandidate}
          onConfirm={handleApproveRanking} onReview={() => setShowOrder(true)} review={review}
          groups={groups} allRanked={allRanked} nextVersion={nextVersion} onVersion={id => void restoreWorkflowById(id, selectedJobId)} />
      )}
      {showOrder && viewing && <ReviewOrder key={"order:" + workflowThreadId}
        threadId={workflowThreadId} names={nameMap} results={results} groups={groups} prior={allRanked}
        previous={review} selected={reviewCandidateIds} initialLimit={originalLimit} completed={completed}
        poolSize={pipelineStats.total_in_db} onScreen={q => { setShowOrder(false); setScreenQuery(q); setReviewingPool(true); }}
        onClose={() => setShowOrder(false)} onApplied={showReordered} />}
      {!matching && !viewing && !agentInterventions.length && !savedWorkflowThreadId && !error && (
        !available.length || !ready ? (
          <section className="surface p-8 text-center">
            <h2 className="mb-3 font-semibold">{!available.length ? "还没有已解析的岗位" : "还没有已解析的简历"}</h2>
            <Link className="text-action" href={!available.length ? "/jobs" : "/resumes"}>{!available.length ? "前往岗位管理" : "前往简历库"} →</Link>
          </section>
        ) : completed || workflowStatus === "failed" ? (
          <EmptyState title="本轮没有可显示的候选人" description="可以调整匹配条件后再试。" />
        ) : (
          <ol className="match-road" aria-label="筛选流程">
            {["选择岗位", "核对简历依据", "确认面试名单", "进入面试"].map((label, i) =>
              <li key={label} aria-current={i === 0 ? "step" : undefined}><span>{i + 1}</span>{label}</li>)}
          </ol>
        )
      )}
    </div>
  );
}
