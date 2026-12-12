// 用合成样本逐份核对初筛结果。保留岗位原文、简历原文和单独提供的画像。
import { useMemo, useState } from "react";
import { Icon } from "@/components/Workspace";
import type { EvaluationCase } from "@/types/evaluation";
import { caseStats, percent } from "@/utils/evaluation";
import s from "@/styles/evaluation.module.css";

const GRADES = ["不符合要求", "部分匹配", "达到面试要求", "优先面试"];

/** 对每个场景用人数解释初筛损失、错误推荐和前五名指标的上限。 */
function Scene({ item }: { item: EvaluationCase }) {
  const { qualified, kept, missed, pool } = caseStats(item);
  const { baseline, k } = item;
  return <div className={s.insight}>
    <strong>{item.title}</strong>
    <p>{item.candidates.length} 份简历，关键词初筛留下 {pool} 份。
      {qualified ? `预设合格 ${qualified} 人，留下 ${kept} 人，召回率 ${percent(baseline.prescreen_recall)}。` : "没有预设合格者，召回率不适用。"}
      {missed.length > 0 && `漏掉的 ${missed.length} 人不会进入下一轮打分。`}
      {!qualified && baseline.shortlist_count != null && `本应不推荐，实际推荐 ${baseline.shortlist_count} 人。`}
      {qualified > 0 && qualified < k && !missed.length && `合格者不足 ${k} 人，前 ${k} 名合格占比最高只有 ${percent(qualified / k)}，应再看实际推荐名单。`}
    </p>
  </div>;
}

/** 从总览进入时自动定位漏掉的合格样本。切换分组会同时清空搜索和之前的选中项。 */
export default function Dataset({ cases, initialCase, initialMissed }: {
  cases: EvaluationCase[]; initialCase: string; initialMissed: boolean;
}) {
  const [query, setQuery] = useState("");
  const [caseId, setCaseId] = useState(initialCase);
  const [missedOnly, setMissedOnly] = useState(initialMissed);
  const [key, setKey] = useState("");
  const scene = cases.find(item => item.case_id === caseId);
  const all = useMemo(() => cases.flatMap(item => item.candidates.map(candidate =>
    ({ item, candidate, id: `${item.case_id}:${candidate.candidate_id}` }))), [cases]);
  const visible = all.filter(({ item, candidate }) => {
    if (scene && item.case_id !== scene.case_id) return false;
    if (missedOnly && (candidate.grade < 2 || candidate.recalled)) return false;
    const text = [candidate.candidate_id, candidate.profile?.name, candidate.resume_text, ...(candidate.profile?.skills || [])];
    return text.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  });
  const selected = visible.find(entry => entry.id === key) || visible[0];
  const person = selected?.candidate;
  const years = person?.profile?.estimated_years_of_experience;
  // 初筛只比较技能标签的小写值，正文里出现的词不一定算命中。
  const required = selected?.item.jd_profile?.required_skills || [];
  const skills = new Set(person?.profile?.skills?.map(skill => skill.toLowerCase()));
  const hits = required.filter(skill => skills.has(skill.toLowerCase()));

  /** 切换场景后回到该组的第一条资料。 */
  function choose(next: string) {
    setCaseId(next); setMissedOnly(false); setQuery(""); setKey("");
  }

  return <>
    <div className={s.chips} role="group" aria-label="按评测场景筛选资料">
      <button aria-pressed={!scene} onClick={() => choose("all")}>全部场景 <span>{all.length}</span></button>
      {cases.map(item => <button key={item.case_id} aria-pressed={caseId === item.case_id} onClick={() => choose(item.case_id)}>
        {item.title} <span>{item.candidates.length}</span>
      </button>)}
    </div>
    {scene && <Scene item={scene} />}
    <div className={s.tools}>
      <label className={s.search}><Icon name="search" size={16} />
        <input aria-label="搜索数据集资料" placeholder="搜索当前场景的编号、技能或简历原文" value={query}
          onChange={event => { setKey(""); setQuery(event.target.value); }} />
      </label>
      <label className={s.check}><input type="checkbox" checked={missedOnly}
        onChange={event => { setKey(""); setMissedOnly(event.target.checked); }} />只看初筛漏掉的合格者</label>
      <span className={s.note} role="status">显示 {visible.length} 份</span>
    </div>
    <section className={s.results}>
      {!selected ? <div className={s.empty}>没有匹配的资料 <button className="text-action" onClick={() => choose("all")}>清空筛选</button></div> :
        <div className={s.browser}>
          <div className={s.candidateList} role="group" aria-label="候选人资料列表" key={`${caseId}-${query}-${missedOnly}`}>
            {visible.map(({ item, candidate, id }) => <button key={id} aria-pressed={selected.id === id} onClick={() => setKey(id)}>
              <b>{candidate.candidate_id}</b><span>{item.title}</span>
              <small>{candidate.grade >= 2 ? "预设合格" : "预设未达标"} · {candidate.recalled ? "进入下一轮" : "未进入下一轮"}</small>
            </button>)}
          </div>
          <article className={s.detail} key={selected.id}>
            <div className={s.split}>
              <h2>{person.profile?.name || person.candidate_id}</h2>
              <span className={person.recalled ? s.good : s.warn}>{person.recalled ? "进入下一轮" : "未进入下一轮"}</span>
            </div>
            <p className={s.note}>{selected.item.title} · 预设 {person.grade} 级 · {GRADES[person.grade]}</p>
            {person.grade >= 2 && !person.recalled && <p className={s.notice}>初筛只对照技能标签。{required.length > 0 && <>岗位要求 {required.length} 项，按名称匹配命中 {hits.length} 项。</>}简历正文中的相关经历没有参与这一步。</p>}
            <div className={s.sourcePair}>
              <div><h3>岗位要求</h3><pre className={s.source}>{selected.item.jd_text}</pre></div>
              <div><h3>简历原文</h3><pre className={s.source}>{person.resume_text}</pre></div>
            </div>
            <h3>初筛用到的候选人画像</h3>
            <div className={s.skills}>{person.profile?.skills?.map(skill => <span key={skill}>{skill}</span>) || "未提供技能"}</div>
            <p className={s.note}>画像估算经验 {years == null ? "未提供" : `${years} 年`} · 教育记录 {person.profile?.education?.length ?? 0} 条</p>
            <p className={s.note}>预设等级用于验证评测方法，未经招聘专家确认。画像中的估算值仍需回到简历核实。</p>
          </article>
        </div>}
    </section>
  </>;
}
