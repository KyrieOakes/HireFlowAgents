// 匹配结果。浏览证据与勾选名单分开，只有人工确认完成后才显示面试入口。
import { useEffect, useState } from "react";
import Link from "next/link";
import type { MatchDetail, MatchResult, RankedCandidate } from "@/types";
import { getMatchDetail } from "@/services/api";
import { Avatar, Icon } from "@/components/Workspace";
import { MatchDetailContent, type DetailView } from "@/components/ScoreBar";
import { errorText } from "@/utils/displayZh";
import Modal from "@/components/Modal";
import { orderNames } from "@/utils/review";
import type { AppliedReview } from "@/types/selection";
import s from "@/styles/review.module.css";

interface Props {
  jobId: string;
  threadId: string;
  names: Record<string, string>;
  ranked: RankedCandidate[];
  results: MatchResult[];
  selected: string[];
  /** 页面与记录弹窗共用当前查看的人，不复用面试名单的勾选状态。 */
  focusId: string;
  onFocusCandidate: (id: string) => void;
  pending: boolean;
  completed: boolean;
  busy: boolean;
  onToggle: (id: string) => void;
  onConfirm: () => void;
  review?: AppliedReview;
  allRanked: string[];
  groups: string[][];
  onReview: () => void;
  nextVersion: string;
  onVersion: (id: string) => void;
}

/** 优先使用本轮工作流的证据。旧记录未返回明细时，才单独查询当前候选人。 */
function EvidencePanel({ jobId, id, result, ...reader }: {
  jobId: string; id: string; result?: MatchResult;
  name: string; view: DetailView; onView: (view: DetailView) => void;
}) {
  const [detail, setDetail] = useState<MatchDetail | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const hasEvidenceField = Array.isArray(result?.evidence);
  useEffect(() => {
    if (hasEvidenceField) return;
    // 切换到其他候选人后丢弃迟到的响应，避免把不同人的证据拼在一起。
    let cancelled = false;
    setError("");
    getMatchDetail(jobId, id).then(value => {
      if (!cancelled) setDetail(value);
    }).catch(reason => {
      if (!cancelled) setError(reason?.message || "未能读取详细评分");
    });
    return () => { cancelled = true; };
  }, [jobId, id, hasEvidenceField, attempt]);

  const current = result && hasEvidenceField ? { ...result, evidence: result.evidence || [] } : detail;
  if (current) return <MatchDetailContent detail={current} {...reader} />;
  if (error) return <div className="p-5 text-sm" role="alert">{errorText(error)}
    <button className="text-action ml-2" onClick={() => setAttempt(n => n + 1)}>重试</button></div>;
  return <p className="p-5 text-sm text-slate-500" role="status">正在读取详细评分…</p>;
}

