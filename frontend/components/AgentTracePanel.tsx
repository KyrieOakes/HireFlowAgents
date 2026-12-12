// 匹配结果页的单击入口。流程人数、检索轨迹和人工处理动作均来自本轮工作流。
import { useEffect, useRef, useState } from "react";
import type {
  AgentInterventionAction, AgentToolCallTrace, EvidenceAgentRun, EvidenceIntervention, WorkflowResponse,
} from "@/types";
import Modal from "@/components/Modal";
import { Avatar, Icon, Ring } from "@/components/Workspace";
import {
  describeCall, dimensionLabel, errorText, interventionText, progressText, sourceLabel, stopReasonLabel, traceText,
} from "@/utils/displayZh";
import s from "@/styles/trace.module.css";

interface Props {
  runs: EvidenceAgentRun[];
  interventions: EvidenceIntervention[];
  candidateNames: Record<string, string>;
  currentId?: string;
  threadId: string;
  stats: Pick<WorkflowResponse, "prescreened" | "llm_scored" | "returned" | "screening">;
  message: string;
  loading: boolean;
  onResolve: (action: AgentInterventionAction) => void;
}

/** 按真实处理顺序对照人数。尚未返回的数据用横线，避免把未知数当成零人。 */
function Pipeline({ stats }: Pick<Props, "stats">) {
  const stages = [
    ["初筛入围", stats.prescreened, "people"],
    ["详细评分", stats.llm_scored, "chart"],
    ["返回名单", stats.returned, "list"],
  ] as const;
  return <ol className={s.pipeline} aria-label="本轮匹配过程">
    {stages.map(([title, count, icon]) =>
      <li key={title}>
        <span><Icon name={icon} size={21} /></span>
        <div>{title}<strong>{count ?? "—"}{count != null && <small> 人</small>}</strong></div>
      </li>)}
  </ol>;
}

/** 工具调用按原顺序展示，操作名、参数和结果沿用中文映射。 */
function CallRow({ call, index }: { call: AgentToolCallTrace; index: number }) {
  const { tool, status, dimension, query, limit } = describeCall(call);
  const failed = ["failed", "blocked", "correctable_error"].includes(call.status);
  const observation = call.observation_summary || call.error_message;
  return <li className={s.call}>
    <span className={s.step}>{index + 1}</span>
    <div className={s.callHead}>
      <b>{tool}</b>
      <span className={failed ? s.error : call.status === "empty" ? s.warning : s.success}>{status}</span>
      <small>第 {call.iteration} 轮 · {limit && `最多返回 ${limit} 条 · `}尝试 {call.attempts} 次 · {call.duration_ms} 毫秒</small>
    </div>
    <dl>
      {dimension && <><dt>证据维度</dt><dd>{dimension}</dd></>}
      {query && <><dt>检索词</dt><dd className="whitespace-pre-wrap">{query}</dd></>}
      <dt>执行结果</dt><dd className={failed ? s.error : ""}>{observation ? errorText(observation) : status}</dd>
    </dl>
  </li>;
}

