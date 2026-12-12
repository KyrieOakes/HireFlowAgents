// 把页面编辑状态整理成正式提交的字段。便于在无浏览器环境下检查关键规则。
import type { Criterion, Option, Priority, ScreenPlan } from "../types/selection";
import type { JDProfile } from "../types/index";

/** 不传未采用的建议，防止下游把候选技能误认为岗位条件。 */
export function confirmedCriteria(options: Option[]): Criterion[] {
  return options.flatMap(({ label, level }) => level === "off" ? [] : [{ label: label.trim(), level }]);
}

/** 老岗位可能将同一个技能同时列为必备与加分，展示时只保留一份。 */
export function profileOptions(profile: JDProfile): Option[] {
  const items = new Map<string, Option>();
  const add = (values: string[] = [], level: Priority) => {
    for (const raw of values) {
      const label = raw.trim();
      if (label && !items.has(label.toLowerCase())) items.set(label.toLowerCase(), { label, level });
    }
  };
  add(profile.interview_checks, "interview");
  add(profile.required_skills, "required");
  add(profile.preferred_skills, "preferred");
  return Array.from(items.values());
}

/** 人工补看会占用本轮名额。弹窗里先展示受影响的人，提交时仍由服务端验证。 */
export function selectionFor(plan: Pick<ScreenPlan, "budget" | "recommended" | "one_per_resume" | "duplicate_groups">, pinned: string[]) {
  const fixed = new Set(pinned);
  // 同组换人时，优先让同一份正文的另一条记录让出名额，其余人员不变。
  if (plan.one_per_resume) {
    for (const group of plan.duplicate_groups || []) {
      if (group.some(id => fixed.has(id))) group.forEach(id => fixed.add(id));
    }
  }
  return new Set([...pinned, ...plan.recommended.filter(id => !fixed.has(id))].slice(0, plan.budget));
}

/** 有输入时不允许静默覆盖。保留已有的段落边界，方便核对截图与文字。 */
export function appendSource(existing: string, imported: string): string {
  return [existing.trim(), imported.trim()].filter(Boolean).join("\n\n");
}

/** 合并原始建议和手改结果。原文分支隔离所有新增建议，主动点选才作为加分项。 */
export function draftOptions(original: Option[], keepOriginal: boolean, picked: string[], edited?: Option[]): Option[] {
  if (keepOriginal) return original.filter(option => !option.suggested);
  const merged = new Map<string, Option>();
  for (const item of [...original, ...(edited || [])]) merged.set(item.label.toLowerCase(), item);
  return Array.from(merged.values()).map<Option>(item => item.suggested && picked.includes(item.label)
    ? { ...item, level: "preferred" } : item).slice(0, 40);
}

/** 将手动确认的筛选条件加入可复制的岗位说明，面试备注只留在内部使用。 */
export function descriptionForCopy(text: string, profile?: JDProfile | null): string {
  if (!profile?.calibration?.confirmed) return text;
  const required = profile.required_skills?.join("、");
  const preferred = profile.preferred_skills?.join("、");
  const groups = [required && "必备条件：" + required, preferred && "加分项：" + preferred].filter(Boolean);
  return groups.length ? text.trim() + "\n\n" + groups.join("\n") : text;
}
