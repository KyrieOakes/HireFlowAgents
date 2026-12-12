// ================================================================
// 岗位管理页 — 创建 JD / 解析 / 查看结构化结果
// ================================================================

import { useEffect, useState, useRef } from "react";
import type { Job } from "@/types";
import {
  listJobs,
  parseJob,
  getJob,
  updateJobTitle,
  deleteJob,
} from "@/services/api";
import JobComposer from "@/components/JobComposer";
import LoadingButton from "@/components/LoadingButton";
import ErrorMessage from "@/components/ErrorMessage";
import EmptyState from "@/components/EmptyState";
import JsonPanel from "@/components/JsonPanel";
import Link from "next/link";
import Modal from "@/components/Modal";
import { Icon, JobIcon, ListTools, RowActions, SourceText, useLibrary } from "@/components/Workspace";
import { descriptionForCopy } from "@/utils/selection";
import { dimensionLabel } from "@/utils/displayZh";

export default function JobsPage() {
  const library = useLibrary();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [calibrating, setCalibrating] = useState<Job>();
  const [saved, setSaved] = useState<{ id: string; ready: boolean }>();
  const [parsing, setParsing] = useState<Record<string, boolean>>({});
  const [copyResult, setCopyResult] = useState("");
  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [editingTitleValue, setEditingTitleValue] = useState("");
  const [renaming, setRenaming] = useState<Record<string, boolean>>({});
  // useRef 同步锁: 防止快速双击触发重复 API 调用
  const parsingLock = useRef<Set<string>>(new Set());

  // 加载岗位列表
  useEffect(() => { loadJobs(); }, []);

  async function loadJobs() {
    if (!jobs.length) setLoading(true);
    setError(null);
    try {
      setJobs(await listJobs());
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  /** 可从列表或详情进入校准，不打开两层弹窗。 */
  async function editConditions(id: string) {
    try {
      const job = await getJob(id);
      setSelectedJob(null);
      setCalibrating(job);
      setError(null);
    } catch (e: any) { setError(e.message); }
  }

  // 解析岗位 (防抖锁: 避免快速双击)
  async function handleParse(jobId: string) {
    // 检查防抖锁: 如果该 jobId 正在解析中, 直接忽略
    if (parsingLock.current.has(jobId)) return;
    // 加锁
    parsingLock.current.add(jobId);
    setParsing((prev) => ({ ...prev, [jobId]: true }));
    setError(null);
    try {
      await parseJob(jobId);
      setSaved({ id: jobId, ready: true });
      await loadJobs();
    } catch (e: any) {
      setError(e.message);
    } finally {
      // 解锁
      parsingLock.current.delete(jobId);
      setParsing((prev) => ({ ...prev, [jobId]: false }));
    }
  }

  // 删除岗位
  async function handleDelete(jobId: string, title: string | null) {
    if (!confirm(`确定要删除「${title || jobId}」吗？\n删除后不可恢复。`)) return;
    setError(null);
    try {
      await deleteJob(jobId);
      setSaved(current => current?.id === jobId ? undefined : current);
      await loadJobs();
    } catch (e: any) { setError(e.message); }
  }

  /** 只复制选用文案和已确认的匹配条件，面试追问不对外展示。 */
  async function copyJob(job: Job) {
    try {
      await navigator.clipboard.writeText(descriptionForCopy(job.jd_text || "", job.jd_profile));
      setCopyResult("已复制说明和匹配条件");
    } catch {
      setCopyResult("浏览器无法复制，请展开文案后手动复制。");
    }
  }

  // 查看岗位详情
  async function handleView(jobId: string) {
    setCopyResult("");
    setError(null);
    try {
      const job = await getJob(jobId);
      setSelectedJob(job);
    } catch (e: any) {
      setError(e.message);
    }
  }

  // 进入卡片内联改名状态，交互方式与候选人改名保持一致。
  function beginRename(job: Job) {
    setEditingTitleId(job.job_id);
    setEditingTitleValue(job.title || "");
  }

  // 保存岗位名称；后端会同时更新 Job.title 和 JDProfile.job_title。
  async function handleRename(jobId: string) {
    const cleanTitle = editingTitleValue.trim();
    if (!cleanTitle) {
      setError("岗位名称不能为空");
      return;
    }

    setRenaming((current) => ({ ...current, [jobId]: true }));
    setError(null);
    try {
      const updated = await updateJobTitle(jobId, cleanTitle);
      setJobs((items) =>
        items.map((job) =>
          job.job_id === jobId
            ? {
                ...job,
                title: updated.title,
                jd_profile: updated.jd_profile || job.jd_profile,
              }
            : job,
        ),
      );
      setSelectedJob((job) =>
        job?.job_id === jobId
          ? { ...job, title: updated.title, jd_profile: updated.jd_profile || job.jd_profile }
          : job,
      );
      setEditingTitleId(null);
      setEditingTitleValue("");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setRenaming((current) => ({ ...current, [jobId]: false }));
    }
  }

  if (loading) return <p role="status" className="py-12 text-center text-slate-500">正在加载岗位…</p>;

  const pending = jobs.filter(job => !job.has_profile && !job.jd_profile).length;
  const visible = jobs.filter(job => library.matches(Boolean(job.has_profile || job.jd_profile), job.title, job.job_id));
  const profile = selectedJob?.jd_profile;

  return (
    <div className="space-y-5">
      <div className="workspace-head">
        <h1>岗位管理 <span className="ml-1 text-sm font-normal text-slate-500">{jobs.length} 个岗位</span></h1>
        <button className="btn-solid" aria-haspopup="dialog" onClick={() => library.setExpanded(true)}>
          <Icon name="plus" />新建岗位
        </button>
      </div>
      {error && <ErrorMessage message={error} />}
      {(library.expanded || calibrating) && <JobComposer existing={calibrating}
        onClose={() => { setCalibrating(undefined); library.setExpanded(false); }}
        onSaved={(id, ready) => {
          setCalibrating(undefined);
          library.finish();
          setSaved({ id, ready });
          void loadJobs();
        }} />}
      {saved && <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-blue-50 px-5 py-3 text-sm">
        <span>{saved.ready ? "岗位条件已保存，可以开始新匹配。" : "原文已保存，解析后可校准岗位条件。"}</span>
        <div className="flex items-center gap-3">
          {saved.ready ? <Link className="text-action" href={{ pathname: "/matching", query: { jobId: saved.id } }}>去匹配 <Icon name="arrow" /></Link>
          : <button className="text-action" disabled={parsing[saved.id]} onClick={() => handleParse(saved.id)}>
            {parsing[saved.id] ? "解析中…" : "立即解析"}</button>}
          <button className="icon-button" aria-label="关闭提示" onClick={() => setSaved(undefined)}>×</button>
        </div>
      </div>}

      {!jobs.length ? !library.expanded && !error && (
        <EmptyState title="还没有岗位" description="先创建岗位，再解析岗位要求。" action="新建岗位" onAction={() => library.setExpanded(true)} />
      ) : (
        <section className="surface" aria-label="岗位列表">
          <ListTools {...library.tools} total={jobs.length} pending={pending} hint="搜索岗位名称或编号" />
          {!visible.length && <p role="status" className="p-8 text-center text-slate-500">没有符合条件的岗位</p>}
          {visible.map(job => {
            const parsed = Boolean(job.has_profile || job.jd_profile);
            const busy = Boolean(parsing[job.job_id]);
            return (
              <div key={job.job_id} className="resource-row">
                <div className="flex items-center gap-3">
                  {editingTitleId !== job.job_id && <JobIcon title={job.title || ""} />}
                  {editingTitleId === job.job_id ? (
                    <div className="rename">
                      <input
                        value={editingTitleValue}
                        onChange={(event) => setEditingTitleValue(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") handleRename(job.job_id);
                          if (event.key === "Escape") setEditingTitleId(null);
                        }}
                        className="field"
                        maxLength={120}
                        autoFocus
                        aria-label="岗位名称"
                      />
                      <LoadingButton
                        onClick={() => handleRename(job.job_id)}
                        loading={!!renaming[job.job_id]}
                        disabled={!editingTitleValue.trim()}
                      >
                        保存
                      </LoadingButton>
                      <button
                        onClick={() => setEditingTitleId(null)}
                        className="px-2 py-2 text-sm text-slate-500 hover:text-slate-800"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button className="min-w-0 text-left font-semibold hover:underline" onClick={() => handleView(job.job_id)}>
                      {job.title || "未命名岗位"}
                    </button>
                  )}
                  {!job.title && <p className="text-xs text-slate-500">{job.job_id}</p>}
                </div>
                <span className={`state-label ${parsed ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>
                  {busy ? "解析中" : parsed ? "已解析" : "待解析"}
                </span>
                <div className="resource-actions">
                  {parsed && !busy ? <button className="text-action secondary-detail" onClick={() => editConditions(job.job_id)}>校准条件</button> :
                    <button className="text-action secondary-detail" onClick={() => handleView(job.job_id)}>详情</button>}
                  {parsed && !busy ?
                    <Link className="text-action" href={{ pathname: "/matching", query: { jobId: job.job_id } }}>去匹配</Link> :
                    <button className="text-action" disabled={busy} onClick={() => handleParse(job.job_id)}>{busy ? "解析中…" : "解析岗位"}</button>}
                  <RowActions label={job.title || job.job_id}>
                    <button onClick={() => handleView(job.job_id)}>查看详情</button>
                    <button onClick={() => beginRename(job)}>修改名称</button>
                    {parsed && <button disabled={busy} onClick={() => handleParse(job.job_id)}>重新解析</button>}
                    <button disabled={busy} className="text-rose-700" onClick={() => handleDelete(job.job_id, job.title)}>删除</button>
                  </RowActions>
                </div>
              </div>
            );
          })}
        </section>
      )}

      <Modal open={!!selectedJob} title={selectedJob?.title || "岗位详情"} onClose={() => setSelectedJob(null)}>
        {selectedJob && (
          <div className="space-y-5 break-words p-5 text-sm leading-6">
            <div className="flex items-center justify-between">
              <p className="text-xs text-slate-500">岗位编号 {selectedJob.job_id}</p>
              {profile && <button className="text-action" onClick={() => editConditions(selectedJob.job_id)}>校准条件 <Icon name="arrow" /></button>}
            </div>
            {profile && ([
              ["必备条件", profile.required_skills], ["加分项", profile.preferred_skills], ["面试确认", profile.interview_checks],
            ] as const).map(([label, items]) => items?.length ? <section key={label}>
              <h3 className="mb-2 font-semibold">{label}</h3>
              <div className="flex flex-wrap gap-2">{items.map((skill, i) => <span className="chip-blue" key={i}>{skill}</span>)}</div>
            </section> : null)}
            {!!profile?.responsibilities?.length && <div>
              <h3 className="mb-1 font-semibold">岗位职责</h3>
              {profile.responsibilities.map((item, i) => <p key={i}>{item}</p>)}
            </div>}
            {selectedJob.rubric && (
              <section>
                <h3 className="mb-2 font-semibold">各项分值</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {Object.entries(selectedJob.rubric).map(([key, rule]) => {
                    // 新版接口直接返回数值，兼容旧版含 max_score 的对象。
                    const points = typeof rule === "number" ? rule : rule?.max_score;
                    if (["total", "positive_score_max", "score_formula"].includes(key) || !Number.isFinite(points)) return null;
                    return <div key={key} className="flex justify-between rounded-md bg-slate-50 px-3 py-2">
                      <span>{dimensionLabel(key)}</span><strong>{points} 分</strong>
                    </div>;
                  })}
                </div>
              </section>
            )}
            {selectedJob.jd_text && profile?.calibration?.confirmed && (
              <div className="flex flex-wrap items-center gap-3">
                <button className="text-action" onClick={() => copyJob(selectedJob)}>复制说明和匹配条件</button>
                <span role="status" className="text-xs text-slate-500">{copyResult || "不会附加面试确认项"}</span>
              </div>
            )}
            {selectedJob.jd_text && <SourceText title={profile?.calibration?.version === "ai" ? "选用的 AI 整理稿" : "岗位描述"} text={selectedJob.jd_text} />}
            {profile?.calibration?.original_text && profile.calibration.original_text !== selectedJob.jd_text &&
              <SourceText title="录入原文" text={profile.calibration.original_text} />}
            <JsonPanel title="查看结构化岗位数据" defaultOpen={false} data={profile || null} />
          </div>
        )}
      </Modal>
    </div>
  );
}
