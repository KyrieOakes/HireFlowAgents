// 分项上限与 app/schemas/match_schema.py 的 DimensionScores 保持一致。
// 只负责显示原始分数及比例，总分和推荐结论均由接口提供。
import { useState } from "react";
import { Icon, Ring } from "@/components/Workspace";
import type { DimensionScores, MatchDetail } from "@/types";
import StatusBadge from "@/components/StatusBadge";
import { dimensionLabel, sourceLabel } from "@/utils/displayZh";

type Positive = Exclude<keyof DimensionScores, "risk_penalty">;
const dimensions: Record<Positive, number> = {
  technical_skills: 30,
  project_relevance: 20,
  experience: 15,
  education: 10,
  domain_relevance: 10,
  communication: 5,
};

/** 分数条用同一色系表达占比，避免把五分制的满分误标为低分。 */
export default function ScoreBar({ label, score, maxScore }: { label: string; score: number; maxScore: number }) {
  const pct = Math.min(100, Math.max(0, score / maxScore * 100));
  return (
    <div className="grid grid-cols-[5rem_1fr_5rem] items-center gap-2 text-sm text-slate-600">
      <span>{label}</span>
      <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full bg-[#1678ed]" style={{ width: `${pct}%` }} />
      </div>
      <span className="text-right tabular-nums"><b className="font-semibold text-slate-900">{score}</b> / {maxScore}</span>
    </div>
  );
}

const views = { evidence: "简历依据", score: "分项得分", summary: "匹配总结" } as const;
export type DetailView = keyof typeof views;

/** 长引用先展示开头，展开后仍能逐字核对原文。 */
function Excerpt({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 130 || text.split("\n").length > 4;
  return <>
    <blockquote>{long && !open ? text.slice(0, 120).split("\n").slice(0, 4).join("\n") + "…" : text}</blockquote>
    {long && <button className="text-action" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起原文" : "展开原文"}</button>}
  </>;
}

/** 同一份明细可独立用于面试弹窗，也可以由名单页控制当前栏目，便于逐人对照。 */
export function MatchDetailContent({ detail, name, view, onView }: {
  detail: MatchDetail; name?: string; view?: DetailView; onView?: (next: DetailView) => void;
}) {
  const [localView, setLocalView] = useState<DetailView>("evidence");
  const active = view ?? localView;
  const scores = detail.dimension_scores;
  const evidence = detail.evidence || [];
  return (
    <div className="evidence-reader">
      <header>
        <div className="score-dial" aria-label={`匹配分 ${detail.total_score}，满分 100`}>
          <Ring value={detail.total_score} size={76} /><strong>{detail.total_score}</strong>
        </div>
        <div className="min-w-0">
          <h2>{name || "匹配评分"}</h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <StatusBadge level={detail.recommendation} />
            <span className="text-[13px] text-slate-500">匹配分 · 满分 100</span>
          </div>
        </div>
      </header>
      <div className="segments" role="group" aria-label="查看候选人明细">
        {(Object.keys(views) as DetailView[]).map(key =>
          <button key={key} aria-pressed={active === key} onClick={() => (onView ?? setLocalView)(key)}>
            {views[key]}{key === "evidence" && <span>{evidence.length}</span>}
          </button>)}
      </div>
      <div key={active} className="reader-body soft-enter">
        {!!detail.risks?.length && <section className="review-note">
          <h3><Icon name="note" />待核实</h3>
          <p>{detail.risks[0]}</p>
          {detail.risks.length > 1 && <details>
            <summary className="mt-1 cursor-pointer font-medium">其余 {detail.risks.length - 1} 项</summary>
            {detail.risks.slice(1).map((risk, index) => <p key={index}>{risk}</p>)}
          </details>}
        </section>}
        {active === "evidence" && <section aria-label="简历依据">
          {!evidence.length && <p className="text-slate-600">暂无可核对的原文，请查阅简历。</p>}
          {evidence.map((item, index) =>
            <article className="evidence-quote" key={index}>
              <h3>{item.claim || `简历片段 ${index + 1}`}</h3>
              <Excerpt text={item.text || ""} />
              <p><Icon name="resume" size={14} />{sourceLabel(item.source || item.metadata?.source)}</p>
            </article>)}
        </section>}
        {active === "score" && (scores ? <section className="space-y-4">
          {(Object.keys(dimensions) as Positive[]).map(key => Number.isFinite(scores[key]) &&
            <ScoreBar key={key} label={dimensionLabel(key)} score={scores[key]} maxScore={dimensions[key]} />)}
          <p className="border-t border-slate-100 pt-4 text-sm text-slate-600">风险扣分 {scores.risk_penalty ?? "—"} 分</p>
        </section> : <p>暂无分项得分。</p>)}
        {active === "summary" && <section className="space-y-3">
          {!!detail.strengths?.length && <><h3>匹配优势</h3>
            <ul className="list-disc space-y-2 pl-5 marker:text-blue-500">{detail.strengths.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </>}
          <p className="text-slate-600">{detail.summary || "暂无匹配总结。"}</p>
        </section>}
      </div>
    </div>
  );
}
