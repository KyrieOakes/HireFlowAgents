// 开始匹配前对照入围变化。预览、AI 建议、人工选择分开处理，避免未确认的建议改变名单。
import { useEffect, useRef, useState } from "react";
import type { ScreenAdvice, ScreenChoice, ScreenPlan, ScreenRow } from "@/types/selection";
import { previewScreening, reviewScreening } from "@/services/api";
import { selectionFor } from "@/utils/selection";
import Modal from "@/components/Modal";
import { Icon } from "@/components/Workspace";
import s from "@/styles/intake.module.css";

interface Props {
  jobId: string;
  limit: number;
  onClose: () => void;
  onStart: (choice: ScreenChoice) => void;
}

type Filter = "added" | "outside" | "inside" | "advice";

/** 对网络错误提供可重试的中文提示。 */
function readable(error: unknown) {
  return error instanceof Error && error.message !== "Failed to fetch" ? error.message : "服务暂时不可用，请稍后重试。";
}

/** 弹窗按岗位和人数挂载。关闭后中断前端等待，不把旧结果移给另一个岗位。 */
export default function ScreeningReview({ jobId, limit, onClose, onStart }: Props) {
  const [plan, setPlan] = useState<ScreenPlan>();
  const [advice, setAdvice] = useState<ScreenAdvice>();
  const [filter, setFilter] = useState<Filter>("added");
  const [pinned, setPinned] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [query, setQuery] = useState("");
  const ai = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    previewScreening(jobId, limit, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setPlan(data);
      setFilter(data.added.length ? "added" : data.total > data.budget ? "outside" : "inside");
    }).catch(e => { if (!controller.signal.aborted) setError(readable(e)); });
    return () => { controller.abort(); ai.current?.abort(); };
  }, [jobId, limit, retry]);

  useEffect(() => { list.current?.scrollTo({ top: 0 }); }, [filter, query]);

  /** AI 只给复查建议，实际补看必须由招聘人员点选。 */
  async function review() {
    if (!plan || ai.current) return;
    setError("");
    setReviewing(true);
    const controller = new AbortController();
    ai.current = controller;
    try {
      const data = await reviewScreening(jobId, limit, plan.fingerprint, controller.signal);
      if (!controller.signal.aborted) {
        setAdvice(data);
        setQuery("");
        setFilter("advice");
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(readable(e));
    } finally {
      if (!controller.signal.aborted) setReviewing(false);
      ai.current = null;
    }
  }

  if (!plan) return <Modal title="初筛复查" open onClose={onClose}>
    <div className="p-7 text-sm" role="status">{error ? <>{error} <button className="text-action" onClick={() => setRetry(n => n + 1)}>重试</button></> : "正在核对简历原文…"}</div>
  </Modal>;

  const selected = selectionFor(plan, pinned);
  const current = new Set(plan.recommended);
  const outside = plan.rows.filter(r => !current.has(r.candidate_id));
  const swaps = plan.rows.filter(r => current.has(r.candidate_id) && !selected.has(r.candidate_id));
  const suggestions = new Map(advice?.suggestions.map(item => [item.candidate_id, item]));
  const groups: Record<Filter, ScreenRow[]> = {
    added: plan.rows.filter(row => row.included && !row.original),
    inside: plan.rows.filter(row => row.included),
    outside,
    advice: outside.filter(row => suggestions.has(row.candidate_id)),
  };
  const tabs: [Filter, string][] = [["added", "新增入围"], ["outside", "暂未入围"], ["inside", "初筛入围"]];
  if (advice) tabs.push(["advice", "AI 建议"]);
  const needle = query.trim().toLowerCase();
  const rows = groups[filter].filter(row => [row.name, row.candidate_id, row.excerpt, ...row.matched, ...row.unverified, ...row.negative, suggestions.get(row.candidate_id)?.excerpt].join(" ").toLowerCase().includes(needle));
  const names = new Map(plan.rows.map(row => [row.candidate_id, row.name]));
  const change = (id: string) => setPinned(ids => ids.includes(id) ? ids.filter(v => v !== id) : [...ids, id]);
  return <Modal open title="初筛复查" onClose={onClose} maxWidthClass="max-w-4xl">
    <div className={s.body}>
      <header className={s.between}>
        <div><h3>{plan.total} 份简历，{plan.budget} 人进入详细评分</h3>
          <p className={s.hint}>{!outside.length ? "本轮已覆盖所有已解析的简历，无需额外补看。" :
            !plan.has_conditions ? "岗位缺少技能条件，建议先校准岗位，或返回选择全部。" :
              "核对简历原文后，比只看标签新增 " + plan.added.length + " 人，名额不变。"}</p></div>
        {!!outside.length && !advice && <button className="btn" disabled={reviewing} onClick={review}>
          <Icon name="spark" />{reviewing ? "正在复查…" : "AI 复查临界人选"}</button>}
      </header>
      {!!outside.length && <div className={s.assist}>
        {advice ? "AI 已复查 " + advice.reviewed.length + " 人，保留 " + suggestions.size + " 条能定位原文的建议。是否补看由你决定。" :
          "点击 AI 复查，会把岗位要求和最多 6 份未入围简历的片段交给" + (plan.model_mode === "cloud" ? "云端模型" : "本地模型") + "。可跳过，直接核对。"}
      </div>}
      {error && <p role="alert" className={s.error}>{error}</p>}
      <div className={s.between}>
        <div className={"segments " + s.filters} role="group" aria-label="复查范围">
          {tabs.map(([key, title]) => <button key={key} aria-pressed={filter === key}
            onClick={() => { setQuery(""); setFilter(key); }}>{title}<span>{groups[key].length}</span></button>)}
        </div>
        <input className={"field " + s.search} type="search" aria-label="搜索复查名单" placeholder="姓名、编号或技能" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      <div className={s.rows} ref={list}>
        {rows.map(row => {
          const id = row.candidate_id;
          const pick = pinned.includes(id);
          const suggestion = suggestions.get(id);
          const status = pick ? "已补看" : !selected.has(id) && row.included ? "将让出名额" : row.included && !row.original ? "复查补回" :
            row.original && !row.included ? "原本入围" : row.tied ? "末位同分" : "";
          return <article key={id} className={s.row} data-pinned={pick}>
            <div className={s.person}><b>{row.name}</b>{status && <span>{status}</span>}</div>
            <div>
              {row.reason && row.extra_matches.length === row.matched.length && row.matched.length ? <p>{row.reason}</p> : <>
                <p>{row.matched.length ? "找到线索 · " + row.matched.join("、") : "暂未找到匹配线索"}</p>
                {row.reason && <small className={s.why}>{row.reason}</small>}
              </>}
              {!!row.negative.length && <small className={s.negative}>有否定表述 · {row.negative.join("、")}</small>}
              {!!row.unverified.length && <small>待核实 · {row.unverified.join("、")}</small>}
              {suggestion && <p className={s.reason}>AI 建议 · {suggestion.reason}</p>}
              {(suggestion || row.excerpt) && <blockquote>{suggestion ? "简历原文" : row.source} · {suggestion?.excerpt || row.excerpt}</blockquote>}
            </div>
            {!row.included && <button className={pick ? "btn" : "text-action"} aria-pressed={pick}
              aria-label={(pick ? "撤销补看 " : "补看 ") + row.name}
              disabled={!pick && pinned.length >= Math.min(plan.budget, 100)} onClick={() => change(id)}>
              {pick ? "撤销补看" : "补看此人"}</button>}
          </article>;
        })}
        {!rows.length && <p className="py-10 text-center text-slate-500">{needle ? "没有符合搜索条件的记录。" :
          filter === "advice" ? "暂时没有能核对原文的补看建议。" : "这一组暂无候选人。"}</p>}
      </div>
      <footer className={s.foot}>
        <div className={s.between}>
          <div className={s.effect} aria-live="polite">
            {pinned.length ? <><b>补看 {pinned.map(id => names.get(id)).join("、")}</b>
              <small>将替换末位的 {swaps.map(x => x.name).join("、")}。总共仍评 {selected.size} 人。</small></> :
              <><b>本轮详细评分 {plan.budget} 人</b><small>{outside.length ? "补看时会显示将被替换的人选，确认后生效。" : "评分后由你确认面试名单。"}</small></>}
          </div>
          <button className="btn-solid" onClick={() => onStart({ pinned_ids: pinned, fingerprint: plan.fingerprint })}>
            {pinned.length ? "确认调整并匹配" : "按此名单匹配"}<Icon name="arrow" /></button>
        </div>
      </footer>
    </div>
  </Modal>;
}