/** 宽屏并排比较，窄屏点选姓名后在弹窗核对，不改变勾选状态。 */
export default function MatchResults({
  jobId, threadId, names, ranked, results, selected, focusId, onFocusCandidate, pending, completed, busy, onToggle, onConfirm, onReview, onVersion, nextVersion, review, allRanked, groups,
}: Props) {
  const [view, setView] = useState<DetailView>("evidence");
  const [showModal, setShowModal] = useState(false);
  const active = ranked.find(c => c.candidate_id === focusId) || ranked[0];
  if (!active) return null;
  const activeId = active.candidate_id;
  const activeName = names[activeId] || activeId;
  const displayed = new Set(allRanked);
  const reserved = new Set(review?.excluded_ids || []);
  const hidden = results.filter(row => !displayed.has(row.candidate_id) && !reserved.has(row.candidate_id) && row.total_score >= 65);
  const repeated = groups.filter(group => group.filter(id => displayed.has(id)).length > 1).length;
  const canReview = (pending || completed) && results.length > 0;
  const panel = <EvidencePanel key={activeId} jobId={jobId} id={activeId} name={activeName} view={view} onView={setView}
    result={results.find(r => r.candidate_id === activeId)} />;

  /** 上下键只切换阅读对象，复选框才会改变面试名单。 */
  function navigate(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowUp", "ArrowDown"].includes(event.key) || window.innerWidth < 1024) return;
    // 在名单和明细切换按钮上沿用同一键盘行为，其他控件继续使用浏览器默认操作。
    if (!(event.target instanceof HTMLButtonElement) || !event.target.matches(".rank-person, .evidence-reader .segments button")) return;
    event.preventDefault();
    const index = ranked.findIndex(person => person.candidate_id === activeId);
    const next = index + (event.key === "ArrowDown" ? 1 : -1);
    if (!ranked[next]) return;
    onFocusCandidate(ranked[next].candidate_id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>(".rank-person")[next]?.focus();
  }

  return (
    <div className="review-layout" onKeyDown={navigate}>
      <section className="surface rank-list">
        <div className="surface-title">
          <h2>{completed ? "面试名单" : "候选人排名"} <small>{ranked.length} 人</small></h2>
          {canReview && <button className={s.entry} disabled={busy} onClick={onReview}>
            全部评分 · 调整排名<Icon name="next" size={15} /></button>}
        </div>
        {canReview && <div className={s.reviewNote}>
          <span>已评分 {results.length} 人{review ? " · " + (review.priority === "total" ? "按总分排序" : orderNames[review.priority]) : ""}
            {hidden.length > 0 && !review?.one_per_resume ? " · 另有 " + hidden.length + " 人达到建议线" : ""}</span>
          {!!repeated && <button className={s.warning} disabled={busy} onClick={onReview}>{repeated} 组相同正文重复占位</button>}
          {review?.parent_thread_id && <button disabled={busy} onClick={() => onVersion(review.parent_thread_id)}>
            返回上一版
          </button>}
          {nextVersion && <button disabled={busy} onClick={() => onVersion(nextVersion)}>查看下一版</button>}
        </div>}
        <div className="rank-rows">
          {ranked.map((candidate, i) => {
            const id = candidate.candidate_id;
            const name = names[id] || id;
            const checked = selected.includes(id);
            return (
              <div key={id} className={id === activeId ? "rank-row inspecting" : "rank-row"}>
                {pending && <label className="select-person">
                  <input type="checkbox" aria-label={`将${name}加入面试名单`} checked={checked} disabled={busy} onChange={() => onToggle(id)} />
                  <span><Icon name="check" size={15} /></span>
                </label>}
                <button className="rank-person" aria-label={`详细评分 · ${name}`} aria-pressed={id === activeId}
                  onClick={() => {
                    onFocusCandidate(id);
                    if (window.matchMedia("(max-width: 1023px)").matches) setShowModal(true);
                  }}>
                  <span className="rank-number">{candidate.rank || i + 1}</span>
                  <Avatar name={name} />
                  <span className="min-w-0 flex-1">
                    <b className="block truncate">{name}{review?.added.includes(id) && <span className={s.badge}>新进入</span>}</b>
                    <small className="block truncate">{candidate.strengths?.[0] || candidate.summary || "查看详细评分"}</small>
                  </span>
                  <strong>{candidate.total_score}<small> 分</small></strong>
                  <Icon name="next" size={16} />
                </button>
                {completed && <Link className="interview-link" aria-label={`进入面试工作台 · ${name}`}
                  href={{ pathname: "/interviews/[jobId]/[candidateId]", query: { jobId, candidateId: id, returnThreadId: threadId } }}>
                  进入面试 <Icon name="arrow" size={15} />
                </Link>}
              </div>
            );
          })}
        </div>
        {pending && <div className="rank-footer">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <h3 className="font-medium" aria-live="polite">已选 <strong>{selected.length}</strong> 人</h3>
              {!!selected.length && <p className="mt-0.5 truncate text-xs text-slate-500" title={selected.map(id => names[id] || id).join("、")}>
                {selected.slice(0, 3).map(id => names[id] || id).join("、")}{selected.length > 3 && " 等"}
              </p>}
            </div>
            <span className="hidden text-xs text-slate-500 lg:inline">↑ ↓ 切换查看</span>
          </div>
          <button className="btn-solid w-full" disabled={busy || !selected.length} onClick={onConfirm}>
            {busy ? "正在提交…" : "确认面试名单"}<Icon name="arrow" />
          </button>
        </div>}
      </section>
      {!showModal && <aside key={activeId} aria-label="详细评分" className="surface review-detail hidden lg:block">
        {panel}
      </aside>}
      <Modal open={showModal} title={`详细评分 · ${activeName}`} onClose={() => setShowModal(false)}>{showModal && panel}</Modal>
    </div>
  );
}
