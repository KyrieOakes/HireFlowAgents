// 岗位录入向导。识别和整理都只生成临时草稿，最后一步才提交 HR 的选择。
import { useEffect, useRef, useState } from "react";
import type { Job } from "@/types";
import type { Draft, Option } from "@/types/selection";
import { extractJob, previewJob, uploadJob, confirmJob, checkEditedDraft, updateCriteria } from "@/services/api";
import { appendSource, confirmedCriteria, draftOptions, profileOptions } from "@/utils/selection";
import Modal from "@/components/Modal";
import JobConditions from "@/components/JobConditions";
import { Icon } from "@/components/Workspace";
import LoadingButton from "@/components/LoadingButton";
import s from "@/styles/intake.module.css";

type Stage = "input" | "compare" | "conditions";
type Pending = "read" | "revise" | "check" | "save";
interface VersionState { title: string; options: Option[]; text: string }
interface Props {
  existing?: Job;
  onClose: () => void;
  onSaved: (id: string, ready: boolean) => void;
}
interface Attachment { file: File; url: string; pages: number; ocr: number[] }

/** 展开手动录入和文件识别，粘贴图片与拖放共用同一个导入方法。 */
export default function JobComposer({ existing, onClose, onSaved }: Props) {
  const [stage, setStage] = useState<Stage>(existing ? "conditions" : "input");
  const [title, setTitle] = useState(existing?.title || "");
  const [raw, setRaw] = useState("");
  const [draft, setDraft] = useState<Draft>();
  // 两种版本分别记住上次校准的内容。回看原文不会丢掉已经调好的条件。
  const versions = useRef<{ original?: VersionState; revision?: VersionState }>({});
  const generated = useRef("");
  const lastSource = useRef("");
  const [picked, setPicked] = useState<string[]>([]);
  const [original, setOriginal] = useState(true);
  const [chosenTitle, setChosenTitle] = useState("");
  const [options, setOptions] = useState<Option[]>(() => existing?.jd_profile ? profileOptions(existing.jd_profile) : []);
  const [pending, setPending] = useState<Pending>();
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const [attachment, setAttachment] = useState<Attachment>();
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const active = useRef<AbortController | null>(null);
  const changed = useRef(false);
  const hasContent = Boolean(title.trim() || raw.trim());
  const source = raw.trim() || title.trim();
  const editing = !!existing;
  const ai = draft?.mode === "ai";

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => () => { if (attachment) URL.revokeObjectURL(attachment.url); }, [attachment]);
  useEffect(() => {
    root.current?.closest('[role="dialog"]')?.scrollTo({ top: 0 });
    if (stage !== "input") root.current?.focus({ preventScroll: true });
  }, [stage]);

  /** 避免快速双击重复建岗。切换草稿或关闭时取消还没有发生写入的请求。 */
  async function run(kind: Pending, action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setError("");
    setPending(kind);
    try {
      await action(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error && e.message !== "Failed to fetch"
        ? e.message : "暂时连不上服务，内容已保留，请检查后重试。");
    } finally {
      if (active.current === controller) {
        setPending(undefined);
        active.current = null;
      }
    }
  }

  function stop() {
    active.current?.abort();
    active.current = null;
    setPending(undefined);
  }

  function close() {
    if (pending === "save") return;
    if (changed.current && !window.confirm("要放弃尚未保存的岗位内容吗？")) return;
    stop();
    onClose();
  }

  function readFile(file?: File) {
    if (!file || stage !== "input" || active.current) return;
    if (!/\.(pdf|png|jpe?g)$/i.test(file.name)) return setError("请选择 PDF、PNG 或 JPG 文件。");
    if (!file.size || file.size > 10 * 1024 * 1024) return setError("文件为空或超过 10 MB，请更换文件。");
    void run("read", async signal => {
      const result = await extractJob(file, signal);
      if (signal.aborted) return;
      const next = appendSource(raw, result.text);
      if (next.length > 20000) return setError("合并后超过 2 万字，请缩短正文后再导入。");
      setRaw(next);
      changed.current = true;
      setAttachment({ file, url: URL.createObjectURL(file), pages: result.pages, ocr: result.ocr_pages });
    });
  }

  // 键盘焦点落在弹窗标题或按钮上时，粘贴截图同样生效。粘贴普通文字沿用浏览器行为。
  useEffect(() => {
    if (stage !== "input") return;
    function paste(e: ClipboardEvent) {
      const file = Array.from(e.clipboardData?.files || []).find(f => f.type.startsWith("image/"));
      if (file) { e.preventDefault(); readFile(file); }
    }
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  });

  /** 返回输入页但未改内容时复用已有结果。主动“重新整理”才再次消耗模型调用。 */
  function revise() {
    const sourceKey = JSON.stringify([title.trim(), raw.trim()]);
    if (stage === "input" && draft && lastSource.current === sourceKey && draft.mode === "ai") {
      setError("");
      setStage("compare");
      return;
    }
    void run("revise", async signal => {
      const result = await previewJob(title.trim(), raw.trim(), signal);
      if (signal.aborted) return;
      lastSource.current = sourceKey;
      generated.current = result.revised_text;
      versions.current = {};
      setPicked([]);
      setDraft(result);
      setStage("compare");
    });
  }

  /** 从对比页进入校准。编辑过的文案先在本地重新检查，避免已删掉的条件继续生效。 */
  function selectVersion(keepOriginal: boolean) {
    if (!draft) return;
    const previous = keepOriginal ? versions.current.original : versions.current.revision;
    const chosen = keepOriginal ? source : draft.revised_text;
    const enter = (items: Option[]) => {
      setOriginal(keepOriginal);
      setChosenTitle(previous?.title ?? (title.trim() || (keepOriginal ? source.split("\n")[0].slice(0, 120) : draft.title)));
      setOptions(items);
      setError("");
      setStage("conditions");
    };
    if (previous?.text === chosen) return enter(previous.options);
    if (keepOriginal || chosen === generated.current) return enter(draftOptions(draft.options, keepOriginal, picked));
    void run("check", async signal => {
      const edited = await checkEditedDraft(title.trim(), source, draft, signal);
      if (!signal.aborted) enter(draftOptions(draft.options, false, picked, edited));
    });
  }

  /** 将用户的选择按版本记住。再次对比时，建议标签反映当前校准状态。 */
  function back() {
    setError("");
    if (stage === "conditions") {
      const key = original ? "original" : "revision";
      versions.current[key] = { text: original ? source : revised, title: chosenTitle, options };
      if (!original) setPicked(options.filter(o => o.suggested && o.level !== "off").map(o => o.label));
      setStage("compare");
    } else {
      setStage("input");
    }
  }

  /** 对比页单选某个建议时，同步更新已经缓存的整理稿条件，不触碰原文。 */
  function toggleSuggestion(label: string) {
    const enabled = !picked.includes(label);
    setPicked(enabled ? [...picked, label] : picked.filter(name => name !== label));
    const state = versions.current.revision;
    if (state) state.options = state.options.map(o => o.label === label ? { ...o, level: enabled ? "preferred" : "off" } : o);
  }

  function save() {
    void run("save", async () => {
      if (stage === "input") {
        const result = await uploadJob(source, title.trim() || undefined);
        onSaved(result.job_id, false);
        return;
      }
      const criteria = confirmedCriteria(options);
      if (existing) {
        const result = await updateCriteria(existing.job_id, criteria);
        onSaved(result.job_id, true);
      } else if (draft) {
        const result = await confirmJob({
          title: chosenTitle.trim(), jd_text: source, version: original ? "original" : draft.mode,
          revised_text: original ? "" : draft.revised_text.trim(), profile: draft.profile, criteria,
        });
        onSaved(result.job_id, true);
      }
    });
  }

  const revised = draft?.revised_text || "";
  const proposals = draft?.options.filter(o => o.suggested) || [];
  const bodyLabel = attachment ? "核对识别文字" : "岗位描述";
  const image = attachment && !/\.pdf$/i.test(attachment.file.name);
  const versionLabel = original ? "原文" : ai ? "AI 整理稿" : "排版稿";
  const disabled = !!pending;
  return <Modal open title={editing ? "校准岗位条件" : "新建岗位"} onClose={close}
    maxWidthClass={stage === "input" && !image ? "max-w-2xl" : "max-w-4xl"}>
    <div ref={root} tabIndex={-1} className={s.body}>
      {!editing && <ol className={s.steps} aria-label="创建进度">
        {(["填写岗位", "对比版本", "校准条件"]).map((name, i) => {
          const current = ["input", "compare", "conditions"].indexOf(stage);
          return <li key={name} aria-current={current === i ? "step" : undefined}>
            <span>{i < current ? <Icon name="check" size={14} /> : i+1}</span>{name}
          </li>;
        })}
      </ol>}
      {stage === "input" && <>
        <label className={s.label}>岗位名称 <small>可选</small>
          <input className="field" data-initial-focus maxLength={120} placeholder="例如 Python 软件开发工程师"
            disabled={disabled} value={title} onChange={e => { changed.current = true; setTitle(e.target.value); }} />
        </label>
        <input hidden type="file" ref={input} accept=".pdf,.png,.jpg,.jpeg"
          onChange={e => { readFile(e.target.files?.[0]); e.target.value = ""; }} />
        <button type="button" className={s.drop} data-drag={drag} disabled={disabled}
          onClick={() => input.current?.click()} onDragOver={e => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)} onDrop={e => {
            e.preventDefault(); setDrag(false);
            if (e.dataTransfer.files.length !== 1) return setError("一次请只拖入一个岗位文件。");
            readFile(e.dataTransfer.files[0]);
          }}>
          <Icon name="upload" size={22} />
          <span>{pending === "read" ? "正在本机识别文字…" : "上传 PDF 或截图，也可以拖入或粘贴截图"}
            <small>PDF 最多 10 页 · PNG / JPG · 10 MB 以内{raw.trim() ? " · 追加到下方文字末尾" : ""}</small>
          </span>
        </button>
        {attachment && <div className={s.attachment}>
          <a href={attachment.url} target="_blank" rel="noopener noreferrer" title="在新标签页打开原文件">{attachment.file.name} ↗</a>
          <small>{attachment.ocr.length ? "已使用文字识别，请核对技术名和优先级" : "已提取 " + attachment.pages + " 页文字"}</small>
        </div>}
        <div className={image ? s.pair : undefined}>
          {image && <a className={s.photo} target="_blank" rel="noopener noreferrer" href={attachment.url}>
            <img src={attachment.url} alt="上传的岗位截图，点击可放大核对" />
          </a>}
          <label className={s.label}>{bodyLabel}<small>{raw.length} / 20000</small>
            <textarea className="field" maxLength={20000} rows={image ? 7 : 6}
              placeholder="输入或粘贴岗位要求。只有岗位名称时，也可以先让 AI 整理。"
              disabled={disabled} value={raw} onChange={e => { changed.current = true; setRaw(e.target.value); }} />
          </label>
        </div>
        <p className={s.hint}>AI 整理只使用名称和文字，可对比后再选。直接创建会保存原文，稍后再解析。</p>
      </>}
      {stage === "compare" && draft && <>
        <div className={s.between}><h3>{ai ? "这两个版本，你想用哪一版？" : "模型暂时不可用，已保留原文"}</h3>
          <button disabled={disabled} className="text-action" onClick={revise}><Icon name="refresh" />{pending === "revise" ? "正在整理…" : "重新整理"}</button>
        </div>
        {!ai && <p className={s.hint}>右侧仅按本地规则排版。你可以修改、重试 AI，或继续使用原文。</p>}
        <div className={s.pair}>
          <section className={s.copy}><h4>原始内容</h4><p>{source}</p>
            <button className="btn" disabled={disabled} onClick={() => selectVersion(true)}>保留原文</button></section>
          <section className={s.copy} data-revised>
            <h4><Icon name="spark" />{ai ? "AI 整理稿" : "本地排版稿"}<small>可编辑</small></h4>
            <textarea aria-label="修改整理稿" value={revised} disabled={disabled} maxLength={20000}
              onChange={e => setDraft({ ...draft, revised_text: e.target.value })} />
            <button className="btn-solid" disabled={!revised.trim() || disabled} onClick={() => selectVersion(false)}>
              {pending === "check" ? "正在核对条件…" : ai ? "采用 AI 整理稿" : "采用排版稿"}<Icon name="arrow" />
            </button>
          </section>
        </div>
        {!!proposals.length && <div className={s.suggestions}><b>可以补充的条件</b>
          {proposals.map(p => <button key={p.label} type="button" disabled={disabled}
            title={p.reason} aria-pressed={picked.includes(p.label)} onClick={() => toggleSuggestion(p.label)}>
            <Icon name={picked.includes(p.label) ? "check" : "plus"} size={14} />{p.label}
          </button>)}
          <small>点选后加入整理稿，先列为加分项，下一步可调整。保留原文会忽略这些建议。</small>
        </div>}
      </>}
      {stage === "conditions" && <>
        {editing ? <div><h3>{title || "未命名岗位"}</h3><p className={s.hint}>保存后只影响新匹配，已生成的名单保持不变。</p></div> :
          <label className={s.label}>确认岗位名称 <small>当前使用{versionLabel}</small>
            <input className="field" value={chosenTitle} onChange={e => setChosenTitle(e.target.value)} disabled={disabled} maxLength={120} />
          </label>}
        <JobConditions options={options} initial={draft?.options} disabled={disabled} onChange={items => { changed.current = true; setOptions(items); }} />
      </>}
      <footer className={s.foot}>
        {error && <p role="alert">{error}</p>}
        <div className={s.between}>
          {pending && pending !== "save" ? <button className="text-action" onClick={stop}>取消{pending === "read" ? "识别" : pending === "check" ? "核对" : "整理"}</button> :
            stage !== "input" && !editing ? <button className="text-action" disabled={disabled}
              onClick={back}>
              <Icon name="back" />{stage === "conditions" ? "返回对比" : "修改原文"}</button> : <span />}
          {stage === "input" && <div className={s.actions}>
            <button className="btn" disabled={disabled || !hasContent} onClick={save}>{pending === "save" ? "正在保存…" : "用原文创建"}</button>
            <LoadingButton onClick={revise} loading={pending === "revise"} disabled={disabled || !hasContent}>
              {!disabled && <Icon name="spark" />}{pending === "revise" ? "AI 正在整理…" : "AI 整理并对比"}
            </LoadingButton>
          </div>}
          {stage === "compare" && <small>选择后还可以调整条件，当前尚未保存。</small>}
          {stage === "conditions" && <LoadingButton loading={pending === "save"}
            disabled={!editing && !chosenTitle.trim()} onClick={save}>{editing ? "保存条件" : "确认创建岗位"}</LoadingButton>}
        </div>
      </footer>
    </div>
  </Modal>;
}
