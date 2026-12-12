// 人工复核完整的已评分名单。只在点击应用时提交，预览和对照均在浏览器完成。
import { useMemo, useRef, useState } from "react";
import type { MatchResult, WorkflowResponse } from "@/types";
import type { AppliedReview, OrderPriority } from "@/types/selection";
import { orderNames, previewOrder } from "@/utils/review";
import { reorderWorkflow } from "@/services/api";
import { Icon } from "@/components/Workspace";
import Modal from "@/components/Modal";
import s from "@/styles/review.module.css";

type Props = {
  threadId: string;
  names: Record<string, string>;
  results: MatchResult[];
  groups: string[][];
  prior: string[];
  previous?: AppliedReview;
  selected: string[];
  initialLimit: number;
  completed: boolean;
  poolSize?: number;
  onScreen: (query: string) => void;
  onClose: () => void;
  onApplied: (value: WorkflowResponse) => void;
};

const dimensions = ["technical_skills", "project_relevance", "experience"] as const;
const orders = Object.keys(orderNames) as OrderPriority[];

/** 查看一份原评分的解释。直接展示本轮已经返回的证据，不为查看候选人发出新请求。 */
function Reason({ row, groupNames }: { row: MatchResult; groupNames: string[] }) {
  const evidence = row.evidence?.find(item => item.text)?.text;
  const [strength] = row.strengths || [];
  const [risk] = row.risks || [];
  return <div className={s.reason}>
    {!!groupNames.length && <p><b>相同正文</b>{groupNames.join("、")}。请先核对，登记姓名可能不同。</p>}
    <p><b>评分摘要</b>{row.summary || strength || "本轮没有评分摘要"}</p>
    {row.dimension_scores && <p><b>其他分项</b>
      <span>教育 {row.dimension_scores.education ?? "—"} / 10　领域 {row.dimension_scores.domain_relevance ?? "—"} / 10　表达 {row.dimension_scores.communication ?? "—"} / 5　风险调整 {row.dimension_scores.risk_penalty ?? "—"} 分</span>
    </p>}
    {risk && <p><b>待核实</b>{risk}</p>}
    <p><b>评分引用</b>{evidence || "本轮没有提供引用，请核对简历原文。"}</p>
  </div>;
}

