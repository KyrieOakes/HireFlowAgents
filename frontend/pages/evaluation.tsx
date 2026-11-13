// 评测中心：用同一份发布快照呈现指标、逐条证据与可阅读的数据集。

import Head from "next/head";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { EvaluationDashboard, EvaluationReview, EvaluationCase, ReviewVerdict } from "@/types/evaluation";
import s from "@/styles/evaluation.module.css";

type Tab = "overview" | "reviews" | "dataset";
const VERDICTS: Record<ReviewVerdict, string> = { supported: "支持", unsupported: "不支持", not_applicable: "不适用" };
const GRADES = ["不符合预设要求", "部分匹配 / 待核验", "达到预设面试门槛", "预设优先面试"];

/** 全页统一显示百分比，缺失值保留破折号而不是补零。 */
function percent(value: number | null, digits = 0) {
  return value === null ? "—" : `${(value * 100).toFixed(digits)}%`;
}

/** 小型线性图标，无远程字体、装饰图像或额外依赖。 */
function Icon({ kind }: { kind: "download" | "search" | "arrow" | "close" | "info" }) {
  const paths = {
    download: "M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4",
    search: "M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0",
    arrow: "m9 5 7 7-7 7",
    close: "m6 6 12 12M18 6 6 18",
    info: "M12 11v6m0-10v.1M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  };
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[kind]} /></svg>;
}

/** 判定标签同时使用文字和色调，避免只靠颜色表达结果。 */
function Verdict({ value }: { value: ReviewVerdict }) {
  return <span className={`${s.verdict} ${value === "unsupported" ? s.verdictUnsupported : value === "not_applicable" ? s.verdictNA : ""}`}>{VERDICTS[value]}</span>;
}

/** 详情抽屉支持Escape、焦点限制和关闭后回到原触发按钮。 */
function Drawer({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") closeRef.current();
      if (event.key === "Tab") {
        const items = ref.current?.querySelectorAll<HTMLElement>('button,a[href],input,select,[tabindex="0"]');
        if (!items?.length) return;
        const first = items[0], last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = overflow; document.removeEventListener("keydown", onKey); previous?.focus(); };
  }, []);
  return <div className={s.overlay} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <aside className={s.drawer} role="dialog" aria-modal="true" aria-labelledby="evaluation-drawer-title" ref={ref}>
      <div className={s.drawerHead}><h2 id="evaluation-drawer-title">{title}</h2><button className={s.close} onClick={onClose} aria-label="关闭详情"><Icon kind="close" /></button></div>
      {children}
    </aside>
  </div>;
}

/** 单个关键指标保留适用范围和复核方式，避免把样例比例当成通用准确率。 */
function Metric({ label, value, suffix, note, tag }: { label: string; value: string; suffix: string; note: string; tag?: string }) {
  return <div className={s.kpi}><div className={s.kpiLabel}>{label}{tag && <span className={s.microBadge}>{tag}</span>}</div>
    <div className={s.metric}>{value}<small>{suffix}</small></div><div className={s.metricNote}>{note}</div></div>;
}

