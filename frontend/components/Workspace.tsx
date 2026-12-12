// 工作台共用的小图标、姓名头像、列表筛选与次要操作。图标只做装饰，按钮单独提供名称。
import { useRouter } from "next/router";
import { useEffect, useRef, useState } from "react";

const paths = {
  dashboard: "M4 3h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm10 0h6a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-6zm-11 11h7v7H4a1 1 0 0 1-1-1zm11 0h7v6a1 1 0 0 1-1 1h-6z",
  chart: "M4 20V12h3v8zM10.5 20V4h3v16zM17 20V8h3v12z",
  panel: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM9 4v16",
  match: "M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5M12 12l8-8M16 8V4l4-2v3l2 3z",
  back: "M15 6l-6 6 6 6",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  spark: "M10 4c0 5-3 8-8 8 5 0 8 3 8 8 0-5 3-8 8-8-5 0-8-3-8-8ZM19 2v6m-3-3h6",
  code: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  design: "M4 16 17 3l4 4-13 13-5 1zm10-10 4 4M4 16l4 4",
  cube: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
  server: "M3 4h18v6H3zM3 14h18v6H3zM6.5 7h1m-1 10h1",
  check: "M5 12l4 4L19 6",
  note: "M12 8v5m0 3h.01M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0",
  resume: "M6 3h9l4 4v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm8 0v5h5M8 12h7m-7 4h5",

  next: "M9 6l6 6-6 6",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  plus: "M5 12h14M12 5v14",
  search: "M20 20l-4-4 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0",
  job: "M3 8h18v12H3z M8 8V4h8v4M3 12q9 4 18 0M12 13v3",
  people: "M16 21v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2M13 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 4a3 3 0 0 1 0 6M18 15q4 1 3 6",
  list: "M5 4h14v17H5z M9 9h6M9 13h5M9 17h3",
  more: "M5 12h.1M12 12h.1M19 12h.1",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  upload: "M4 15v5h16v-5M12 15V3M7 8l5-5 5 5",
  refresh: "M20 11A8 8 0 1 0 18 17M20 4v7h-7",
};

/** 用描边图标保持导航、列表和操作区的视觉尺寸一致。 */
export function Icon({ name, size = 17 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={name === "more" ? 3.5 : 1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}

/** 姓名首字只辅助定位，颜色与评分无关。 */
export function Avatar({ name }: { name: string }) {
  const colors = ["bg-blue-100 text-blue-800", "bg-teal-100 text-teal-800", "bg-orange-100 text-orange-800", "bg-violet-100 text-violet-800"];
  return <span aria-hidden="true" className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-semibold ${colors[name.charCodeAt(0) % colors.length]}`}>
    {Array.from(name)[0]}
  </span>;
}

/** 图标只辅助扫读岗位名称，不产生岗位分类或筛选条件。 */
export function JobIcon({ title }: { title: string }) {
  const kind = /大模型|算法|人工智能|\bAI\b/i.test(title) ? "spark"
    : /设计|交互/.test(title) ? "design" : /数据|分析/.test(title) ? "chart"
    : /产品|运营/.test(title) ? "cube" : /后端|架构|运维/.test(title) ? "server"
    : /前端|开发|工程/.test(title) ? "code" : "job";
  return <span className={`job-icon job-${kind}`}><Icon name={kind} size={19} /></span>;
}

/** 数值由调用方提供。只有绘制的弧长限制在圆周内，标签保留原始值。 */
export function Ring({ value, size = 54 }: { value: number; size?: number }) {
  const length = Math.max(0, Math.min(100, value));
  return <svg className="progress-ring" aria-hidden="true" width={size} height={size} viewBox="0 0 60 60" fill="none" stroke="currentColor" strokeWidth="5">
    <circle cx="30" cy="30" r="26" opacity=".13" />
    <circle cx="30" cy="30" r="26" pathLength="100" strokeDasharray={`${length} 100`} strokeLinecap="round" transform="rotate(-90 30 30)" />
  </svg>;
}

/** 长篇原文收起时保留完整段落开头，展开后可直接复制原始文字。 */
export function SourceText({ title, text }: { title: string; text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 260 || text.split("\n").length > 7;
  return <div className="source-text">
    <div className="flex items-center justify-between gap-3">
      <h3 className="font-semibold">{title}</h3>
      {long && <button className="text-action" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "收起原文" : "展开原文"}<Icon name={expanded ? "up" : "down"} size={14} />
      </button>}
    </div>
    <p className={long && !expanded ? "line-clamp-5" : ""}>{text}</p>
  </div>;
}

export type Filter = "all" | "pending" | "parsed";

/** 两个资源列表共用筛选和搜索栏，数量始终反映完整列表。 */
export function ListTools({ total, pending, filter, onFilter, query, onQuery, hint }: {
  total: number; pending: number; filter: Filter; onFilter: (value: Filter) => void;
  query: string; onQuery: (value: string) => void; hint: string;
}) {
  const tabs = [["all", "全部", total], ["pending", "待解析", pending], ["parsed", "已解析", total - pending]] as const;
  return <div className="list-tools">
    <div className="segments">
      {tabs.map(([value, label, count]) => (
        <button key={value} type="button" aria-pressed={filter === value} onClick={() => onFilter(value)}>
          {label} <span>{count}</span>
        </button>
      ))}
    </div>
    <label className="library-search">
      <Icon name="search" />
      <input type="search" value={query} onChange={e => onQuery(e.target.value)} placeholder={hint} aria-label={hint}
        className="min-w-0 flex-1 bg-transparent py-2 text-sm text-slate-800 outline-none" />
    </label>
  </div>;
}

/** 将改名、重新解析、删除收在独立的操作列表，支持点外部、离焦和 Esc 关闭。 */
export function RowActions({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [above, setAbove] = useState(false);
  useEffect(() => {
    if (!open) return;
    // 点击其他区域时及时关闭，避免遮挡相邻的行。
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return <div ref={root} className="relative" onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
  }} onKeyDown={e => {
    if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); }
  }}>
    <button type="button" className="icon-button" aria-label={`更多操作 · ${label}`} ref={trigger} aria-expanded={open}
      onClick={e => { setAbove(e.currentTarget.getBoundingClientRect().bottom > window.innerHeight - 175); setOpen(!open); }}>
      <Icon name="more" size={20} />
    </button>
    {open && <div className={`row-actions ${above ? "bottom-full" : "top-full"}`} onClick={() => setOpen(false)}>{children}</div>}
  </div>;
}

/** 处理从工作台进入列表时的筛选条件；保存新记录后重置筛选，避免新增项被隐藏。 */
export function useLibrary() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!router.isReady) return;
    setFilter(router.query.status === "pending" ? "pending" : "all");
    setExpanded(router.query.create === "1");
    setQuery("");
  }, [router.isReady, router.query.status, router.query.create]);

  /** 同时检查解析状态和搜索文字，缺失名称时也允许按文件名或 ID 查找。 */
  function matches(parsed: boolean, ...fields: (string | null | undefined)[]) {
    if (filter !== "all" && (filter === "parsed") !== parsed) return false;
    const needle = query.trim().toLowerCase();
    return !needle || fields.some(field => field?.toLowerCase().includes(needle));
  }

  /** 关闭录入区并回到完整列表。 */
  function finish() {
    setExpanded(false);
    setFilter("all");
    setQuery("");
    if (router.query.create || router.query.status) {
      void router.replace(router.pathname, undefined, { shallow: true });
    }
  }

  return { expanded, setExpanded, finish, matches, tools: { query, filter, onQuery: setQuery, onFilter: setFilter } };
}
