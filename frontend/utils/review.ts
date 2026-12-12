// 只用本次已评分的分项即时预览，不访问模型。服务端再次计算，结果相同才会进入新的人工审核。
import type { MatchResult } from "../types/index";
import type { OrderPriority, ReviewRule } from "../types/selection";

export const orderNames: Record<OrderPriority, string> = {
  total: "总分", project_relevance: "项目优先", technical_skills: "技术优先", experience: "经验优先",
};

/** 每组只留有评分的成员。原始姓名不同也不意味着一定是同一个人。 */
export function scoredGroups(groups: string[][] | undefined, results: MatchResult[]) {
  const available = new Set(results.map(row => row.candidate_id));
  return (groups || []).map(group => group.filter(id => available.has(id))).filter(group => group.length > 1);
}

/** 排序、暂缓、同文顺延、按人数截断，与服务端保持相同顺序。 */
export function previewOrder(
  results: MatchResult[], priorIds: string[], groups: string[][], rule: ReviewRule, limit: number,
) {
  const { priority, one_per_resume, excluded_ids } = rule;
  const score = (r: MatchResult) => priority === "total" ? r.total_score : r.dimension_scores?.[priority] ?? 0;
  const ordered = [...results].sort((a, b) => score(b) - score(a) || b.total_score - a.total_score);
  const declined = new Set(excluded_ids);
  const groupFor = new Map<string, number>();
  groups.forEach((g, i) => g.forEach(id => groupFor.set(id, i + 1)));
  const used = new Map<number, string>();
  const before = new Map(priorIds.map((id, i) => [id, i + 1]));
  const ids: string[] = [];
  let position = 0;
  const entries = ordered.map(row => {
    const id = row.candidate_id;
    const group = groupFor.get(id);
    const deferred = declined.has(id);
    const sameAs = one_per_resume && group && !deferred ? used.get(group) : undefined;
    // 截断前先编名次。第六名即便没有进入前五也要能看到位置，暂缓和同文让位的不占名次。
    const standing = !deferred && !sameAs ? ++position : undefined;
    if (standing && group) used.set(group, id);
    const rank = standing && (!limit || standing <= limit) ? standing : undefined;
    if (rank) ids.push(id);
    return { row, id, group, deferred, sameAs, oldRank: before.get(id), position: standing, rank };
  });
  const chosen = new Set(ids);
  const added = ids.filter(id => !before.has(id));
  const displaced = priorIds.filter(id => !chosen.has(id));
  // 截止线后的记录仍可点开核对，主动暂缓和同文记录排到最后，恢复后可重新进入。
  const category = (e: typeof entries[number]) => e.rank ? 0 : e.deferred || e.sameAs ? 2 : 1;
  entries.sort((a, b) => category(a) - category(b));
  // 分项优先时总分可能倒挂，不能给出容易误解的总分差。
  const firstOutside = entries[ids.length];
  const gap = priority === "total" && ids.length && firstOutside?.position
    ? Number((entries[ids.length - 1].row.total_score - firstOutside.row.total_score).toFixed(1)) : undefined;
  return {
    ids, entries, added, displaced, gap,
    changed: !!displaced.length || !!added.length || ids.some((v, i) => priorIds[i] !== v),
    suggested: entries.filter(e => e.rank && e.row.total_score >= 65).map(e => e.id),
  };
}