/** 总览图表使用发布快照的真实计数，图上可直接进入对应记录。 */
function Overview({ data, openReviews, openCase }: { data: EvaluationDashboard; openReviews: (verdict: string, issue?: string) => void; openCase: (caseId: string) => void }) {
  const review = data.review;
  const maxIssue = Math.max(1, ...review.issue_breakdown.map((issue) => issue.count));
  const before = data.comparison.before, after = data.comparison.after;
  return <>
    <div className={s.kpis}>
      <Metric label="源文支持率" value={review.faithfulness === null ? "—" : (review.faithfulness * 100).toFixed(1)} suffix="%" note={`${review.supported} / ${review.supported + review.unsupported} 条输出片段有依据`} tag="AI 复核" />
      <Metric label="原文引用有效率" value={review.citation_source_validity === null ? "—" : (review.citation_source_validity * 100).toFixed(0)} suffix="%" note="引用能否在原文定位，与语义支持分开计算" />
      <Metric label="评分契约异常" value={String(after.score_issues)} suffix={`/ ${after.candidate_count}`} note={`修复前 ${before.score_issues} 条 · 修复后由代码计算总分`} />
    </div>
    <div className={s.twoCols}>
      <section className={s.panel}><div className={s.panelBody}>
        <div className={s.panelHeading}><h2>输出片段复核</h2><span className={s.quiet}>{review.total} 条 · 覆盖 {percent(review.coverage)}</span></div>
        <div className={s.supportChart} role="group" aria-label="支持与不支持片段分布">
          {(["supported", "unsupported", "not_applicable"] as ReviewVerdict[]).map((kind) => review[kind] > 0 &&
            <button key={kind} className={`${s.supportSegment} ${kind === "supported" ? s.supported : kind === "unsupported" ? s.unsupported : s.notApplicable}`}
              style={{ width: `${review[kind] / review.total * 100}%` }} onClick={() => openReviews(kind)}
              aria-label={`查看${VERDICTS[kind]}的${review[kind]}条结论`}>{review[kind]}</button>)}
        </div>
        <div className={s.legend}>{(["supported", "unsupported", "not_applicable"] as ReviewVerdict[]).map((kind) =>
          <div className={s.legendItem} key={kind}><span className={`${s.swatch} ${kind === "supported" ? s.supported : kind === "unsupported" ? s.unsupported : s.notApplicable}`} />
            <span>{VERDICTS[kind]}<strong className={s.legendNumber}>{review[kind]}</strong></span></div>)}</div>
        <div className={s.chartFoot}><span>按输出片段复核，复合句保留原样。<br />这些片段不等于独立事实或事故数。</span><button className={s.textButton} onClick={() => openReviews("all")}>查看全部依据</button></div>
      </div></section>
      <section className={s.panel}><div className={s.panelBody}>
        <div className={s.panelHeading}><h2>不支持结论的问题类型</h2><span className={s.quiet}>{review.unsupported} 条</span></div>
        {review.issue_breakdown.map((issue) => <button key={issue.type} className={s.issueRow} onClick={() => openReviews("unsupported", issue.type)} aria-label={`查看${issue.label}，${issue.count}条`}>
          <span><span className={s.issueLabel}>{issue.label}</span><span className={s.issueTrack}><span className={s.issueFill} style={{ width: `${issue.count / maxIssue * 100}%` }} /></span></span><span className={s.issueValue}>{issue.count}</span>
        </button>)}
        <div className={s.axis}><span>0</span><span>{maxIssue} 条</span></div>
      </div></section>
    </div>
    <div className={s.twoCols}>
      <section className={s.panel}><div className={s.panelBody}>
        <div className={s.panelHeading}><h2>关键词基线 · 场景表现</h2><div className={s.baselineLegend}><span><i className={`${s.swatch} ${s.supported}`} />P@5</span><span><i className={`${s.swatch} ${s.unsupported}`} />粗筛召回</span></div></div>
        {data.dataset.cases.map((item) => <div key={item.case_id} className={s.scenario}>
          <button className={s.scenarioName} onClick={() => openCase(item.case_id)}>{item.title}<small>{item.candidates.length} 份简历</small></button>
          <div>{[{ name: "P@5", value: item.baseline.precision_at_k, color: "#2c526c" }, { name: "粗筛召回", value: item.baseline.prescreen_recall, color: "#b18d55" }].map((series) =>
            <div className={s.series} key={series.name} aria-label={`${item.title}${series.name} ${percent(series.value)}`}><div className={s.seriesTrack}>{series.value !== null && <span className={s.seriesFill} style={{ width: `${series.value * 100}%`, background: series.color }} />}</div><span className={s.seriesValue}>{percent(series.value)}</span></div>)}</div>
        </div>)}
        <div className={s.baselineAxis}><span>0%</span><span>50%</span><span>100%</span></div>
        <div className={s.chartFoot}><span>4 个合成场景，各重复 3 次。无合格者时召回率不适用。<br />不足 5 名合格者时，结合实际名单质量判断。</span></div>
      </div></section>
      <section className={s.panel}><div className={s.panelBody}>
        <div className={s.panelHeading}><h2>评分一致性 · 修复前后</h2><span className={s.quiet}>同一 6 人案例</span></div>
        <div className={s.compare}>{[before, after].map((stage, index) => <div className={s.compareStage} key={stage.experiment_id}>
          <div className={s.stageLabel}>{index === 0 ? "BEFORE" : "AFTER"}</div><div className={s.stageTitle}>{stage.label}</div>
          <div className={s.compareMetric}>{stage.score_issues}<small> / {stage.candidate_count} 条异常</small></div>
          <div className={s.countTrack}><span className={`${s.countFill} ${stage.score_issues === 0 ? s.zero : ""}`} style={stage.score_issues ? { width: `${stage.score_issues / stage.candidate_count * 100}%` } : {}} /></div>
          <div className={s.quiet}>原生模型 {stage.output_sources.llm} 条<br />规则兜底 {stage.output_sources.rule_fallback} 条</div>
        </div>)}</div>
        <div className={s.formula}>正向维度满分 90，归一化后再扣风险分。<code>总分 = clip(正向分 ÷ 90 × 100 + 风险分, 0, 100)</code></div>
        <div className={s.statusNote}>评分算术已修复，源文与引用质量仍未通过验收。</div>
      </div></section>
    </div>
  </>;
}

