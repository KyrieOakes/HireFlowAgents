// 桌面侧栏和快速前往。窄窗口保留横排入口，不占用正文宽度。
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect, useState } from "react";
import Modal from "@/components/Modal";
import { Icon } from "@/components/Workspace";

const links = [
  ["/", "工作台", "dashboard"], ["/jobs", "岗位管理", "job"], ["/resumes", "简历库", "resume"],
  ["/matching", "匹配与面试", "match"], ["/evaluation", "评测中心", "chart"],
] as const;
const commands = [...links, ["/jobs?create=1", "新建岗位", "plus"], ["/resumes?create=1", "导入简历", "upload"]] as const;

/** 在页面间快速跳转。只搜索本地入口，输入内容不发给后端。 */
function QuickOpen({ close }: { close: () => void }) {
  const router = useRouter();
  const [term, setTerm] = useState("");
  const [index, setIndex] = useState(0);
  const filtered = commands.filter(([, label]) => label.includes(term.trim()));
  return <div className="quick-open">
    <label>
      <Icon name="search" size={21} />
      <input data-initial-focus placeholder="搜索页面或操作" aria-label="搜索页面或操作" value={term}
        onChange={e => { setTerm(e.target.value); setIndex(0); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || !filtered.length) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setIndex((index + (e.key === "ArrowDown" ? 1 : -1) + filtered.length) % filtered.length);
          }
          if (e.key === "Enter") { close(); void router.push(filtered[index][0]); }
        }} />
    </label>
    {filtered.map(([href, label, icon], i) =>
      <Link key={href} href={href} onClick={close} onFocus={() => setIndex(i)} onMouseMove={() => setIndex(i)}
        className={i === index ? "current" : ""}>
        <Icon name={icon} />{label}{i === index && <span className="ml-auto">↵</span>}
      </Link>)}
    {!filtered.length && <p className="p-5 text-center text-sm text-slate-500">没有找到对应的入口</p>}
  </div>;
}

/** 面试页和名单共用导航项。收起侧栏只改变可用宽度，不卸载正在填写的页面。 */
export default function Layout({ children }: { children: React.ReactNode }) {
  const { pathname } = useRouter();
  const current = pathname.startsWith("/interviews/") ? "/matching" : pathname;
  const [compact, setCompact] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    // 避免两个弹窗抢焦点，已有弹窗或抽屉时交给当前界面处理。
    const shortcut = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k" || e.isComposing) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  return (
    <div className={compact ? "app-frame compact" : "app-frame"}>
      <Head><title>{links.find(([href]) => href === current)?.[1] || "招聘"} · HireFlow</title></Head>
      <header className="app-sidebar">
        <Link href="/" className="brand" aria-label="HireFlow">
          <svg viewBox="0 0 40 40" width="36" height="36" aria-hidden="true"><image href="/favicon.svg" width="40" height="40" /></svg>
          <span>HireFlow</span>
        </Link>
        <button className="finder" aria-label="快速前往" aria-keyshortcuts="Meta+k Control+k" title="快速前往 (⌘K / Ctrl+K)" onClick={() => setOpen(true)}>
          <Icon name="search" size={18} /><span>快速前往</span><kbd>⌘ K</kbd>
        </button>
        <nav aria-label="主导航">
          {links.map(([href, label, icon]) => <Link key={href} href={href} aria-label={label} title={compact ? label : undefined}
            aria-current={current === href ? "page" : undefined}>
            <Icon name={icon} size={20} /><span>{label}</span>
          </Link>)}
        </nav>
        <button className="sidebar-switch" onClick={() => setCompact(!compact)} aria-expanded={!compact}
          aria-label={compact ? "展开侧栏" : "收起侧栏"} title={compact ? "展开侧栏" : "收起侧栏"}>
          <Icon name="panel" size={19} /><span>收起侧栏</span>
        </button>
      </header>
      <main className="app-main">{children}</main>
      <Modal open={open} title="快速前往" onClose={() => setOpen(false)} maxWidthClass="max-w-lg">
        {open && <QuickOpen close={() => setOpen(false)} />}
      </Modal>
    </div>
  );
}
