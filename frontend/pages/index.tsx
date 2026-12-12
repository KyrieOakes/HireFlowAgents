// 招聘工作台。仅依据岗位、简历的真实解析状态和本机保存的任务入口展示下一步。
import { useEffect, useState } from "react";
import Link from "next/link";
import { listJobs, listCandidates } from "@/services/api";
import type { Job, Candidate } from "@/types";
import ErrorMessage from "@/components/ErrorMessage";
import { Icon, JobIcon, Ring } from "@/components/Workspace";

/** 在本机能找到任务标识时保留恢复入口，是否完成由进入匹配页后查询的结果决定。 */
export default function Dashboard() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => { void loadData(); }, []);

  /** 两项数据同时就绪后再更新汇总，避免请求未完成时把未知数量显示为零。 */
  async function loadData() {
    setLoading(true);
    setError("");
    try {
      const [jobList, candidateList] = await Promise.all([listJobs(), listCandidates()]);
      setJobs(jobList);
      setCandidates(candidateList);
      // 浏览器禁用存储时依旧展示岗位和简历。
      try {
        setSaved(new Set(jobList.filter(j => localStorage.getItem(`hireflow-workflow:${j.job_id}`)).map(j => j.job_id)));
      } catch { setSaved(new Set()); }
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }

  const parsed = jobs.filter(j => j.has_profile || j.jd_profile);
  const pending = candidates.filter(c => !c.has_profile && !c.profile);
  const ready = candidates.length - pending.length;
  const missing = jobs.length - parsed.length;
  const records = parsed.filter(j => saved.has(j.job_id));
  // 优先展示能继续办理的岗位，保持原来的组内顺序。
  const ordered = [...records, ...jobs.filter(j => !(j.has_profile || j.jd_profile) || !saved.has(j.job_id))];
  const tasks = [];
  if (records.length) tasks.push({
    title: "继续上次匹配", desc: records[0].title || records[0].job_id, action: "查看任务",
    href: `/matching?jobId=${encodeURIComponent(records[0].job_id)}`, icon: "clock" as const,
  });
  if (!jobs.length || missing) tasks.push({
    title: jobs.length ? `${missing} 个岗位待解析` : "创建第一个岗位",
    desc: "从岗位描述中提取职责和任职要求。", action: jobs.length ? "查看岗位" : "新建岗位",
    href: jobs.length ? "/jobs?status=pending" : "/jobs?create=1", icon: "job" as const,
  });
  if (!candidates.length || pending.length) tasks.push({
    title: candidates.length ? `${pending.length} 份简历待解析` : "导入候选人简历",
    desc: pending.length ? pending.slice(0, 3).map(c => c.name || c.resume_filename || c.candidate_id).join("、") : "支持批量导入文件，也可粘贴简历文本。",
    action: candidates.length ? "查看简历" : "导入简历",
    href: candidates.length ? "/resumes?status=pending" : "/resumes?create=1", icon: "list" as const,
  });
  if (!tasks.length) tasks.push({
    title: "可以开始匹配", desc: "选择岗位，核对候选人的匹配依据。", action: "选择岗位", href: "/matching", icon: "people" as const,
  });
  const [cursor, setCursor] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<"all" | "history" | "pending">("all");
  // 刷新后待办可能减少，先限制下标，再读取当前任务。
  const index = cursor % tasks.length;
  const task = tasks[index];
  const stats = [
    ["岗位", parsed.length, jobs.length, "/jobs", "job"],
    ["简历", ready, candidates.length, "/resumes", "resume"],
  ] as const;
  const visible = filter === "history" ? records : filter === "pending"
    ? jobs.filter(j => !j.has_profile && !j.jd_profile) : ordered;

  return (
    <div className="home-page">
      <div className="workspace-head">
        <h1>招聘工作台</h1>
        <div className="flex flex-wrap items-center gap-2.5">
          <Link href="/resumes?create=1" className="btn"><Icon name="upload" />导入简历</Link>
          <Link href="/jobs?create=1" className="btn"><Icon name="plus" />新建岗位</Link>
        </div>
      </div>
      {error ? <ErrorMessage message={error} onRetry={loadData} /> : loading ?
        <p role="status" className="py-8 text-slate-500">正在读取岗位和简历…</p> :
        <>
          <div className="home-overview">
            <section className="focus-task" aria-label="下一步">
              <div className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-2 font-medium"><Icon name={task.icon} size={18} />下一步</span>
                {tasks.length > 1 && <div className="task-switch">
                  <span>{index + 1} / {tasks.length}</span>
                  <button aria-label="上一个待办" onClick={() => setCursor((index + tasks.length - 1) % tasks.length)}><Icon name="back" /></button>
                  <button aria-label="下一个待办" onClick={() => setCursor((index + 1) % tasks.length)}><Icon name="next" /></button>
                </div>}
              </div>
              <div aria-live="polite" className="task-detail">
                <div key={task.href} className="soft-enter">
                  <h2>{task.title}</h2>
                  <p title={task.desc}>{task.desc}</p>
                  <Link href={task.href} className="btn">{task.action}<Icon name="arrow" size={16} /></Link>
                </div>
              </div>
            </section>
            <section className="surface readiness" aria-label="招聘概览">
              <div className="flex items-center justify-between">
                <h2>资料进度</h2>
                <button className="icon-button" disabled={loading} onClick={() => { setCursor(0); void loadData(); }} aria-label="刷新数据" title="刷新数据"><Icon name="refresh" /></button>
              </div>
              {stats.map(([label, count, total, href, icon]) => {
                const rest = total - count;
                return <Link key={href} href={rest ? href + "?status=pending" : href} className={`ready-row ready-${icon}`}>
                  <span className="ring-icon"><Ring value={total ? count / total * 100 : 0} size={48} /><Icon name={icon} size={19} /></span>
                  <span className="grow"><b>{label}解析</b><small>{!total ? "暂无资料" : rest ? `${rest} ${icon === "job" ? "个" : "份"}待解析` : "全部完成"}</small></span>
                  <span className="ready-number"><strong>{count}</strong> / {total}</span><Icon name="next" size={15} />
                </Link>;
              })}
            </section>
          </div>
          <section className="surface job-progress">
            <div className="surface-title">
              <h2>岗位进度</h2>
              <div className="segments" aria-label="按进度筛选岗位">
                {([["all", "全部", jobs.length], ["history", "有匹配记录", records.length], ["pending", "待解析", missing]] as const).map(([key, label, count]) =>
                  <button key={key} aria-pressed={key === filter} onClick={() => { setFilter(key); setExpanded(false); }}>{label} <span>{count}</span></button>)}
              </div>
            </div>
            {!visible.length && <p className="py-10 text-center text-sm text-slate-500">
              {!jobs.length ? "创建岗位后，可在这里跟进匹配进度。" : filter === "history" ? "此浏览器还没有保存的匹配记录。" : "所有岗位都已解析。"}
            </p>}
            {visible.slice(0, expanded ? visible.length : 6).map(job => {
              const done = Boolean(job.has_profile || job.jd_profile);
              const history = done && saved.has(job.job_id);
              const href = !done ? "/jobs?status=pending" : !history && !ready ? "/resumes" : `/matching?jobId=${encodeURIComponent(job.job_id)}`;
              const title = job.title || job.job_id;
              return (
                <Link key={job.job_id} href={href} className="progress-item">
                  <div className="flex min-w-0 items-center gap-3"><JobIcon title={title} /><span className="truncate" title={title}>{title}</span></div>
                  <span className={`state-label ${history ? "recorded" : done ? "parsed" : "unparsed"}`}>
                    {history ? "有匹配记录" : done ? "已解析" : "待解析"}
                  </span>
                  <span className="progress-link">{history ? "查看任务" : !done ? "查看待解析" : ready ? "去匹配" : "准备简历"}<Icon name="next" size={15} /></span>
                </Link>
              );
            })}
            {visible.length > 6 && <button className="text-action mx-6 my-2" aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}>{expanded ? "收起" : `显示全部 ${visible.length} 个岗位`}<Icon name={expanded ? "up" : "down"} /></button>}
          </section>
        </>}
    </div>
  );
}