/** 默认呈现停止原因、覆盖缺口和检索步骤。用候选人编号作为组件键，换人时从顶部开始阅读。 */
function RunDetail({ run, name }: { run: EvidenceAgentRun; name: string }) {
  const coverage = Math.round(run.coverage_rate * 100);
  const summary = traceText(run.reason_summary || "");
  const evidence = run.evidence?.filter(item => item.text) || [];
  return <article className={s.detail} aria-label={`${name}的检索记录`} tabIndex={0}>
    <div className={s.identity}>
      <div>
        <h3>{name}</h3>
        <p>编号 {run.candidate_id} · {run.iterations} 轮执行 · {run.tool_call_count} 次工具调用</p>
      </div>
      <div className={s.coverage}>
        <Ring size={44} value={coverage} />
        <div><b>{coverage}%</b>证据覆盖率</div>
      </div>
    </div>
    <dl className={s.outcome}>
      <dt>停止原因</dt><dd><b>{stopReasonLabel(run.stop_reason)}</b></dd>
      <dt>覆盖维度</dt><dd>{run.covered_dimensions.map(dimensionLabel).join("、") || "暂无"}</dd>
      <dt>缺失维度</dt><dd className={run.missing_dimensions.length ? s.warning : ""}>
        {run.missing_dimensions.map(dimensionLabel).join("、") || "无"}
      </dd>
    </dl>
    {summary && (/[一-龥]/.test(summary) ?
      <p className={s.summary}>{summary}</p> :
      <details className={s.summary}><summary className="cursor-pointer">查看原始摘要</summary>{run.reason_summary}</details>)}
    <h4>证据检索执行轨迹</h4>
    {run.tool_calls.length ? <ol>
      {run.tool_calls.map((call, index) => <CallRow key={call.call_id} call={call} index={index} />)}
    </ol> : <p className={s.summary}>本次没有工具调用记录。</p>}
    {!!evidence.length && <section className={s.excerpts}>
      <h4>检索到的简历原文</h4>
      {evidence.map((item, i) => <blockquote key={i}>
        <p className="whitespace-pre-wrap">{item.text}</p>
        <cite>{sourceLabel(item.source || item.metadata?.source)}</cite>
      </blockquote>)}
    </section>}
  </article>;
}

/** 人工处理作用于整轮任务，独立于候选人筛选条件。保持接口原有的四个操作值。 */
function ReviewActions({ interventions, candidateNames, loading, message, onResolve }:
  Pick<Props, "interventions" | "candidateNames" | "loading" | "message" | "onResolve">) {
  return <section className={s.review} aria-label="人工处理">
    <strong>{message ? progressText(message) : "证据检索已暂停，请选择后续操作"}</strong>
    <ul>
      {interventions.map(item => <li key={`${item.candidate_id}-${item.error_code}`}>
        {candidateNames[item.candidate_id] || item.candidate_id}：{interventionText(item.error_code, item.message)}
      </li>)}
    </ul>
    <div className="flex flex-wrap gap-2">
      <button disabled={loading} className="btn-solid" onClick={() => onResolve("retry_agent")}>重新检索</button>
      <button disabled={loading} className="btn" onClick={() => onResolve("continue_with_warning")}>保留警告并继续</button>
      <button disabled={loading} className="btn" onClick={() => onResolve("skip_failed")}>跳过检索失败的候选人</button>
      <button disabled={loading} className="btn" onClick={() => onResolve("abort")}>终止本轮</button>
    </div>
  </section>;
}

