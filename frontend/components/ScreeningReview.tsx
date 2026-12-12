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
  initialQuery?: string;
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
export default function ScreeningReview({ jobId, limit, initialQuery = "", onClose, onStart }: Props) {
  const [plan, setPlan] = useState<ScreenPlan>();
  const [advice, setAdvice] = useState<ScreenAdvice>();
  const [filter, setFilter] = useState<Filter>("added");
  const [single, setSingle] = useState(false);
  const [cap, setCap] = useState<number>();
  // 上次预览保留在原位，调整上限时禁用提交，避免旧名单被误当作新结果。
  const [updating, setUpdating] = useState(true);
  const [pinned, setPinned] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const ai = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setUpdating(true);
    previewScreening(jobId, limit, controller.signal, single, cap).then(data => {
      if (controller.signal.aborted) return;
      if (Boolean(data.one_per_resume) !== single || (data.scoring_limit ?? undefined) !== cap) {
        throw new Error("服务尚未支持这项调整，请重启服务后再试。");
      }
      setPlan(data);
      setAdvice(undefined); setPinned([]);
      list.current?.scrollTo({ top: 0 });
      setFilter(data.added.length ? "added" : data.total > data.budget ? "outside" : "inside");
    }).catch(e => { if (!controller.signal.aborted) setError(readable(e)); })
      .finally(() => { if (!controller.signal.aborted) setUpdating(false); });
    return () => { controller.abort(); ai.current?.abort(); };
  }, [jobId, limit, retry, single, cap]);

  useEffect(() => { list.current?.scrollTo({ top: 0 }); }, [filter, query]);

  /** AI 只给复查建议，实际补看必须由招聘人员点选。 */
  async function review() {
    if (!plan || updating || ai.current) return;
    setError("");
    setReviewing(true);
    const controller = new AbortController();
    ai.current = controller;
    try {
      const data = await reviewScreening(jobId, limit, plan.fingerprint, controller.signal, single, cap);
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

  const stale = Boolean(plan.one_per_resume) !== single || (plan.scoring_limit ?? undefined) !== cap;
  const blocked = updating || stale || reviewing;
  const options = limit ? [limit * 2, limit].filter(n => n < plan.default_budget) : [];
  const dupes = plan.duplicate_groups || [];
  const same = new Map(dupes.flatMap((group, i) => group.map(id => [id, i + 1] as const)));
  const distinct = plan.total - dupes.reduce((n, group) => n + group.length - 1, 0);
  const selected = selectionFor(plan, pinned);
  const current = new Set(plan.recommended);
  const outside = plan.rows.filter(r => !current.has(r.candidate_id));
  const swaps = plan.rows.filter(r => current.has(r.candidate_id) && !selected.has(r.candidate_id));
  const occupied = new Set(plan.recommended.map(id => same.get(id)).filter(Boolean));
  const canAdvise = outside.some(row => !single || !occupied.has(same.get(row.candidate_id)));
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
  // 查姓名时往往不知道人在入围还是落选区，跨标签搜索，始终说明是否会进入本轮评分。
  const rows = !needle ? groups[filter] : plan.rows.filter(row => [
    row.name, row.candidate_id, row.excerpt, ...row.matched, ...(row.matched_clues || []),
    ...row.unverified, ...row.negative, suggestions.get(row.candidate_id)?.excerpt,
  ].join(" ").toLowerCase().includes(needle));
  const names = new Map(plan.rows.map(row => [row.candidate_id, row.name]));
  /** 手动补看相同正文时，在组内交换人选，不挤掉其他正文的人。 */
  function change(id: string) {
    setPinned(ids => {
      if (ids.includes(id)) return ids.filter(v => v !== id);
      const group = same.get(id);
      return [...ids.filter(v => !single || !group || group !== same.get(v)), id];
    });
  }
  return <Modal open title="初筛复查" onClose={onClose} maxWidthClass="max-w-4xl">
    <div className={s.body + " " + s.screening}>
      <header className={s.between}>
        <div aria-live="polite"><h3>{updating ? "正在核对新名单…" : stale ? "上次预览" : plan.total + " 份简历，" + plan.budget + " 人进入详细评分"}</h3>
          <p className={s.hint}>{plan.one_per_resume ? "同文记录按初筛顺序保留一条。可在暂未入围中改选同组的另一条。" : !outside.length ? "本轮已覆盖所有已解析的简历，无需额外补看。" :
            !plan.has_conditions ? "岗位缺少技能条件，建议先校准岗位，或返回选择全部。" :
              "核对简历原文后，比只看标签新增 " + plan.added.length + " 人，名额不变。"}</p></div>
        {!!options.length && <label className={s.cap}>详细评分上限
          <select aria-label="详细评分上限" value={cap ?? 0} disabled={reviewing || updating}
            onChange={e => setCap(Number(e.target.value) || undefined)}>
            <option value={0}>默认 {plan.default_budget} 人</option>
            {options.map(n => <option key={n} value={n}>最多 {n} 人</option>)}
          </select>
        </label>}
      </header>
      {(initialQuery || cap || pinned.length > 0 || advice) && <p className={s.caution}>
        {initialQuery && "这里查的是最新简历。点击匹配会开始新一轮评分，原名单保留。"}
        {cap ? "缩小范围会减少模型用量，也可能漏掉合适的人。请先核对暂未入围名单。" : ""}
        {(pinned.length > 0 || advice) && "修改评分上限或同文选项会清空本次补看选择和 AI 建议。"}
      </p>}
      {!!dupes.length && <div className={s.sameBody}>
        <label><input type="checkbox" checked={single} disabled={reviewing || updating} onChange={e => setSingle(e.target.checked)} />
          相同正文只占一个名额</label>
        <span>{dupes.length} 组正文相同，{distinct} 份不同正文。只对本轮生效，不合并或删除记录。</span>
        <details><summary>核对同文记录</summary>
          {dupes.map((group, i) => <p key={i}>第 {i + 1} 组　{group.map(id => names.get(id) || id).join("、")}</p>)}
        </details>
      </div>}
      {!!plan.condition_notes?.length && <p className={s.hint}>{plan.condition_notes.join("　/　")}</p>}
      {canAdvise && <div className={s.assist + " " + s.between}>
        <span>{advice ? "AI 已复查 " + advice.reviewed.length + " 人，有 " + suggestions.size + " 条建议能定位原文。是否补看由你决定。" :
          "可选。点击后会把岗位要求和最多 6 份未入围简历的片段交给" + (plan.model_mode === "cloud" ? "云端模型" : "本地模型") + "。"}</span>
        {!advice && <button className="text-action" disabled={blocked} onClick={review}>
          <Icon name="spark" size={15} />{reviewing ? "正在复查…" : "AI 复查临界人选"}</button>}
      </div>}
      {error && <p role="alert" className={s.error}>{error} {stale && <button className="text-action" onClick={() => setRetry(n => n + 1)}>重新预览</button>}</p>}
      <div className={s.between}>
        <div className={"segments " + s.filters} role="group" aria-label="复查范围">
          {tabs.map(([key, title]) => <button key={key} aria-pressed={!needle && filter === key}
            onClick={() => { setQuery(""); setFilter(key); }}>{title}<span>{groups[key].length}</span></button>)}
        </div>
        <input className={"field " + s.search} type="search" aria-label="搜索复查名单" placeholder="搜全部 · 姓名或技能" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      {needle && <p className={s.hint} aria-live="polite">全部简历中找到 {rows.length} 人，搜索不改变名单。</p>}
      <div className={s.rows} ref={list}>
        {rows.map(row => {
          const id = row.candidate_id;
          const pick = pinned.includes(id);
          const suggestion = suggestions.get(id);
          const status = pick ? "已补看" : !selected.has(id) && row.included ? "将让出名额" :
            needle ? row.included ? "初筛入围" : "暂未入围" : row.included && !row.original ? "复查补回" :
            row.original && !row.included ? "原本入围" : row.tied ? "末位同分" : "";
          return <article key={id} className={s.row} data-pinned={pick}>
            <div className={s.person}><b title={row.name}>{row.name}</b>{same.has(id) && <small>同文 {same.get(id)}</small>}{status && <span>{status}</span>}</div>
            <div>
              {row.reason && row.extra_matches.length === row.matched.length && row.matched.length ? <p title={row.matched.join("、")}>{row.reason}</p> : <>
                <p title={row.matched.join("、")}>{row.matched.length ? "找到线索 · " + (row.matched_clues || row.matched).join("、") : "暂未找到匹配线索"}</p>
                {row.reason && <small className={s.why}>{row.reason}</small>}
              </>}
              {!!row.negative.length && <small className={s.negative}>有否定表述 · {row.negative.join("、")}</small>}
              {!!row.unverified.length && <small>待核实 · {row.unverified.join("、")}</small>}
              {suggestion && <p className={s.reason}>AI 建议 · {suggestion.reason}</p>}
              {(suggestion || row.excerpt) && <blockquote>{suggestion ? "简历原文" : row.source} · {suggestion?.excerpt || row.excerpt}</blockquote>}
            </div>
            {!row.included && <button className={pick ? "btn" : "text-action"} aria-pressed={pick}
              aria-label={(pick ? "撤销补看 " : "补看 ") + row.name}
              disabled={blocked || !pick && pinned.length >= Math.min(plan.budget, 100) && !(single && same.has(id) && pinned.some(p => same.get(p) === same.get(id)))} onClick={() => change(id)}>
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
              <small>将替换 {swaps.map(x => x.name).join("、")}。总共仍评 {selected.size} 人。</small></> :
              <><b>本轮详细评分 {plan.budget} 人</b><small>{outside.length ? "补看时会显示将被替换的人选，确认后生效。" : "评分后由你确认面试名单。"}</small></>}
          </div>
          <button className="btn-solid" disabled={blocked} onClick={() => onStart({ pinned_ids: pinned, fingerprint: plan.fingerprint, one_per_resume: single, scoring_limit: cap })}>
            {pinned.length ? "确认调整并匹配" : "按此名单匹配"}<Icon name="arrow" /></button>
        </div>
      </footer>
    </div>
  </Modal>;
}