/** 可读数据集浏览器：原文、岗位和预设标签并列，不将合成标签包装成专家意见。 */
function DatasetBrowser({ cases, caseFilter, setCaseFilter }: { cases: EvaluationCase[]; caseFilter: string; setCaseFilter: (value: string) => void }) {
  const [query, setQuery] = useState("");
  const all = useMemo(() => cases.flatMap((item) => item.candidates.map((candidate) => ({ key: `${item.case_id}:${candidate.candidate_id}`, item, candidate }))), [cases]);
  const visible = useMemo(() => all.filter(({ item, candidate }) => (caseFilter === "all" || item.case_id === caseFilter)
    && `${candidate.candidate_id} ${candidate.profile?.name || ""} ${candidate.resume_text}`.toLowerCase().includes(query.trim().toLowerCase())), [all, caseFilter, query]);
  const [selectedKey, setSelectedKey] = useState(visible[0]?.key || "");
  useEffect(() => { if (!visible.some((record) => record.key === selectedKey)) setSelectedKey(visible[0]?.key || ""); }, [visible, selectedKey]);
  const selected = visible.find((record) => record.key === selectedKey);
  return <>
    <div className={s.caseFilters} role="group" aria-label="按评测场景筛选资料">
      <button className={`${s.caseChip} ${caseFilter === "all" ? s.caseActive : ""}`} aria-pressed={caseFilter === "all"} onClick={() => { setCaseFilter("all"); setQuery(""); }}>全部场景<span>{all.length}</span></button>
      {cases.map((item) => <button className={`${s.caseChip} ${caseFilter === item.case_id ? s.caseActive : ""}`} aria-pressed={caseFilter === item.case_id} onClick={() => { setCaseFilter(item.case_id); setQuery(""); }} key={item.case_id}>{item.title}<span>{item.candidates.length}</span></button>)}
    </div>
    <div className={s.toolbar}><div className={s.search}><Icon kind="search" /><input className={s.input} aria-label="搜索数据集资料" placeholder="搜索当前范围的候选人、技能或原文" value={query} onChange={(event) => setQuery(event.target.value)} /></div><span className={s.quiet}>合成数据 · 预设匹配标签</span></div>
    <section className={s.panel}>
      <div className={s.resultsMeta}><span>当前范围 <strong>{visible.length}</strong> 份资料</span><span>原文与输入画像分别展示</span></div>
      {!visible.length ? <div className={s.empty}>没有匹配的资料<br /><button className={s.button} onClick={() => { setQuery(""); setCaseFilter("all"); }}>清空筛选</button></div> : <div className={s.browser}>
        <div className={s.candidateList} role="group" aria-label="候选人资料列表">{visible.map(({ key, item, candidate }) => <button className={`${s.candidate} ${selectedKey === key ? s.candidateActive : ""}`} key={key} aria-pressed={selectedKey === key} onClick={() => setSelectedKey(key)}>
          <div className={s.candidateName}>{candidate.candidate_id}</div><div className={s.candidateMeta}><span>{item.title}</span><span>预设 {candidate.grade} 级</span></div><div className={s.candidateSkills}>{candidate.profile?.skills?.slice(0, 4).join(" · ") || "未列技能"}</div>
        </button>)}</div>
        {selected && <div className={s.candidateBody} data-testid="candidate-detail">
          <div className={s.candidateHeader}><div><h2>{selected.candidate.profile?.name || selected.candidate.candidate_id}</h2><p>{selected.item.title} · {selected.candidate.candidate_id}</p></div><span className={s.microBadge}>合成资料</span></div>
          <div className={s.profileGrid}><div><span>预设匹配标签</span><strong>{selected.candidate.grade} 级 · {GRADES[selected.candidate.grade]}</strong></div><div><span>关键词粗筛</span><strong>{selected.candidate.recalled ? "进入召回池" : "未进入召回池"}</strong></div></div>
          {selected.candidate.grade >= 2 && !selected.candidate.recalled && <div className={s.callout}>预设合格人选未进入粗筛召回池。后续模型无法为未召回的人补做精排。</div>}
          <h3 className={s.detailHeading}>岗位要求</h3><div className={s.sourceBox}><pre className={s.pre}>{selected.item.jd_text}</pre></div>
          <h3 className={s.detailHeading}>简历原文</h3><pre className={s.pre}>{selected.candidate.resume_text}</pre>
          <h3 className={s.detailHeading}>提供给模型的输入画像</h3><div className={s.skills}>{selected.candidate.profile?.skills?.map((skill) => <span className={s.skill} key={skill}>{skill}</span>)}</div>
          <div className={`${s.profileGrid} ${s.sectionSpace}`}><div><span>画像估计经验</span><strong>{selected.candidate.profile?.estimated_years_of_experience == null ? "未提供" : `${selected.candidate.profile.estimated_years_of_experience} 年`}</strong></div><div><span>画像教育记录</span><strong>{selected.candidate.profile?.education?.length ? `${selected.candidate.profile.education.length} 条` : "未提供"}</strong></div></div>
          <div className={s.chartFoot} style={{ marginTop: 24 }}><span>画像是中间输入，不能覆盖原文。合成预设标签用于验证评测链路，不是招聘专家结论。</span></div>
        </div>}
      </div>}
    </section>
  </>;
}

