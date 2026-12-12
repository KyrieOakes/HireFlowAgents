// 总览先回答本轮能否通过，再把结论、评分和关键词初筛对应到各自的实验范围。
import { useState } from "react";
import { dimensionLabel } from "@/utils/displayZh";
import { Icon } from "@/components/Workspace";
import type { EvaluationDashboard, EvaluationReview } from "@/types/evaluation";
import { caseStats, exampleFor, issueName, percent } from "@/utils/evaluation";
import type { ReviewFilters } from "@/utils/evaluation";
import s from "@/styles/evaluation.module.css";

interface Props {
  data: EvaluationDashboard;
  openReviews: (filters: Partial<ReviewFilters>) => void;
  openReview: (record: EvaluationReview) => void;
  openCase: (caseId: string, missed: boolean) => void;
  openCitations: () => void;
  openMethod: () => void;
  openScore: () => void;
}

/** 切换常见问题时用同一条核验记录的原文和理由。引用能定位也不表示推论成立。 */
function Example({ data, openReviews, openReview }: Pick<Props, "data" | "openReviews" | "openReview">) {
  const [index, setIndex] = useState(0);
  const issues = data.review.issue_breakdown;
  const issue = issues[index];
  const record = issue && exampleFor(data, issue.type);
  if (!record) return <section className={s.example}><h2>暂无可展示的问题</h2></section>;
  const original = data.review.citations?.find(item => item.claim_id === record.claim_id
    && item.candidate_id === record.candidate_id && item.valid);
  // 没有可核对的字面引用时，直接展示来源里的经历，不从画像推断原文。
  const source = record.source_excerpts[0] || "";
  // 这里给出改写建议，核验详情和导出文件仍保留判定人写下的理由。
  const advice: Record<string, string> = {
    missing_as_negative: "没列出的技能先标为“待确认”，留到面试时再问。",
    profile_source_mismatch: "画像里的年限是估算值，简历没有日期时应标为“年限待确认”。",
    unsupported_seniority: "先查岗位有没有年限要求，再看简历里有没有任职日期。",
    capability_overreach: "只写简历里做过的事，别用一次任务推断全部能力。",
  };
  const excerpt = original?.text || source.split("\n").find(line => line.startsWith("经历")) || source;
  return <section className={s.example} aria-label="典型问题">
    <div className={s.split}>
      <span className={s.eyebrow}>典型问题 · {record.candidate_id}</span>
      {issues.length > 1 && <div className={s.pager}>
        <button aria-label="上一类问题" onClick={() => setIndex((index + issues.length - 1) % issues.length)}><Icon name="back" size={15} /></button>
        <span>{index + 1} / {issues.length}</span>
        <button aria-label="下一类问题" onClick={() => setIndex((index + 1) % issues.length)}><Icon name="next" size={15} /></button>
      </div>}
    </div>
    <div aria-live="polite">
      <h2>{issueName(issue.type, issue.label)}</h2>
      <dl className={s.contrast}>
        <div><dt>简历原文</dt><dd>{excerpt}</dd></div>
        <div><dt>模型结论</dt><dd>{record.text}</dd></div>
      </dl>
      <p className={s.reason}>{advice[issue.type] ? <>建议 · {advice[issue.type]}</> : record.reason}</p>
    </div>
    <div className={s.exampleActions}>
      <button className="btn-solid" onClick={() => openReview(record)}>核对第 {record.number} 条原文 <Icon name="arrow" /></button>
      <button className="text-action" onClick={() => openReviews({ verdict: "unsupported", issue: issue.type })}>同类问题 {issue.count} 条 <Icon name="next" size={14} /></button>
    </div>
  </section>;
}

/** 同一轮验收的三条证据规则使用不同分母，目标和实测值并排展示。 */
function VerdictSummary({ data, openReviews, openCitations, openMethod }: Pick<Props, "data" | "openReviews" | "openCitations" | "openMethod">) {
  const { review, scope, comparison } = data;
  const { quality_pass: passed, supported, unsupported, citations } = review;
  const applicable = supported + unsupported;
  const fixed = comparison.before.score_issues > 0 && comparison.after.score_issues === 0;
  const title = fixed && unsupported > 0 ? "总分计算已修正，部分结论缺依据" : "模型的结论有多少能被证实？";
  return <section className={s.summary} aria-label="本轮验收结果">
    <div className={s.caption}>
      <span className={passed === false ? s.warn : passed ? s.good : s.pill}>
        <Icon name={passed ? "check" : "note"} size={15} />
        {passed === false ? "验收未通过" : passed ? "验收通过" : "暂无法判定"}
      </span>
      <span>{scope.reviewed_candidates} 份合成简历 · {review.total} 条输出</span>
    </div>
    <h2>{title}</h2>
    <div className={s.mainStat}>
      <strong>{percent(review.faithfulness, 1)}</strong>
      <div><b>{applicable ? `${supported} / ${applicable} 条结论有依据` : "暂无可核验结论"}</b>{review.minimum_support != null && <span>目标 ≥ {percent(review.minimum_support)}</span>}</div>
    </div>
    {applicable > 0 && <div className={s.bar} aria-hidden="true">
      <span style={{ width: `${100 * supported / applicable}%` }} />
    </div>}
    <div className={s.legend}>
      <button onClick={() => openReviews({ verdict: "supported" })}>有依据 <b>{supported} 条</b><Icon name="next" size={13} /></button>
      <button onClick={() => openReviews({ verdict: "unsupported" })}>依据不足 <b>{unsupported} 条</b><Icon name="next" size={13} /></button>
    </div>
    <div className={s.checks}>
      <button onClick={citations?.length ? openCitations : openMethod}>
        <span>能在简历里找到的引用</span>
        <b>{citations?.length ? `${citations.filter(item => item.valid).length} / ${citations.length} 条` : percent(review.citation_source_validity)}</b>
        <Icon name="next" size={15} />
      </button>
      <button onClick={() => openReviews({ verdict: "unsupported", criticalOnly: true })}>
        <span>依据不足且可能影响判断</span><b>{review.critical_unsupported} 条</b><Icon name="next" size={15} />
      </button>
    </div>
  </section>;
}

