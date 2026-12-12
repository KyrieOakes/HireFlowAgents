// 评测中心只读取公开合成快照，独立于招聘数据库和模型服务，可在面试现场离线展示。
import Head from "next/head";
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import Modal from "@/components/Modal";
import { Icon } from "@/components/Workspace";
import Overview, { ScoreDetail } from "@/components/evaluation/Overview";
import Dataset from "@/components/evaluation/Dataset";
import Method from "@/components/evaluation/Method";
import Reviews, { Citations, ReviewDetail } from "@/components/evaluation/Reviews";
import type { EvaluationDashboard, EvaluationReview } from "@/types/evaluation";
import { filterReviews, initialFilters } from "@/utils/evaluation";
import type { ReviewFilters } from "@/utils/evaluation";
import s from "@/styles/evaluation.module.css";

const TABS = ["overview", "reviews", "dataset"] as const;
type Tab = typeof TABS[number];

/** 仅负责读取快照及错误重试。失败时绝不填入演示分数。 */
export default function EvaluationPage() {
  const [data, setData] = useState<EvaluationDashboard | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    fetch("/api/evaluation/dashboard?screening=1", { cache: "no-store", signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error("评测快照暂不可用");
        return response.json();
      })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [attempt]);

  return <div className={s.shell}>
    <Head><title>评测中心 · HireFlow</title><meta name="description" content="核对简历原文、评分计算和关键词初筛结果" /></Head>
    {data ? <Dashboard data={data} /> : <>
      <h1>评测中心</h1>
      <div className={s.empty} role="status">
        {error ? <>评测资料暂时无法读取。<button className="btn" onClick={() => setAttempt(value => value + 1)}>重新读取</button></> : "正在读取评测快照…"}
      </div>
    </>}
  </div>;
}

/** 在总览、逐条记录、样本之间跳转，所有弹层复用站内已有的焦点与关闭逻辑。 */
function Dashboard({ data }: { data: EvaluationDashboard }) {
  const [tab, setTab] = useState<Tab>("overview");
  const [filters, setFilters] = useState(initialFilters);
  const [scene, setScene] = useState({ id: "all", missed: false });
  const [dialog, setDialog] = useState<"method" | "citations" | "score" | null>(null);
  const [detail, setDetail] = useState<EvaluationReview | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const records = useMemo(() => filterReviews(data.reviews, filters), [data, filters]);
  const labels = { overview: "评测总览", reviews: "证据核验", dataset: "数据集" };
  const counts = { overview: null, reviews: data.review.total, dataset: data.scope.dataset_pairs };

  // 从较长的引用列表切到原文时，先展示开头，并把键盘焦点带回详情。
  useEffect(() => {
    if (content.current && (detail || dialog)) {
      content.current.closest('[role="dialog"]')?.scrollTo({ top: 0 });
      content.current.focus({ preventScroll: true });
    }
  }, [detail, dialog]);

  /** 从卡片打开新面板时定位标题，避免沿用上一个面板的滚动位置。 */
  function goTo(next: Tab) {
    setTab(next);
    document.getElementById(`tab-${next}`)?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }

  /** 图表下钻每次从干净的筛选条件开始，不把之前的搜索混进去。 */
  function openReviews(next: Partial<ReviewFilters>) {
    setFilters({ ...initialFilters, ...next });
    goTo("reviews");
  }

  /** 点击初筛结果，默认只展示漏掉的人，其他场景显示整组。 */
  function openCase(caseId: string, missed: boolean) {
    setScene({ id: caseId, missed });
    goTo("dataset");
  }

  /** 支持键盘左右切换，Home 和 End 分别跳到首尾。 */
  function changeTab(event: KeyboardEvent<HTMLButtonElement>) {
    const index = TABS.indexOf(tab);
    const target: Record<string, Tab> = {
      ArrowLeft: TABS[(index + TABS.length - 1) % TABS.length],
      ArrowRight: TABS[(index + 1) % TABS.length],
      Home: TABS[0], End: TABS[TABS.length - 1],
    };
    if (target[event.key]) {
      event.preventDefault();
      goTo(target[event.key]);
    }
  }

  const title = detail ? `第 ${detail.number} 条 · 原文核验` : dialog === "method" ? "方法与来源" : dialog === "score" ? "总分计算过程" : "逐条核对引用";
  const index = detail ? records.indexOf(detail) : -1;
  return <>
    <header className={s.header}>
      <div>
        <h1>评测中心</h1>
        <p className={s.note}>实验日期 {data.comparison.after.created_at.slice(0, 10)} · 合成实验 · AI 仅复核了 {data.scope.reviewed_candidates} 份简历的输出，未经专家验证</p>
      </div>
      <div className={s.actions}>
        <button className="btn" onClick={() => setDialog("method")}><Icon name="note" />方法与来源</button>
        <a className="btn" href="/api/evaluation/dashboard?download=1"><span className={s.download}><Icon name="upload" size={16} /></span>导出完整快照</a>
      </div>
    </header>
    <div className={s.tabs} role="tablist" aria-label="评测内容">
      {TABS.map(key => <button key={key} role="tab" id={`tab-${key}`} tabIndex={tab === key ? 0 : -1}
        aria-selected={tab === key} aria-controls={`panel-${key}`} onClick={() => goTo(key)} onKeyDown={changeTab}>
        {labels[key]}{counts[key] != null && <span>{counts[key]}</span>}
      </button>)}
    </div>
    <div role="tabpanel" id="panel-overview" aria-labelledby="tab-overview" hidden={tab !== "overview"}>
      <Overview data={data} openReview={setDetail} openReviews={openReviews} openCase={openCase}
        openCitations={() => setDialog("citations")} openMethod={() => setDialog("method")} openScore={() => setDialog("score")} />
    </div>
    <div role="tabpanel" id="panel-reviews" aria-labelledby="tab-reviews" hidden={tab !== "reviews"}>
      {tab === "reviews" && <Reviews data={data} filters={filters} onFilter={setFilters} records={records} openReview={setDetail} />}
    </div>
    <div role="tabpanel" id="panel-dataset" aria-labelledby="tab-dataset" hidden={tab !== "dataset"}>
      {tab === "dataset" && <Dataset cases={data.dataset.cases} initialCase={scene.id} initialMissed={scene.missed} />}
    </div>
    <Modal open={!!detail || !!dialog} title={title} onClose={() => { setDialog(null); setDetail(null); }} maxWidthClass="max-w-2xl">
      <div ref={content} tabIndex={-1} className={s.modalBody}>
        {detail ? <>
          {dialog === "citations" && <button className="text-action" onClick={() => setDetail(null)}><Icon name="back" />返回引用列表</button>}
          <ReviewDetail data={data} record={detail} />
          {tab === "reviews" && records.length > 1 && <div className={s.navigate}>
            <button className="btn" disabled={index <= 0} onClick={() => setDetail(records[index - 1])}>上一条</button>
            <span className={s.note}>当前筛选 {index + 1} / {records.length}</span>
            <button className="btn" disabled={index >= records.length - 1} onClick={() => setDetail(records[index + 1])}>下一条</button>
          </div>}
        </> : dialog === "method" ? <Method data={data} />
          : dialog === "score" ? <ScoreDetail data={data} />
          : <Citations data={data} openReview={setDetail} />}
      </div>
    </Modal>
  </>;
}
