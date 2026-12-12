// 逐条核验和引用对照。原文、模型结论与 AI 的核验意见始终分开标注。
import type { EvaluationDashboard, EvaluationReview, ReviewVerdict } from "@/types/evaluation";
import { Icon } from "@/components/Workspace";
import { initialFilters, issueName, percent, VERDICTS } from "@/utils/evaluation";
import type { ReviewFilters } from "@/utils/evaluation";
import s from "@/styles/evaluation.module.css";

interface Props {
  data: EvaluationDashboard;
  records: EvaluationReview[];
  filters: ReviewFilters;
  onFilter: (next: ReviewFilters) => void;
  openReview: (record: EvaluationReview) => void;
}

/** 表格和详情共用来源标签。整份排名说明没有对应的个人简历。 */
function origin(record: EvaluationReview) {
  if (record.candidate_id === "__ranking__") return "排名说明";
  const labels: Record<string, string> = { strengths: "优势", risks: "风险", summary: "总结", evidence: "证据" };
  return `${record.candidate_id} · ${record.fields.map(field => labels[field] || "说明").join(" / ")}`;
}

/** 导出筛选后的原始记录，剔除页面专用编号和中文展示字段，保持可回放格式。 */
function downloadReviews(records: EvaluationReview[]) {
  const rows = records.map(({ number, issue_label, ...record }) => JSON.stringify(record));
  const blob = new Blob([rows.join("\n") + "\n"], { type: "application/x-ndjson;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `hireflow-ai-reviews-${records.length}.jsonl`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 500);
}

/** 保持判定和问题类型一致。切到有依据时去掉互相冲突的“仅关键问题”。 */
export default function Reviews({ data, records, filters, onFilter, openReview }: Props) {
  const candidates = Array.from(new Set(data.reviews.map(record => record.candidate_id)));
  const { issue, candidate, criticalOnly, query, verdict } = filters;
  return <>
    <div className={s.chips} role="group" aria-label="按问题类型筛选">
      <button aria-pressed={!issue} onClick={() => onFilter({ ...filters, issue: "" })}>全部类型</button>
      {data.review.issue_breakdown.map(item => <button key={item.type} aria-pressed={issue === item.type}
        onClick={() => onFilter({ ...filters, issue: item.type, verdict: "unsupported" })}>
        {issueName(item.type, item.label)} <span>{item.count}</span>
      </button>)}
    </div>
    <div className={s.tools}>
      <label className={s.search}><Icon name="search" size={16} />
        <input aria-label="搜索核验记录" placeholder="搜编号、结论、原文或理由" value={query}
          onChange={event => onFilter({ ...filters, query: event.target.value })} />
      </label>
      <select aria-label="筛选核验判定" value={verdict} onChange={event => {
        const next = event.target.value as ReviewFilters["verdict"];
        onFilter({ ...filters, verdict: next, ...(next === "unsupported" ? {} : { issue: "", criticalOnly: false }) });
      }}>
        <option value="all">全部判定</option>
        {Object.entries(VERDICTS).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
      </select>
      <select aria-label="筛选候选人" value={candidate} onChange={event => onFilter({ ...filters, candidate: event.target.value })}>
        <option value="all">全部候选人</option>
        {candidates.map(cid => <option key={cid} value={cid}>{cid === "__ranking__" ? "排名说明" : cid}</option>)}
      </select>
      <label className={s.check}><input type="checkbox" checked={criticalOnly}
        onChange={event => onFilter({ ...filters, criticalOnly: event.target.checked, verdict: event.target.checked ? "unsupported" : verdict })} />仅关键问题</label>
      <button className="text-action" onClick={() => onFilter(initialFilters)}>清空筛选</button>
    </div>
    <section className={s.results}>
      <div className={s.resultsHead}>
        <span role="status">显示 <b>{records.length} / {data.review.total}</b> 条 · 按输出片段计数</span>
        <button className="text-action" disabled={!records.length} onClick={() => downloadReviews(records)}>导出当前 {records.length} 条</button>
      </div>
      {records.length ? <div className={s.reviewList}>
        {records.map(record => <button className={s.reviewRow} key={record.claim_id} data-testid="review-row"
          onClick={() => openReview(record)} aria-label={`查看第${record.number}条核验详情，${origin(record)}，${record.text}`}>
          <span className={s.index}>{String(record.number).padStart(2, "0")}</span>
          <span><small>{origin(record)}</small><span>{record.text}</span></span>
          <span className={s.outcome}>
            <Verdict value={record.verdict} />
            {record.verdict === "unsupported" && <small>{issueName(record.issue_type, record.issue_label)}{record.critical && " · 关键"}</small>}
          </span>
          <Icon name="next" size={16} />
        </button>)}
      </div> : <div className={s.empty}>没有符合条件的记录 <button className="text-action" onClick={() => onFilter(initialFilters)}>显示全部记录</button></div>}
    </section>
  </>;
}

/** 判定使用颜色和文字双重提示。 */
function Verdict({ value }: { value: ReviewVerdict }) {
  return <span className={value === "supported" ? s.good : value === "unsupported" ? s.warn : s.pill}>{VERDICTS[value]}</span>;
}

/** 核验原文、上游画像、模型原话和判定理由。保留原始文字供逐字复查。 */
export function ReviewDetail({ record, data }: { record: EvaluationReview; data: EvaluationDashboard }) {
  const source = data.dataset.cases.find(item => item.case_id === record.case_id);
  const candidate = source?.candidates.find(item => item.candidate_id === record.candidate_id);
  const quotes = data.review.citations?.filter(item => item.candidate_id === record.candidate_id && item.claim_id === record.claim_id);
  const years = candidate?.profile?.estimated_years_of_experience;
  return <article className={s.detail}>
    <div className={s.caption}><Verdict value={record.verdict} />{origin(record)}
      {record.critical && record.verdict === "unsupported" && <span>可能影响判断</span>}
    </div>
    <h3>模型原话</h3>
    <p className={s.claim}>{record.text}</p>
    <h3>{candidate ? "简历原文" : "本次排名记录"}</h3>
    {record.source_excerpts.map((text, index) => <pre key={index} className={s.source}>{text}</pre>)}
    {quotes?.map((quote, index) => <div className={s.quote} key={index}>
      <span className={quote.valid ? s.good : s.warn}>{quote.valid ? "能定位原文" : "引用未通过"}</span>
      模型引用“{quote.text || "空内容"}”
    </div>)}
    <h3>AI 为什么这样判</h3>
    <p>{record.reason}</p>
    {candidate && <details className={s.disclosure}>
      <summary>查看岗位要求和模型收到的资料 <Icon name="down" size={16} /></summary>
      <pre className={s.source}>{source?.jd_text}</pre>
      <p>画像技能 · {candidate.profile?.skills?.join("、") || "未提供"}</p>
      <p>画像估算经验 · {years == null ? "未提供" : `${years} 年`}（原文未写明时不能当成事实）</p>
    </details>}
    <p className={s.note}>由 AI 复核，未经独立人工确认 · {record.rubric_version}</p>
  </article>;
}

/** 按引用逐条列出字面核对结果，点击可对照同一条生成结论的语义核验。 */
export function Citations({ data, openReview }: Pick<Props, "data" | "openReview">) {
  const { citations = [], citation_source_validity: validity } = data.review;
  return <div className={s.detail}>
    <h2>{citations.length} 条引用中，{citations.filter(item => item.valid).length} 条能在本人简历里找到（{percent(validity)}）</h2>
    <p>这里只检查文字和归属，要求每条引用都能定位。点击一条引用，可以再看模型根据它说了什么。</p>
    <div className={s.quoteList}>
      {citations.map((item, index) => {
        const record = data.reviews.find(row => row.claim_id === item.claim_id && row.candidate_id === item.candidate_id);
        return <button key={index} disabled={!record} onClick={() => { if (record) openReview(record); }}>
          <span className={item.valid ? s.good : s.warn}>{item.valid ? "能定位" : "未通过"}</span>
          <span><small>{item.candidate_id}{record && ` · 第 ${record.number} 条`}</small>{item.text || "空引用"}</span>
          {record && <Icon name="next" size={16} />}
        </button>;
      })}
    </div>
  </div>;
}
