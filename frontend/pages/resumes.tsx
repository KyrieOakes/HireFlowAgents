// ================================================================
// 简历管理页 — 批量录入 / 最多三份并发解析 / 失败重试 / 查看画像
// ================================================================

import { useEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import type { Candidate, CandidateProfile } from "@/types";
import {
  listCandidates,
  uploadResume,
  uploadResumeFile,
  parseResume,
  reindexResume,
  getCandidate,
  updateCandidateName,
  deleteCandidate,
} from "@/services/api";
import LoadingButton from "@/components/LoadingButton";
import ErrorMessage from "@/components/ErrorMessage";
import Modal from "@/components/Modal";
import { Avatar, Icon, ListTools, RowActions, SourceText, useLibrary } from "@/components/Workspace";
import EmptyState from "@/components/EmptyState";
import { errorText } from "@/utils/displayZh";
import JsonPanel from "@/components/JsonPanel";
import { createTaskQueue } from "@/services/taskQueue";

// 保留已上传文件的候选人 ID，解析失败后重试时不会再次上传或创建候选人。
type UploadStatus = "ready" | "queued" | "uploading" | "parsing" | "completed" | "failed";
interface UploadItem {
  id: string;
  file: File;
  status: UploadStatus;
  candidateId?: string;
  requestedName?: string;
  error?: string;
  warning?: string;
}

// 非阻塞的小窗口：保留错误详情和重试入口，用户可以继续操作其他候选人。
interface Notice {
  id: string;
  title: string;
  message: string;
  warning?: boolean;
  retry?: () => void;
  retryLabel?: string;
}

const UPLOAD_STATUS_LABELS: Record<UploadStatus, string> = {
  ready: "待上传", queued: "等待处理", uploading: "上传中", parsing: "解析中",
  completed: "已完成", failed: "处理失败",
};

/** 将不同来源的异常转换成用户可读的提示文字。 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "处理失败，请重试";
}

export default function ResumesPage() {
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [filename, setFilename] = useState("");
  const [resumeText, setResumeText] = useState("");
  const [creating, setCreating] = useState(false);
  const [parsing, setParsing] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<Candidate | null>(null);
  const [editingNameId, setEditingNameId] = useState<string | null>(null);
  const [editingNameValue, setEditingNameValue] = useState("");
  const [renaming, setRenaming] = useState<Record<string, boolean>>({});
  const parsingLock = useRef<Set<string>>(new Set()); // 防抖锁
  // 批量任务与手动解析共享队列，任何时候最多同时执行 3 个任务。
  const [taskQueue] = useState(() => createTaskQueue(3));
  const [uploadItems, setUploadItems] = useState<UploadItem[]>([]);
  const uploadItemsRef = useRef<UploadItem[]>([]);
  const uploadLocks = useRef<Set<string>>(new Set());
  const listRequest = useRef(0); // 忽略较早返回的列表请求，避免旧数据覆盖新数据。
  const [notices, setNotices] = useState<Notice[]>([]);
  const uploading = uploadItems.some((item) => ["queued", "uploading", "parsing"].includes(item.status));
  const fileRef = useRef<HTMLInputElement>(null);
  const library = useLibrary();
  const [paste, setPaste] = useState(false);
  const [singleCandidateName, setSingleCandidateName] = useState("");

  useEffect(() => { loadCandidates(); }, []);

  async function loadCandidates(options: { showPageLoading?: boolean } = {}) {
    // 只有首次进入页面才使用整页加载；解析/删除后的刷新走后台同步，避免列表被卸载。
    const showPageLoading = options.showPageLoading ?? candidates.length === 0;
    if (showPageLoading) setLoading(true);
    else setRefreshing(true);
    setError(null);
    const requestId = ++listRequest.current;
    try {
      const items = await listCandidates();
      if (requestId === listRequest.current) setCandidates(items);
    }
    catch (e: any) { setError(e.message); }
    finally {
      if (showPageLoading) setLoading(false);
      else setRefreshing(false);
    }
  }

  // 上传简历；未填写姓名时由后端统一生成“申请人A/B/C...”。
  async function handleCreate() {
    if (!resumeText.trim()) return;
    setCreating(true);
    setError(null);
    try {
      await uploadResume(resumeText.trim(), name.trim() || undefined, filename.trim() || undefined);
      setName(""); setFilename(""); setResumeText("");
      library.finish();
      await loadCandidates({ showPageLoading: false });
    } catch (e: any) { setError(e.message); }
    finally { setCreating(false); }
  }

  /** 同步更新 ref 和界面，连续点击、拖拽或重试时都能拿到最新文件状态。 */
  function updateUploadItems(items: UploadItem[]) {
    uploadItemsRef.current = items;
    setUploadItems(items);
  }

  /** 只修改一份文件的进度，保留其候选人 ID 和其他任务的状态。 */
  function patchUploadItem(id: string, patch: Partial<UploadItem>) {
    updateUploadItems(uploadItemsRef.current.map((item) => item.id === id ? { ...item, ...patch } : item));
  }

  /** 移除文件时同步关闭它的上传失败提示，避免保留已经失效的重试按钮。 */
  function removeUploadItem(id: string) {
    if (uploadItemsRef.current.find(item => item.id === id)?.status === "ready") setSingleCandidateName("");
    updateUploadItems(uploadItemsRef.current.filter((item) => item.id !== id));
    setNotices((items) => items.filter((notice) => notice.id !== `upload:${id}`));
  }

  /** 同一任务仅保留一个提示，防止连续重试时堆叠重复小窗口。 */
  function showNotice(notice: Notice) {
    setNotices((items) => [...items.filter((item) => item.id !== notice.id), notice]);
  }

  /** 多选和拖拽走同一入口；同一文件在当前清单里只添加一次。 */
  function addUploadFiles(files: File[]) {
    const items = [...uploadItemsRef.current];
    for (const file of files) {
      if (!/\.(pdf|docx|txt|md)$/i.test(file.name)) {
        showNotice({ id: `format:${file.name}`, title: `「${file.name}」无法上传`, message: "支持 PDF、DOCX、TXT、MD 格式。" });
        continue;
      }
      const duplicate = items.some((item) => item.file.name === file.name && item.file.size === file.size && item.file.lastModified === file.lastModified);
      if (!duplicate) items.push({ id: crypto.randomUUID(), file, status: "ready" });
    }
    updateUploadItems(items);
  }

  /** 索引失败单独提示并重建，避免为同一份画像重复请求大模型。 */
  function reportIndexWarning(candidateId: string, label: string, warning: string, itemId?: string) {
    showNotice({
      id: `index:${candidateId}`, title: `「${label}」画像已完成，证据索引失败`, message: warning,
      warning: true, retryLabel: "重建索引", retry: () => { void handleReindex(candidateId, label, itemId); },
    });
  }

  /** 将选中的文件排队；每份任务独立处理异常，全部结束后统一同步列表。 */
  async function runUploadItems(ids: string[]) {
    const items = uploadItemsRef.current.filter((item) => ids.includes(item.id)
      && ["ready", "failed"].includes(item.status) && !uploadLocks.current.has(item.id)
      && (!item.candidateId || !parsingLock.current.has(item.candidateId)));
    // 批量上传分别识别姓名，只有单文件首次上传才使用可选的人工姓名。
    const singleName = items.length === 1 ? singleCandidateName.trim() || undefined : undefined;
    const tasks = items.map((item) => {
      uploadLocks.current.add(item.id);
      if (item.candidateId) {
        parsingLock.current.add(item.candidateId);
        setParsing((current) => ({ ...current, [item.candidateId!]: true }));
      }
      const requestedName = item.status === "ready" ? singleName : item.requestedName;
      patchUploadItem(item.id, { status: "queued", error: undefined, requestedName });
      setNotices((current) => current.filter((notice) => notice.id !== `upload:${item.id}`));

      return taskQueue.run(async () => {
        let candidateId = item.candidateId;
        try {
          // 上传完成立刻记住 ID；之后任何解析重试都跳过上传步骤。
          if (!candidateId) {
            patchUploadItem(item.id, { status: "uploading" });
            const uploaded = await uploadResumeFile(item.file, requestedName);
            candidateId = uploaded.candidate_id;
            patchUploadItem(item.id, { candidateId });
            parsingLock.current.add(candidateId);
            setParsing((current) => ({ ...current, [candidateId!]: true }));
            ++listRequest.current;
            setCandidates((current) => [{
              candidate_id: candidateId!, name: uploaded.name,
              resume_filename: uploaded.filename, has_profile: false,
            }, ...current.filter((candidate) => candidate.candidate_id !== candidateId)]);
          }
          patchUploadItem(item.id, { status: "parsing" });
          const result = await parseResume(candidateId);
          markCandidateParsed(candidateId, result.profile);
          const warning = result.rag_indexed ? undefined : result.rag_index_warning || "候选人画像已保存，但证据索引未完成，请重试索引。";
          patchUploadItem(item.id, { status: "completed", warning });
          if (warning) reportIndexWarning(candidateId, item.file.name, warning, item.id);
        } catch (error) {
          const message = errorMessage(error);
          patchUploadItem(item.id, { status: "failed", error: message });
          showNotice({
            id: `upload:${item.id}`, title: `「${item.file.name}」${candidateId ? "解析" : "上传"}失败`, message,
            retryLabel: candidateId ? "重试解析" : "重新上传", retry: () => { void runUploadItems([item.id]); },
          });
        } finally {
          uploadLocks.current.delete(item.id);
          if (candidateId) {
            parsingLock.current.delete(candidateId);
            setParsing((current) => ({ ...current, [candidateId!]: false }));
          }
        }
      });
    });
    if (!tasks.length) return;
    setSingleCandidateName("");
    await Promise.all(tasks);
    await loadCandidates({ showPageLoading: false });
  }

  /** 开始处理清单里尚未上传的文件，失败项目由各自的重试按钮控制。 */
  function handleFileUpload() {
    void runUploadItems(uploadItemsRef.current.filter((item) => item.status === "ready").map((item) => item.id));
  }

  /** 手动解析也进入同一个三并发队列，避免与批量解析叠加突破上限。 */
  async function handleParse(candidateId: string) {
    if (parsingLock.current.has(candidateId)) return;
    const uploadItem = uploadItemsRef.current.find((item) => item.candidateId === candidateId && item.status === "failed");
    if (uploadItem) { await runUploadItems([uploadItem.id]); return; }
    parsingLock.current.add(candidateId);
    setParsing((p) => ({ ...p, [candidateId]: true }));
    const label = candidates.find((candidate) => candidate.candidate_id === candidateId)?.name || candidateId;
    setNotices((items) => items.filter((notice) => notice.id !== `parse:${candidateId}`));
    try {
      const result = await taskQueue.run(() => parseResume(candidateId));
      markCandidateParsed(candidateId, result.profile);
      if (!result.rag_indexed) reportIndexWarning(candidateId, label, result.rag_index_warning || "证据索引未完成，请重试索引。");
      await loadCandidates({ showPageLoading: false });
    } catch (error) {
      showNotice({ id: `parse:${candidateId}`, title: `「${label}」解析失败`, message: errorMessage(error), retryLabel: "重试解析", retry: () => { void handleParse(candidateId); } });
    }
    finally {
      parsingLock.current.delete(candidateId);
      setParsing((p) => ({ ...p, [candidateId]: false }));
    }
  }

  /** 只重试索引，继续复用队列名额和候选人锁。 */
  async function handleReindex(candidateId: string, label: string, itemId?: string) {
    if (parsingLock.current.has(candidateId)) return;
    parsingLock.current.add(candidateId);
    setParsing((current) => ({ ...current, [candidateId]: true }));
    setNotices((items) => items.filter((notice) => notice.id !== `index:${candidateId}`));
    if (itemId) patchUploadItem(itemId, { status: "queued" });
    try {
      await taskQueue.run(async () => {
        if (itemId) patchUploadItem(itemId, { status: "parsing" });
        await reindexResume(candidateId);
      });
      if (itemId) patchUploadItem(itemId, { warning: undefined });
    } catch (error) {
      const warning = errorMessage(error);
      if (itemId) patchUploadItem(itemId, { warning });
      reportIndexWarning(candidateId, label, warning, itemId);
    } finally {
      if (itemId) patchUploadItem(itemId, { status: "completed" });
      parsingLock.current.delete(candidateId);
      setParsing((current) => ({ ...current, [candidateId]: false }));
    }
  }

  // 解析成功后先就地更新当前卡片，避免等待整页刷新时出现白屏或交互中断。
  function markCandidateParsed(candidateId: string, profile: CandidateProfile) {
    ++listRequest.current;
    setCandidates((items) =>
      items.map((candidate) => {
        if (candidate.candidate_id !== candidateId) return candidate;
        return {
          ...candidate,
          name: candidate.name?.startsWith("申请人") && profile.name ? profile.name : candidate.name,
          email: profile.email || candidate.email,
          has_profile: true,
          profile,
        };
      }),
    );
  }

  // 删除候选人
  async function handleDelete(candidateId: string, displayName: string | null) {
    if (!confirm(`确定要删除「${displayName || candidateId}」吗？\n删除后不可恢复。`)) return;
    setError(null);
    try {
      await deleteCandidate(candidateId);
      await loadCandidates();
    } catch (e: any) { setError(e.message); }
  }

  // 查看详情
  async function handleView(candidateId: string) {
    setError(null);
    try { setSelected(await getCandidate(candidateId)); }
    catch (e: any) { setError(e.message); }
  }

  // 进入内联改名状态，让用户可以修正任何自动解析不准确的姓名。
  function beginRename(candidate: Candidate) {
    setEditingNameId(candidate.candidate_id);
    setEditingNameValue(candidate.name || "");
  }

  // 保存人工确认的姓名；后端会同时更新 Candidate 和 CandidateProfile。
  async function handleRename(candidateId: string) {
    const cleanName = editingNameValue.trim();
    if (!cleanName) {
      setError("候选人姓名不能为空");
      return;
    }

    setRenaming((current) => ({ ...current, [candidateId]: true }));
    setError(null);
    try {
      const updated = await updateCandidateName(candidateId, cleanName);
      setCandidates((items) =>
        items.map((candidate) =>
          candidate.candidate_id === candidateId
            ? {
                ...candidate,
                name: updated.name,
                profile: updated.profile || candidate.profile,
              }
            : candidate,
        ),
      );
      setSelected((candidate) =>
        candidate?.candidate_id === candidateId
          ? { ...candidate, name: updated.name, profile: updated.profile || candidate.profile }
          : candidate,
      );
      setEditingNameId(null);
      setEditingNameValue("");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setRenaming((current) => ({ ...current, [candidateId]: false }));
    }
  }

  /** 文件选择器支持一次选多份；清空原生 input 后可以再次选择同一文件。 */
  function handleFileRead(e: React.ChangeEvent<HTMLInputElement>) {
    addUploadFiles(Array.from(e.target.files || []));
    e.target.value = "";
  }

  if (loading) return <p role="status" className="py-12 text-center text-slate-500">正在加载简历…</p>;

  const pending = candidates.filter(c => !c.has_profile && !c.profile).length;
  const visible = candidates.filter(c => library.matches(Boolean(c.has_profile || c.profile), c.name, c.resume_filename, c.candidate_id, c.profile?.skills?.join(" ")));

  return (
    <div className="space-y-5">
      <div className="workspace-head">
        <h1>简历库 <span className="ml-1 text-sm font-normal text-slate-500">{candidates.length} 位候选人</span></h1>
        <div className="flex gap-2">
          <button className="btn" aria-expanded={library.expanded && paste} disabled={uploading}
            onClick={() => { library.setExpanded(!library.expanded || !paste); setPaste(true); }}>
            {library.expanded && paste ? "收起文本" : "粘贴文本"}
          </button>
          <button className={library.expanded || !candidates.length ? "btn" : "btn-solid"} aria-expanded={library.expanded && !paste} disabled={uploading}
            onClick={() => { library.setExpanded(!library.expanded || paste); setPaste(false); }}>
            <Icon name="upload" />{library.expanded && !paste ? "收起导入" : "导入简历"}
          </button>
        </div>
      </div>
      {error && <ErrorMessage message={error} />}
      {/* 提示挂到 body，避开页面动画的 transform，确保长列表下也固定在屏幕右下角。 */}
      {notices.length > 0 && typeof document !== "undefined" && createPortal(<div className="fixed bottom-4 right-4 z-[110] flex max-h-[70vh] w-96 max-w-[calc(100vw-2rem)] flex-col gap-3 overflow-y-auto">
        {notices.map((notice) => (
          <div key={notice.id} role={notice.warning ? "status" : "alert"} className={`rounded-xl border bg-white p-4 shadow-lg ${notice.warning ? "border-amber-300" : "border-rose-200"}`}>
            <div className="flex items-start justify-between gap-3">
              <p className="break-all text-sm font-semibold text-slate-900">{notice.title}</p>
              <button aria-label="关闭提示" onClick={() => setNotices((items) => items.filter((item) => item.id !== notice.id))} className="text-slate-400 hover:text-slate-700">×</button>
            </div>
            <p className="mt-2 break-words text-xs text-slate-600">{errorText(notice.message)}</p>
            {notice.retry && <button onClick={notice.retry} className="mt-3 text-sm font-medium text-sky-700 hover:text-sky-900">{notice.retryLabel || "重试"}</button>}
          </div>
        ))}
      </div>, document.body)}


      {/* 收起录入区仍保留文件队列和草稿。文本与单文件的可选姓名相互独立。 */}
      {library.expanded && (paste ? (
        <section className="surface space-y-3 p-5">
          <h2 className="font-semibold">粘贴简历文本</h2>
          <div className="grid gap-2 md:grid-cols-2">
            <input aria-label="候选人姓名" placeholder="候选人姓名（可选）" value={name} onChange={e => setName(e.target.value)} className="field" />
            <input aria-label="文件名" placeholder="文件名（可选）" value={filename} onChange={e => setFilename(e.target.value)} className="field" />
          </div>
          <textarea aria-label="简历文本" placeholder="粘贴简历纯文本…" value={resumeText}
            onChange={e => setResumeText(e.target.value)} rows={6} className="field resize-y" />
          <LoadingButton onClick={handleCreate} loading={creating} disabled={!resumeText.trim()}>提交文本</LoadingButton>
        </section>
      ) : (
        <section className="surface space-y-4 p-5">
          <h2 className="font-semibold">批量导入简历</h2>
          <input ref={fileRef} type="file" multiple aria-label="选择简历文件" accept=".pdf,.docx,.txt,.md" onChange={handleFileRead} className="hidden" />
          <button type="button" className="w-full rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 p-6 text-center hover:border-sky-500"
            onClick={() => fileRef.current?.click()}
            onDragOver={e => e.preventDefault()}
            onDrop={e => { e.preventDefault(); addUploadFiles(Array.from(e.dataTransfer.files)); }}>
            <span className="inline-flex items-center gap-2 font-medium text-[#215e8c]"><Icon name="upload" />选择文件或将简历拖到这里</span>
            <span className="mt-2 block text-sm text-slate-600">支持 PDF、DOCX、TXT、MD，最多同时解析 3 份。处理期间请保留此页面。</span>
          </button>
          {uploadItems.filter(item => item.status === "ready").length === 1 &&
            <input aria-label="单文件候选人姓名" placeholder="候选人姓名（单文件可选）" value={singleCandidateName}
              onChange={e => setSingleCandidateName(e.target.value)} className="field" />}
          {/* 每份文件独立显示进度、失败原因和重试按钮。 */}
          {uploadItems.length > 0 && (
            <div className="mb-4 space-y-3 rounded-lg border border-sky-200 bg-sky-50/60 p-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p role="status" className="text-sm text-slate-700">
                  共 {uploadItems.length} 份 · 已完成 {uploadItems.filter((item) => item.status === "completed").length} 份 · 失败 {uploadItems.filter((item) => item.status === "failed").length} 份
                </p>
                <div className="flex gap-3">
                  <LoadingButton onClick={handleFileUpload} loading={uploading} disabled={!uploadItems.some((item) => item.status === "ready")}>
                    批量上传并解析
                  </LoadingButton>
                  <button onClick={() => updateUploadItems(uploadItemsRef.current.filter((item) => item.status !== "completed" || !!item.warning))} className="text-xs text-slate-500 hover:text-slate-800">清除已完成</button>
                </div>
              </div>
              <ul className="max-h-80 space-y-2 overflow-y-auto" aria-label="上传文件清单">
                {uploadItems.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/85 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-all text-sm text-slate-700">{item.file.name} <span className="text-xs text-slate-400">({(item.file.size / 1024).toFixed(0)} KB)</span></p>
                      <p className={`mt-1 text-xs ${item.status === "failed" ? "text-rose-600" : item.warning ? "text-amber-700" : "text-slate-500"}`}>
                        {item.warning && item.status === "completed" ? "画像已完成，索引待重试" : UPLOAD_STATUS_LABELS[item.status]}
                      </p>
                      {item.error && <p className="mt-1 break-words text-xs text-rose-600">{errorText(item.error)}</p>}
                    </div>
                    <div className="flex gap-3 text-sm">
                      {item.status === "failed" && <button onClick={() => { void runUploadItems([item.id]); }} className="text-sky-700">重试</button>}
                      {item.status === "completed" && item.warning && item.candidateId && <button onClick={() => { void handleReindex(item.candidateId!, item.file.name, item.id); }} className="text-amber-700">重建索引</button>}
                      {["ready", "failed", "completed"].includes(item.status) && <button aria-label={`移除 ${item.file.name}`} onClick={() => removeUploadItem(item.id)} className="text-slate-500">移除</button>}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      ))}

      {!candidates.length ? !library.expanded && !error && (
        <EmptyState title="还没有候选人" description="导入简历文件，或粘贴简历文本。"
          action="导入简历" onAction={() => { setPaste(false); library.setExpanded(true); }} />
      ) : (
        <section className="surface" aria-label="候选人列表">
          <ListTools {...library.tools} total={candidates.length} pending={pending} hint="搜索姓名、技能、文件名或编号" />
          {refreshing && <p role="status" className="px-5 py-2 text-sm text-slate-500">正在同步简历…</p>}
          {!visible.length && <p role="status" className="p-8 text-center text-slate-500">没有符合条件的简历</p>}
          {visible.map(c => {
            const parsed = Boolean(c.has_profile || c.profile);
            const busy = Boolean(parsing[c.candidate_id]);
            return (
              <div key={c.candidate_id} className="resource-row">
                <div className="flex items-center gap-3">
                  {editingNameId !== c.candidate_id && <Avatar name={c.name || "候"} />}
                  <div className="min-w-0 flex-1">
                    {editingNameId === c.candidate_id ? (
                      <div className="rename">
                        <input
                          value={editingNameValue}
                          onChange={(event) => setEditingNameValue(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") handleRename(c.candidate_id);
                            if (event.key === "Escape") setEditingNameId(null);
                          }}
                          className="field"
                          maxLength={80}
                          autoFocus
                          aria-label="候选人姓名"
                        />
                        <LoadingButton
                          onClick={() => handleRename(c.candidate_id)}
                          loading={!!renaming[c.candidate_id]}
                          disabled={!editingNameValue.trim()}
                        >
                          保存
                        </LoadingButton>
                        <button
                          onClick={() => setEditingNameId(null)}
                          className="px-2 py-2 text-sm text-slate-500 hover:text-slate-800"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button className="text-left font-semibold hover:underline" onClick={() => handleView(c.candidate_id)}>
                        {c.name || c.candidate_id || "未命名"}
                      </button>
                    )}
                    {c.resume_filename && <p className="mt-0.5 truncate text-[13px] text-slate-500" title={c.resume_filename}>{c.resume_filename}</p>}
                    {!!c.profile?.skills?.length && (
                      <p className="mt-1 truncate text-[13px] text-slate-600 lg:hidden">{c.profile.skills.slice(0, 4).join(" · ")}</p>
                    )}
                  </div>
                  {!!c.profile?.skills?.length && (
                    <div className="hidden w-[48%] flex-wrap gap-1.5 lg:flex">
                      {c.profile.skills.slice(0, 4).map((skill, i) => <span key={i} className="chip max-w-full break-all">{skill}</span>)}
                    </div>
                  )}
                </div>
                <span className={`state-label ${parsed ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>
                  {busy ? "处理中" : parsed ? "已解析" : "待解析"}
                </span>
                <div className="resource-actions">
                  {!parsed && <button className="text-action" disabled={busy} onClick={() => handleParse(c.candidate_id)}>{busy ? "解析中…" : "解析简历"}</button>}
                  <button className="text-action secondary-detail" onClick={() => handleView(c.candidate_id)}>详情</button>
                  <RowActions label={c.name || c.candidate_id}>
                    <button onClick={() => beginRename(c)}>修改姓名</button>
                    <button disabled={busy} className="text-rose-700" onClick={() => handleDelete(c.candidate_id, c.name)}>删除</button>
                  </RowActions>
                </div>
              </div>
            );
          })}
        </section>
      )}

      <Modal open={!!selected} title={selected?.name || "候选人详情"} onClose={() => setSelected(null)}>
        {selected && <div className="space-y-5 break-words p-5 text-sm leading-6">
          <p className="text-xs text-slate-500">候选人编号 {selected.candidate_id}</p>
          {selected.profile && <>
            <div className="grid gap-2 sm:grid-cols-2">
              <Info label="姓名" value={selected.profile.name} />
              <Info label="邮箱" value={selected.profile.email} />
              <Info label="经验年限" value={selected.profile.estimated_years_of_experience?.toString()} />
              <Info label="教育" value={selected.profile.education?.map(ed => [ed.school, ed.degree].join(" ")).join("、")} />
            </div>
            <div className="flex flex-wrap gap-2">{selected.profile.skills?.map((skill, i) => <span key={i} className="chip-blue">{skill}</span>)}</div>
          </>}
          {selected.resume_text && <SourceText title="简历原文" text={selected.resume_text} />}
          <JsonPanel title="查看结构化画像" defaultOpen={false} data={selected.profile || null} />
        </div>}
      </Modal>
    </div>
  );
}

/** 略过简历中缺失的字段。 */
function Info({ label, value }: { label: string; value?: string }) {
  return value ? <div><span className="mr-2 text-slate-500">{label}</span>{value}</div> : null;
}
