// 把规则、样本范围和实验来源放在同一处，避免把不同实验的比例当成同一个准确率。
import { Icon } from "@/components/Workspace";
import type { EvaluationDashboard } from "@/types/evaluation";
import { percent } from "@/utils/evaluation";
import s from "@/styles/evaluation.module.css";

/** 从实际报告拼出验收门槛和分母。原始实验标识保留在展开项，便于核对来源。 */
export default function Method({ data }: { data: EvaluationDashboard }) {
  const { scope, review, comparison, dataset, baseline, lineage, verification } = data;
  const { after } = comparison;
  const scene = dataset.cases.find(item => item.case_id === scope.reviewed_case_id);
  const applicable = review.supported + review.unsupported;
  return <article className={s.detail}>
    <h2>这轮具体测了什么？</h2>
    <p>用“{scene?.title}”场景的 {scope.reviewed_candidates} 份合成简历，分别在修复总分前后调用模型。模型收到的是预先写好的候选人画像。AI 只复核了修复后的 {review.total} 条输出。</p>
    <h3>怎么判断通过？</h3>
    <p>先确认运行完成、分数符合规则，再分别检查推荐名单和依据。以下标准由本项目设定。</p>
    <dl className={s.rules}>
      <div><dt>推荐名单</dt><dd>
        {after.ranking.shortlist_count != null && <>实际推荐 {after.ranking.shortlist_count} 人，</>}名单里合格者占 {percent(after.ranking.shortlist_precision)}。
        {review.minimum_precision != null && <span>本场景合格人数不足 {scene?.k} 人，按实际名单验收，要求至少 {percent(review.minimum_precision)}。</span>}
      </dd></div>
      <div><dt>结论有依据</dt><dd>{review.supported} / {applicable} 条，支持率 {percent(review.faithfulness, 1)}{review.minimum_support != null && `，要求至少 ${percent(review.minimum_support)}`}。一句话只要有一处重要结论缺乏依据，整条就算依据不足。</dd></div>
      <div><dt>引用可定位</dt><dd>实测 {percent(review.citation_source_validity)}，只要给出引用，就要求全部能在本人简历中找到。核对时先合并多余空白。</dd></div>
      <div><dt>关键问题</dt><dd>本轮 {review.critical_unsupported} 条，要求 0 条。缺乏依据且可能影响技能、经验或风险判断的片段会被单独标出。</dd></div>
    </dl>
    <h3>谁来核验？</h3>
    <p>由 Codex 逐条对照岗位和简历，排名说明对照同次打分结果。重复表达可能指向同一问题。核验单位是输出片段，不能据此推算有多少人被误判。</p>
    <p>部分年限来自输入画像里的预设值。核验回到简历原文，所以即使模型照抄画像，也可能被判为依据不足。</p>
    <h3>关键词初筛怎么测？</h3>
    <p>另用 {scope.dataset_cases} 个合成场景、{scope.dataset_pairs} 对资料，运行 {baseline.attempted_runs} 次，执行失败 {baseline.failed_runs} 次。预设等级 2 和 3 算合格。初筛召回率看合格者中有多少人留下，前 {scene?.k} 名合格占比看这些位置里有多少人合格。</p>
    <p>没有合格者时应当不推荐，召回率不适用。预设合格者少于名额时，还要看实际推荐了谁。</p>
    <p className={s.notice}>这些合成样例未经招聘专家独立标注，无法证明真实招聘准确率、检索带来的提升或节省的工时。</p>
    <details className={s.disclosure}>
      <summary>实验版本与来源 <Icon name="down" size={16} /></summary>
      <dl className={s.rules}>
        <div><dt>匹配模型</dt><dd>{after.configuration.model || "未记录"} · {after.created_at.slice(0, 10)}</dd></div>
        <div><dt>修复前后</dt><dd>{comparison.before.experiment_id}<br />{after.experiment_id}</dd></div>
        <div><dt>复核运行</dt><dd>{lineage.reviewed_experiment}</dd></div>
        <div><dt>关键词实验</dt><dd>{baseline.experiment_id}</dd></div>
        <div><dt>数据指纹</dt><dd>{dataset.sha256}</dd></div>
        <div><dt>预测指纹</dt><dd>{lineage.prediction_hash}</dd></div>
        <div><dt>发布快照</dt><dd>{data.snapshot_id} · {data.published_at.slice(0, 10)}</dd></div>
        {verification && <div><dt>工程测试</dt><dd>{verification.checked_at.slice(0, 10)} 记录了 {verification.passed} 项通过，{verification.warnings} 条警告。测试通过不代表模型通过了上述质量检查。</dd></div>}
      </dl>
    </details>
  </article>;
}