/** 沿用原评分和候选人编号。排序偏好、显示人数、同文占位和暂缓人选互相独立。 */
export default function ReviewOrder({
  threadId, names, results, groups, prior, previous, selected, initialLimit, completed, poolSize, onScreen, onClose, onApplied,
}: Props) {
  const [order, setOrder] = useState<OrderPriority>(previous?.priority || "total");
  const [limit, setLimit] = useState(initialLimit);
  const [single, setSingle] = useState(previous?.one_per_resume || false);
  const [excluded, setExcluded] = useState<string[]>(previous?.excluded_ids || []);
  const [query, setQuery] = useState("");
  const [show, setShow] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const list = useRef<HTMLDivElement>(null);

  const rule = { priority: order, one_per_resume: single, excluded_ids: excluded };
  const preview = useMemo(() => previewOrder(results, prior, groups,
    {priority: order, one_per_resume: single, excluded_ids: excluded}, limit),
  [results, prior, groups, order, single, excluded, limit]);
  const { ids, entries, added, displaced, changed, suggested, gap } = preview;
  const before = new Set(prior);
  const checked = new Set(selected);
  const suggestedIds = new Set(suggested);
  // 原来明确勾选或取消的选择不被悄悄反转。新进名单的人仍需在下一步人工确认。
  const draft = ids.filter(id => before.has(id) ? checked.has(id) : suggestedIds.has(id));
  const needle = query.trim().toLocaleLowerCase();
  const label = (id: string) => names[id] || id;
  const shortNames = (values: string[]) => values.slice(0, 2).map(label).join("、") + (values.length > 2 ? " 等 " + values.length + " 人" : "");
  const visible = entries.filter(entry => !needle || [entry.id, label(entry.id)].some(x => x.toLocaleLowerCase().includes(needle)));
  const choices = Array.from(new Set([5, 10, 15, initialLimit])).filter(n => n && (n < results.length || n === initialLimit)).sort((a, b) => a - b);
  const hidden = entries.filter(e => !e.rank && !e.sameAs && !e.deferred);
  const qualified = hidden.filter(e => e.row.total_score >= 65).length;
  const boundary = gap == null ? "" : gap === 0 ? "第 " + (ids.length + 1) + " 名与末位同分" :
    "第 " + (ids.length + 1) + " 名距前 " + ids.length + " 差 " + gap + " 分";
  const unscored = Math.max(0, (poolSize ?? results.length) - results.length);
  const hasDup = groups.length > 0;
  const oldGroups = groups.filter(group => group.filter(id => before.has(id)).length > 1).length;
  const shows = (value: string) => setShow(key => key === value ? "" : value);

  /** 改条件后返回顶部，避免把下一次预览当成旧记录。 */
  function rewind() {
    setError(""); setShow(""); list.current?.scrollTo({top: 0});
  }

  /** 回到打开窗口时的条件，不改变上一版的已确认状态。 */
  function reset() {
    setOrder(previous?.priority || "total"); setLimit(initialLimit);
    setSingle(previous?.one_per_resume || false); setExcluded(previous?.excluded_ids || []);
    setQuery(""); rewind();
  }

  /** 先生成一份独立待确认名单，保留原任务。失败时不关闭当前对照。 */
  async function apply() {
    if (lock.current || !changed || !ids.length) return;
    lock.current = true; setError(""); setBusy(true);
    try {
      const result = await reorderWorkflow(threadId, {
        ...rule, limit, expected_ids: ids, draft_ids: draft, source_status: completed ? "completed" : "pending_review",
      });
      onApplied(result);
    } catch (reason) {
      setError(reason instanceof Error && reason.message !== "Failed to fetch" ? reason.message : "暂时无法调整。原名单仍然保留，请稍后重试。");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return <Modal title="全部评分与调整排名" open onClose={() => { if (!lock.current) onClose(); }} maxWidthClass={"max-w-4xl " + s.dialog}>
    <div className={s.body}>
      <div className={s.controls}>
        <div className={s.topline}>
          <div>
            <h3>已评分 {results.length} 人<span>复用原分，不调用 AI</span></h3>
            <p>{unscored ? "本轮另有 " + unscored + " 份简历未评分。" : "仅调整这批人的排序和显示范围。"}{completed ? "原面试名单不变。" : "下一步仍由你确认面试名单。"}</p>
          </div>
          <button className="text-action" disabled={busy} onClick={reset}>还原本次调整</button>
        </div>
        <fieldset disabled={busy} className={s.controlRow}>
          <div role="group" className={"segments " + s.options} aria-label="排序依据">
            {orders.map(key => <button key={key} aria-pressed={order === key}
              disabled={key !== "total" && results.some(r => typeof r.dimension_scores?.[key] !== "number")}
              onClick={() => { setOrder(key); rewind(); }}>{orderNames[key]}</button>)}
          </div>
          <label>显示
            <select aria-label="调整后显示人数" value={limit} onChange={e => { setLimit(Number(e.target.value)); rewind(); }}>
              {choices.map(n => <option key={n} value={n}>前 {n} 人</option>)}
              <option value={0}>全部可选</option>
            </select>
          </label>
          <input type="search" aria-label="搜索已评分的人" placeholder="搜索姓名或编号" value={query}
            onChange={e => {setQuery(e.target.value); rewind();}} />
        </fieldset>
        {hasDup && <div className={s.dupes}>
          <label><input type="checkbox" checked={single} disabled={busy} onChange={e => { setSingle(e.target.checked); rewind(); }} />
            相同正文只占一个名额</label>
          <span>{single ? "每组保留排名靠前的一条，后面的人依次补位。" :
            oldGroups ? "原排名中有 " + oldGroups + " 组相同正文重复占位。" : "已评分中有 " + groups.length + " 组相同正文。"}不会合并或删除记录。</span>
        </div>}
        <div className={s.meta} aria-live="polite">
          <span>{order === "total" ? "按原总分排序" : "先看" + orderNames[order].slice(0,2) + "分，同分看总分"} · 总分达到 65 分默认建议面试</span>
          {query ? <span>找到 {visible.length} 人，搜索不改变排名</span> :
            <span>{boundary || (qualified ? "另有 " + qualified + " 人达到建议线，排在名额外" : "预览显示 " + ids.length + " 人")}</span>}
        </div>
      </div>
      <div className={s.table} role="region" aria-label="本轮所有评分" tabIndex={0} ref={list}>
        <div className={s.grid + " " + s.tableHead}>
          <span>名次</span><span>候选人 · 点姓名看依据</span><span data-active={order==="total"}>总分</span>
          <span data-active={order==="technical_skills"}>技术 / 30</span>
          <span data-active={order==="project_relevance"}>项目 / 20</span>
          <span data-active={order==="experience"}>经验 / 15</span><span>本轮操作</span>
        </div>
        {visible.map((entry, i) => {
          const {id, rank, oldRank, sameAs, group, deferred, row} = entry;
          const inBefore = oldRank != null;
          const newHere = !!rank && !inBefore;
          const left = !rank && inBefore;
          const state = deferred ? "已暂缓" : sameAs ? "同文让位" : newHere ? "新进入" : left ? "让出名额" : "";
          const start = !needle && !rank && (i === 0 || visible[i-1].rank);
          return <div key={id} className={s.person} data-outside={!rank}>
            {start && <div className={s.boundary}>以下 {entries.length - ids.length} 人已评分，未进入当前预览</div>}
            <div className={s.grid}>
              <span className={s.rank}>{entry.position ?? "—"}</span>
              <button className={s.name} aria-label={"核对评分 · " + label(id)} aria-expanded={show===id} onClick={() => shows(id)}>
                <b title={label(id)}>{label(id)}</b>
                {state && <small data-in={newHere}>{state}</small>}
                {!state && row.output_source === "rule_fallback" && <small>规则估分</small>}
                {!state && row.output_source !== "rule_fallback" && !rank && row.total_score >= 65 && <small>达到建议线</small>}
                {!!group && !sameAs && <em title={groups[group-1].map(label).join("、")}>同文 {group}</em>}
                <Icon name={show===id ? "down" : "next"} size={13} />
              </button>
              <strong data-active={order==="total"}>{row.total_score}</strong>
              {dimensions.map(key=><span key={key} data-active={order===key}>{row.dimension_scores?.[key] ?? "—"}</span>)}
              <button className={s.defer} aria-label={(deferred ? "恢复 " : "暂缓 ") + label(id)} disabled={busy}
                onClick={() => { setExcluded(values => deferred ? values.filter(k => k!==id) : [...values, id]); rewind(); }}>
                {deferred ? "恢复" : "暂缓"}</button>
            </div>
            {show === id && <Reason row={row} groupNames={group ? groups[group - 1].map(label) : []} />}
          </div>;
        })}
        {!visible.length && <div className={s.empty}>
          本轮已评分的人中没有找到。<button className="text-action" onClick={()=>setQuery("")}>清除搜索</button>
          <button className="text-action" disabled={busy} onClick={() => onScreen(query.trim())}>到初筛复查里找</button>
        </div>}
      </div>
      <footer className={s.footer}>
        <div role="status" className={s.status}>
          {error ? <span role="alert">{error}</span> : !ids.length ? <b>没有可展示的人选，请恢复至少一人。</b> :
            !changed ? <b>人选和顺序未变</b> : !added.length && !displaced.length ? <b>人选不变，顺序有调整</b> :
            <b>{!!added.length && "新进入 " + shortNames(added)}{!!added.length && !!displaced.length && "　·　"}{!!displaced.length && "移出 " + shortNames(displaced)}</b>}
          <p>{changed ? "新版本会保留原有勾选，新进人选按建议线预选。可返回上一版。" : "可切换排序依据，或暂缓某人让下一位补进来。"}</p>
        </div>
        <button className="btn-solid" disabled={busy || !changed || !ids.length} onClick={apply}>
          {busy ? "准备名单…" : "应用并核对名单"}<Icon name="arrow" size={16} /></button>
      </footer>
    </div>
  </Modal>;
}
