// 新岗位与既有岗位共用校准界面。预演只展示已解析简历的线索数量。
import { useEffect, useMemo, useState } from "react";
import type { Impact, Option } from "@/types/selection";
import { previewImpact } from "@/services/api";
import { confirmedCriteria } from "@/utils/selection";
import { Icon } from "@/components/Workspace";
import s from "@/styles/intake.module.css";

interface Props {
  options: Option[];
  initial?: Option[];
  onChange: (items: Option[]) => void;
  disabled: boolean;
}

const priorities = [["required", "必备"], ["preferred", "加分"], ["interview", "面试确认"], ["off", "不采用"]] as const;

/** 快速切换时取消旧请求。结果只对应当前条件，不沿用上次的数字。 */
function ImpactSummary({ options, initial }: Pick<Props, "options" | "initial">) {
  // 初始版本固定到用户打开校准时，连续调几项也能对照起点。
  const [before] = useState(() => (initial || options).filter(o => o.level === "required").map(o => o.label));
  const [expanded, setExpanded] = useState(false);
  const labels = { none: "未设必备", found: "均有线索", unknown: "待核实", negative: "有否定表述" };
  const criteria = useMemo(() => confirmedCriteria(options), [options]);
  const [view, setView] = useState<{ criteria: typeof criteria; data: Impact }>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  // 展开名单时保留对应的统计数字，条件有实质变化才切回加载状态。
  const data = view?.criteria === criteria ? view.data : undefined;
  const needDetails = expanded && !data?.changes.length;
  const required = criteria.filter(item => item.level === "required").length;
  useEffect(() => {
    const controller = new AbortController();
    if (data && (!needDetails || !data.changed)) return;
    setFailed(false);
    const timer = window.setTimeout(() => {
      previewImpact(criteria, before, needDetails, controller.signal).then(result => {
        if (!controller.signal.aborted) setView({ criteria, data: result });
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    }, data ? 0 : 260);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [criteria, retry, needDetails, before, data]);

  return <section className={s.impact} aria-live="polite">
    <div className={s.between}><h3>条件预演</h3>{data && <small>{data.total} 份已解析简历</small>}</div>
    {!data ? failed ? <p>预演暂不可用，不影响保存。<button className="text-action" onClick={() => setRetry(n => n + 1)}>重试</button></p> :
      <p>正在核对简历里的线索…</p> : !data.total ? <p>简历库里还没有已解析的简历。可以先保存岗位，导入简历后再校准。</p> :
      !required ? <p>还没有必备条件。加分项会参与初筛，面试确认项只用于追问。</p> : <>
        <div className={s.numbers}>
          <div><strong>{data.all_required.found}</strong>均有线索</div>
          <div><strong>{data.all_required.unknown}</strong>待核实</div>
          <div><strong>{data.all_required.negative}</strong>有否定表述</div>
        </div>
        <p>按 {required} 项必备条件估算。没写的保留为待核实，不会直接淘汰。</p>
      </>}
    {!!data?.changed && <div className={s.changes}>
      <button className="text-action" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "收起" : "查看"} {data.changed} 人的变化
      </button>
      {expanded && <div className={s.affected} tabIndex={0} aria-label="必备条件调整前后">
        {needDetails && <p className="px-3 pb-2">{failed ? <button className="text-action" onClick={() => setRetry(n => n + 1)}>获取名单失败，点击重试</button> : "加载变化名单…"}</p>}
        {data.changes.map(row => <div key={row.candidate_id}>
          <b title={row.candidate_id}>{row.name}</b>
          <small>{labels[row.before]} → {labels[row.after]}</small>
          {!!row.labels.length && <small>涉及 {row.labels.join("、")}</small>}
        </div>)}
      </div>}
    </div>}
    {!!data?.total && !!criteria.length && <details className={s.breakdown}>
      <summary>看每项条件</summary>
      {criteria.map(({ label }) => {
        const row = data.conditions[label];
        return row && <div key={label}><b>{label}</b>
          <small>有线索 {row.found} · 待核实 {row.unknown} · 否定 {row.negative}</small></div>;
      })}
    </details>}
  </section>;
}

/** 每个条件只归到一组。新增条件先放在面试确认，避免用户尚未确定就被用于筛选。 */
export default function JobConditions({ options, initial, onChange, disabled }: Props) {
  const [term, setTerm] = useState("");
  const label = term.trim().replace(/\s+/g, " ");
  const duplicate = options.some(o => o.label.toLowerCase() === label.toLowerCase());
  function add() {
    if (!label || duplicate || options.length >= 40 || disabled) return;
    onChange([...options, { label, level: "interview" }]);
    setTerm("");
  }

  return <div className={s.columns}>
    <div>
      {options.map((item, i) => <div key={item.label} className={s.condition}>
        <div><b>{item.label}</b>{item.suggested && <span className={s.suggest}>原文未列</span>}
          {item.reason && <small>{item.reason}</small>}</div>
        <select aria-label={item.label + " 的优先级"} disabled={disabled} value={item.level}
          data-level={item.level} onChange={event => {
            const level = event.target.value as Option["level"];
            onChange(options.map((entry, j) => i === j ? { ...entry, level } : entry));
          }}>
          {priorities.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </select>
      </div>)}
      {!options.length && <p className={s.hint}>没有识别到明确的岗位条件，可以手动补充。</p>}
      <div className={s.add}>
        <input className="field" aria-label="补充一项条件" placeholder="补充条件，如独立部署" disabled={disabled || options.length >= 40}
          value={term} maxLength={80} onChange={e => setTerm(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }} />
        <button className="btn" disabled={!label || duplicate || disabled || options.length >= 40} onClick={add}><Icon name="plus" />添加</button>
      </div>
      {duplicate && <small>已有这项条件，可以直接修改优先级。</small>}
    </div>
    <div className={s.stick}>
      <ImpactSummary options={options} initial={initial} />
      <p className={s.hint}>必备和加分用于匹配。面试确认项留给面试官追问，不参与初筛。不采用的条件不会写入筛选清单。</p>
    </div>
  </div>;
}