/** 对照实验只说明评分计算是否符合规则，展开后用修复后的一次实际输出演算。 */
function ScoreComparison({ data, openScore }: Pick<Props, "data" | "openScore">) {
  const { before, after, score_example: sample } = data.comparison;
  return <section className={s.panel}>
    <div className={s.split}>
      <h2>总分算对了吗？</h2>
      <button className="text-action" onClick={openScore}>查看算式 <Icon name="next" size={14} /></button>
    </div>
    <p className={s.note}>同一组 {after.candidate_count} 份简历，比较总分算错的数量。</p>
    <div className={s.scoreCompare}>
      {[before, after].map((stage, index) => <div key={stage.experiment_id}>
        {index === 1 && <span className={s.change}><Icon name="arrow" size={22} /></span>}
        <span>{index ? "修复后 · 代码计算" : "修复前 · 模型填写"}</span>
        <strong>{stage.score_issues}<small> / {stage.candidate_count} 份</small></strong>
      </div>)}
    </div>
    <p className={s.note}>模型给出分项，代码换算总分。打分理由仍需核对。</p>
    {sample && <p className={s.formula}>{sample.candidate_id}　{sample.positive} ÷ {sample.maximum} × 100 {sample.penalty > 0 ? "+" : "−"} {Math.abs(sample.penalty)} ≈ {sample.total} 分</p>}
  </section>;
}

/** 按原始分项演算一个真实输出，避免让读者误以为模型的评分已被人工确认。 */
export function ScoreDetail({ data }: { data: EvaluationDashboard }) {
  const { before, after, score_example: sample } = data.comparison;
  return <div className={s.detail}>
    <h2>{sample ? sample.candidate_id + " · " : ""}修复后的总分计算</h2>
    <p>先把六项正向分换算成百分制，再扣风险分。最终分数限制在 0 到 100 分，保留一位小数。</p>
    {sample && <>
      <dl className={s.scoreList}>
        {sample.dimensions.map(row => <div key={row.key}><dt>{dimensionLabel(row.key)}</dt><dd>{row.points} / {row.maximum}</dd></div>)}
        <div><dt>正向分合计</dt><dd>{sample.positive} / {sample.maximum}</dd></div>
        <div><dt>风险扣分</dt><dd>{Math.abs(sample.penalty)} 分</dd></div>
      </dl>
      <p className={s.formula}>{sample.positive} ÷ {sample.maximum} × 100 {sample.penalty > 0 ? "+" : "−"} {Math.abs(sample.penalty)} ≈ {sample.total} 分</p>
    </>}
    <h3>这次修了什么？</h3>
    <p>修复前由模型直接填写总分。修复后只采用分项分数，由代码算出总分，评测程序再独立算一遍。</p>
    <p className={s.note}>修复前后各运行一次。{before.output_sources.llm === before.candidate_count && after.output_sources.llm === after.candidate_count
      ? "两轮评分都来自模型，没有使用备用规则打分。"
      : <>修复前使用备用规则 {before.output_sources.rule_fallback} 次，修复后 {after.output_sources.rule_fallback} 次。</>}
      这只能说明总分计算是否一致。</p>
  </div>;
}

/** 场景看的是关键词基线，人数优先于百分比。点击漏筛的场景就能核对漏掉的简历。 */
function Baseline({ data, openCase }: Pick<Props, "data" | "openCase">) {
  return <section className={s.panel}>
    <h2>只看关键词，会漏掉谁？</h2>
    <p className={s.note}>{data.scope.dataset_cases} 个场景，{data.scope.dataset_pairs} 对资料，合格人选由样例预设。</p>
    <div className={s.scenarios}>
      <div><span>测试场景</span><span>初筛留住的合格者</span><span>前 {data.dataset.cases[0].k} 名合格占比</span><span /></div>
      {data.dataset.cases.map(item => {
        const stats = caseStats(item);
        const missed = stats.missed.length > 0;
        return <button className={missed ? s.missed : ""} key={item.case_id}
          onClick={() => openCase(item.case_id, missed)}
          aria-label={`${item.title}，${missed ? `查看漏掉的 ${stats.missed.length} 人` : "查看样本"}`}>
          <span>{item.title}</span>
          <span>{stats.qualified ? `${stats.kept} / ${stats.qualified} 人` : "不适用"}</span>
          <span>{percent(item.baseline.precision_at_k)}</span><Icon name="next" size={15} />
        </button>;
      })}
    </div>
  </section>;
}

/** 总览的四个区域按读者验证结论的顺序排列。 */
export default function Overview(props: Props) {
  return <>
    <div className={s.hero}><VerdictSummary {...props} /><Example {...props} /></div>
    <div className={s.secondary}>
      <ScoreComparison data={props.data} openScore={props.openScore} />
      <Baseline data={props.data} openCase={props.openCase} />
    </div>
  </>;
}