/** 弹窗内单独管理浏览位置。首次打开跟随名单，之后只在弹窗内部切换，不改变面试选择。 */
function TraceBrowser({ runs, interventions, candidateNames, currentId }:
  Pick<Props, "runs" | "interventions" | "candidateNames" | "currentId">) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const pending = new Set(interventions.map(item => item.candidate_id));
  const initialId = interventions[0]?.candidate_id || currentId;
  const [selected, setSelected] = useState(initialId);
  // 已处理过的历史异常保留原始状态，只有仍在干预列表中的人才是待处理。
  const groups = runs.map(run => ({
    run, id: run.candidate_id, name: candidateNames[run.candidate_id] || run.candidate_id,
    status: pending.has(run.candidate_id) ? "pending" as const : run.status,
  }));
  const labels = {
    completed: "已完成", insufficient_evidence: "证据不足", pending: "待处理", needs_human_review: "曾需复核",
  };
  const needle = query.trim().toLowerCase();
  const visible = groups.filter(item => (filter === "all" || item.status === filter)
    && `${item.name} ${item.id}`.toLowerCase().includes(needle));
  const active = visible.find(item => item.id === selected) || visible[0];
  const missing = selected && !groups.some(item => item.id === selected);

  // 只移动弹窗左栏。排名靠后的候选人也能立即看见，背景页面的滚动位置保持不变。
  useEffect(() => {
    const box = list.current;
    const row = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!box || !row) return;
    if (row.offsetTop < box.scrollTop || row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = row.offsetTop - (box.clientHeight - row.offsetHeight) / 2;
    }
  }, [active?.id, filter, query]);

  return <div className={s.browser}>
    <aside className={s.sidebar} aria-label="候选人检索记录">
      <div className={s.tools}>
        <div className={s.filters} role="group" aria-label="按检索状态筛选">
          <button aria-pressed={filter === "all"} onClick={() => setFilter("all")}>全部 {runs.length}</button>
          {Object.entries(labels).map(([key, label]) => {
            const count = groups.filter(item => item.status === key).length;
            return count > 0 && <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {label} {count}
            </button>;
          })}
        </div>
        <label><Icon name="search" />
          <input type="search" aria-label="搜索候选人姓名或编号" placeholder="搜索姓名或编号" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
      </div>
      <div className={s.people} ref={list}>
        {visible.map(({ id, name, status }, index) => (
          <button key={id} aria-pressed={active?.id === id} onClick={() => setSelected(id)}
            onKeyDown={event => {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              const next = index + (event.key === "ArrowDown" ? 1 : -1);
              if (!visible[next]) return;
              setSelected(visible[next].id);
              list.current?.querySelectorAll("button")[next]?.focus({ preventScroll: true });
            }}>
            <Avatar name={name} />
            <span className="min-w-0">
              <b className="block truncate" title={name}>{name}</b>
              <small className={status === "completed" ? s.success : status === "insufficient_evidence" ? s.warning : s.error}>
                {labels[status]}
              </small>
            </span>
            {active?.id === id && <Icon name="next" size={16} />}
          </button>
        ))}
      </div>
    </aside>
    <div className={s.reading}>
      {missing && active && <p className={s.notice}>{candidateNames[selected] || selected} 暂无检索记录，当前显示 {active.name} 的记录。</p>}
      {active ? <RunDetail key={active.id} name={active.name} run={active.run} /> :
        <p role="status" className={s.empty}>没有符合条件的检索记录</p>}
    </div>
  </div>;
}

/** 按钮与弹窗共用名单页已有数据，打开记录不会再次发起匹配请求。 */
export default function AgentTracePanel(props: Props) {
  const [open, setOpen] = useState(false);
  const { runs, interventions, message, loading, threadId, stats, onResolve } = props;
  const pending = interventions.length > 0;
  return <>
    <button type="button" className={s.trigger} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(true)}>
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="6" cy="5" r="2.5" /><circle cx="18" cy="19" r="2.5" />
        <path d="M8.5 5h7a3.5 3.5 0 0 1 0 7h-7a3.5 3.5 0 0 0 0 7h7" />
      </svg>
      匹配过程与证据记录
      {pending && <span>{interventions.length} 人待处理</span>}
    </button>
    <Modal open={open} onClose={() => setOpen(false)} title="匹配过程与证据记录" maxWidthClass={s.dialog}>
      <Pipeline stats={stats} />
      {stats.screening && (!!stats.screening.added.length || !!stats.screening.pinned.length) &&
        <details className="shrink-0 border-b border-slate-100 px-6 py-3 text-sm">
          <summary className="cursor-pointer font-medium text-indigo-800">
            初筛复查 · 比纯关键词新增 {stats.screening.added.length} 人 · 人工补看 {stats.screening.pinned.length} 人
          </summary>
          <div className="mt-2 max-h-28 space-y-1 overflow-auto text-slate-600">
            {([["新增入围", stats.screening.added], ["让出名额", stats.screening.displaced], ["人工补看", stats.screening.pinned]] as const)
              .map(([text, ids]) => ids.length ? <p key={text}>{text} · {ids.map(id => props.candidateNames[id] || id).join("、")}</p> : null)}
          </div>
        </details>}
      {pending && <ReviewActions {...props} onResolve={action => { setOpen(false); onResolve(action); }} />}
      {runs.length ? <TraceBrowser {...props} /> :
        <p role="status" className={s.empty}>{loading ? "正在生成检索记录…" : "本轮暂无候选人检索记录。"}</p>}
      <footer className={s.footer}>
        {!pending && message && <p>{progressText(message)}</p>}
        {threadId && <span>任务编号 {threadId}</span>}
      </footer>
    </Modal>
  </>;
}