/** 只导出当前筛选的复核记录，并移除展示专用字段，保持CLI可回放格式。 */
function downloadReviews(records: EvaluationReview[]) {
  const rows = records.map(({ number, issue_label, ...record }) => record);
  const blob = new Blob([rows.map((record) => JSON.stringify(record)).join("\n") + "\n"], { type: "application/x-ndjson;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = `hireflow-ai-reviews-${records.length}.jsonl`; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 500);
}

/** 页面入口：同源只读API可独立于PostgreSQL/模型服务运行，适合离线面试展示。 */
export default function EvaluationPage() {
  const [data, setData] = useState<EvaluationDashboard | null>(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [tab, setTab] = useState<Tab>("overview");
  const [query, setQuery] = useState("");
  const [verdict, setVerdict] = useState("all");
  const [candidate, setCandidate] = useState("all");
  const [issue, setIssue] = useState("");
  const [criticalOnly, setCriticalOnly] = useState(false);
  const [caseFilter, setCaseFilter] = useState("all");
  const [detail, setDetail] = useState<EvaluationReview | null>(null);
  const [methodOpen, setMethodOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    fetch("/api/evaluation/dashboard", { cache: "no-store", signal: controller.signal })
      .then(async (response) => { if (!response.ok) throw new Error("评测快照暂不可用"); return response.json(); })
      .then(setData).catch((failure) => { if (failure.name !== "AbortError") setError("评测资料暂时无法读取，请重试。"); });
    return () => controller.abort();
  }, [version]);
  const records = useMemo(() => (data?.reviews || []).filter((record) => (verdict === "all" || record.verdict === verdict)
    && (candidate === "all" || record.candidate_id === candidate) && (!issue || record.issue_type === issue)
    && (!criticalOnly || record.critical && record.verdict === "unsupported")
    && `${record.text} ${record.reason} ${record.candidate_id}`.toLowerCase().includes(query.trim().toLowerCase())), [data, verdict, candidate, issue, criticalOnly, query]);
  function resetReviewFilters() { setQuery(""); setVerdict("all"); setCandidate("all"); setIssue(""); setCriticalOnly(false); }
  function openReviews(value: string, issueType = "") { resetReviewFilters(); setVerdict(value); setIssue(issueType); setTab("reviews"); }
  function openCase(caseId: string) { setCaseFilter(caseId); setTab("dataset"); }
  if (!data) return <div className={s.shell}><Head><title>评测中心 · HireFlow</title></Head><h1 className="page-title">评测中心</h1><div className={s.loading}>{error || "正在读取评测快照…"}{error && <div style={{ marginTop: 16 }}><button className={s.button} onClick={() => setVersion((value) => value + 1)}>重新读取</button></div>}</div></div>;
  const candidates = Array.from(new Set(data.reviews.map((record) => record.candidate_id)));
  const detailCandidate = detail ? data.dataset.cases.flatMap((item) => item.candidates).find((item) => item.candidate_id === detail.candidate_id) : null;
  return <div className={s.shell}>
    <Head><title>评测中心 · HireFlow</title><meta name="description" content="HireFlow 评测实验、源文支持复核与可读数据集" /></Head>
    <header className={s.header}><div><h1>评测中心</h1><p className={s.subtitle}>从实验结果到原始证据，检查每一个判断的依据。</p></div><div className={s.headerActions}>
      <button className={s.button} onClick={() => setMethodOpen(true)}><Icon kind="info" />方法与来源</button><a className={`${s.button} ${s.primary}`} href="/api/evaluation/dashboard?download=1"><Icon kind="download" />导出完整快照</a>
    </div></header>
    <div className={s.scope}><span><i className={s.scopeDot} /><strong>合成样例</strong> · 非真实招聘准确率</span><span>AI 复核 {data.scope.reviewed_candidates} 份简历 / {data.review.total} 条片段</span><span>实验日期 {data.comparison.after.created_at.slice(0, 10)}</span></div>
    <div className={s.tabs} role="tablist" aria-label="评测内容">
      {([{ key: "overview", label: "评测总览", count: "" }, { key: "reviews", label: "证据复核", count: data.review.total }, { key: "dataset", label: "数据集", count: data.scope.dataset_pairs }] as const).map((item) => <button className={`${s.tab} ${tab === item.key ? s.tabActive : ""}`} key={item.key} role="tab" id={`tab-${item.key}`} aria-selected={tab === item.key} aria-controls={`panel-${item.key}`} onClick={() => setTab(item.key)}>{item.label}{item.count !== "" && <span className={s.tabCount}>{item.count}</span>}</button>)}
    </div>
    <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
      {tab === "overview" && <Overview data={data} openReviews={openReviews} openCase={openCase} />}
      {tab === "dataset" && <DatasetBrowser cases={data.dataset.cases} caseFilter={caseFilter} setCaseFilter={setCaseFilter} />}
      {tab === "reviews" && <>
        <div className={s.toolbar}>
          <div className={s.search}><Icon kind="search" /><input className={s.input} placeholder="搜索结论、复核理由或候选人" aria-label="搜索复核记录" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
          <select className={s.select} aria-label="筛选复核判定" value={verdict} onChange={(event) => setVerdict(event.target.value)}><option value="all">全部判定</option>{Object.entries(VERDICTS).map(([key, value]) => <option value={key} key={key}>{value}</option>)}</select>
          <select className={s.select} aria-label="筛选候选人" value={candidate} onChange={(event) => setCandidate(event.target.value)}><option value="all">全部候选人</option>{candidates.map((cid) => <option key={cid} value={cid}>{cid === "__ranking__" ? "排名说明" : cid}</option>)}</select>
          <select className={s.select} aria-label="筛选问题类型" value={issue} onChange={(event) => setIssue(event.target.value)}><option value="">全部问题类型</option>{data.review.issue_breakdown.map((item) => <option value={item.type} key={item.type}>{item.label}</option>)}</select>
          <label className={s.check}><input type="checkbox" checked={criticalOnly} onChange={(event) => setCriticalOnly(event.target.checked)} />仅关键问题</label>
        </div>
        <section className={s.panel}><div className={s.resultsMeta}><span>当前筛选 <strong>{records.length}</strong> / {data.review.total} 条 · AI 复核</span><button className={s.textButton} onClick={() => downloadReviews(records)}>导出当前 {records.length} 条</button></div>
          {records.length ? <div className={s.tableWrap}><table className={s.table}><thead><tr><th className={s.number}>编号</th><th>结论与来源</th><th>判定</th><th className={s.mutedCell}>问题类型</th><th aria-label="详情" /></tr></thead><tbody>{records.map((record) => <tr key={record.claim_id} data-testid="review-row">
            <td className={s.number}>{String(record.number).padStart(2, "0")}</td><td><button className={s.rowButton} onClick={() => setDetail(record)} aria-label={`查看第${record.number}条复核详情`}><span className={s.rowMeta}>{record.candidate_id === "__ranking__" ? "排名说明" : record.candidate_id} · {record.fields.includes("risks") ? "风险" : record.fields.includes("strengths") ? "优势" : record.fields.includes("summary") ? "总结" : "证据"}</span><span className={s.rowText}>{record.text}</span></button></td>
            <td><Verdict value={record.verdict} />{record.critical && record.verdict === "unsupported" && <span className={s.critical}>影响重要判断</span>}</td><td className={s.mutedCell}>{record.verdict === "supported" ? "与来源一致" : record.issue_label}</td><td><button className={s.chevron} aria-label={`打开第${record.number}条依据`} onClick={() => setDetail(record)}><Icon kind="arrow" /></button></td>
          </tr>)}</tbody></table></div> : <div className={s.empty}>没有符合当前筛选的复核记录<br /><button className={s.button} onClick={resetReviewFilters}>清空筛选</button></div>}
        </section>
      </>}
    </div>
    <footer className={s.footer}><span>{data.scope.dataset_cases} 个合成场景 · {data.scope.dataset_pairs} 个岗位—候选人对 · 预设标签未经专家验证</span><span>{data.verification ? `工程回归 ${data.verification.passed} 项通过 · ` : ""}快照 {data.snapshot_id}</span></footer>
    {detail && <Drawer title={`复核 ${String(detail.number).padStart(2, "0")} · ${detail.candidate_id === "__ranking__" ? "排名说明" : detail.candidate_id}`} onClose={() => setDetail(null)}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}><Verdict value={detail.verdict} /><span className={s.microBadge}>AI 复核</span>{detail.critical && <span className={s.quiet}>影响重要判断</span>}</div>
      <p className={s.claim}>{detail.text}</p><h3 className={s.detailHeading}>判定依据</h3><p className={s.detailText}>{detail.reason}</p>
      <h3 className={s.detailHeading}>对照材料</h3>{detail.source_excerpts.map((text, index) => <div className={s.sourceBox} key={index}><pre className={s.pre}>{text}</pre></div>)}
      {detailCandidate && <><h3 className={s.detailHeading}>输入画像 · 用于定位上游差异</h3><div className={s.profileGrid}><div><span>画像估计经验</span><strong>{detailCandidate.profile?.estimated_years_of_experience ?? "未提供"} 年</strong></div><div><span>画像所列技能</span><strong>{detailCandidate.profile?.skills?.join(" / ") || "未提供"}</strong></div></div></>}
      <div className={s.callout}>原文没有的信息仍是未知，不能仅凭缺失证据断定候选人不具备。AI 复核不等于独立人工或招聘专家结论。</div>
      <p className={s.quiet}>{detail.reviewer_model} · {detail.rubric_version}</p>
    </Drawer>}
    {methodOpen && <Drawer title="方法与来源" onClose={() => setMethodOpen(false)}>
      <p className={s.detailText}>{data.method.scope_note}</p><dl className={s.methodList}>
        <dt>源文支持率</dt><dd>{data.method.formula}。当前为 {data.review.supported} / {data.review.supported + data.review.unsupported}，即 {percent(data.review.faithfulness, 1)}。{data.method.compound_rule}</dd>
        <dt>AI 与人工分开记录</dt><dd>本次57条由Codex当前会话逐条判断，人工复核指标仍为空。预设匹配标签来自合成样例。</dd>
        <dt>引用与语义分开测量</dt><dd>{data.method.citation_note}</dd>
        <dt>错误来源</dt><dd>{data.method.upstream_note}</dd>
        <dt>实验范围</dt><dd>关键词基线覆盖4个场景、48对资料，各重复3次。真实云端匹配试跑只覆盖同一个六人案例的修复前后两次，不能作为大样本效果比较。</dd>
        <dt>当前边界</dt><dd>{data.method.limits.join(" ")}</dd>
        <dt>版本与可追溯来源</dt><dd>复核运行：<code>{data.lineage.reviewed_experiment}</code><br />数据指纹：<code>{data.dataset.sha256}</code><br />预测指纹：<code>{data.lineage.prediction_hash}</code><br />发布于 {data.published_at.replace("T", " ").slice(0, 19)}（悉尼）</dd>
      </dl>
    </Drawer>}
  </div>;
}
