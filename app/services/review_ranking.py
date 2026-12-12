"""人工复盘只改变已有评分的显示顺序和范围。评分、建议线和已确认的原任务都保持不变。"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ReviewOrder(BaseModel):
    """用户指定的排序偏好。预览编号只用来检查一致性，不能由客户端改分或直接指定顺序。"""

    model_config = ConfigDict(extra="forbid")
    priority: Literal["total", "technical_skills", "project_relevance", "experience"] = "total"
    limit: int = Field(ge=0)
    one_per_resume: bool = False
    excluded_ids: list[str] = Field(default_factory=list)
    draft_ids: list[str] | None = None
    expected_ids: list[str] = Field(min_length=1)
    source_status: Literal["pending_review", "completed"]


def order_scores(results: list[dict], groups: list[list[str]], request: ReviewOrder) -> list[dict]:
    """从整批已评分结果排序，再剔除本轮暂缓的人和相同正文的额外名额，最后截取人数。"""
    ids = {r["candidate_id"] for r in results}
    excluded = set(request.excluded_ids)
    if not ids or len(ids) != len(results) or not excluded <= ids or len(excluded) != len(request.excluded_ids):
        raise ValueError("候选人记录与本次评分不一致，请重新打开名单。")
    grouped = {cid: group[0] for group in groups for cid in group} if request.one_per_resume else {}

    def order_key(row: dict) -> tuple[float, float]:
        """优先看选定分项，同分仍按总分。两者都相同则沿用评分列表中的顺序。"""
        primary = row["total_score"]
        if request.priority != "total":
            primary = (row.get("dimension_scores") or {}).get(request.priority)
            if not isinstance(primary, (int, float)):
                raise ValueError("这轮缺少对应分项，请按总分查看。")
        return primary, row["total_score"]

    selected, occupied = [], set()
    for row in sorted(results, key=order_key, reverse=True):
        cid = row["candidate_id"]
        group = grouped.get(cid, cid)
        if cid in excluded or group in occupied:
            continue
        selected.append(row)
        occupied.add(group)
        if request.limit and len(selected) >= request.limit:
            break
    if not selected or [r["candidate_id"] for r in selected] != request.expected_ids:
        raise ValueError("名单与预览不一致，请重新核对。")
    return selected


def review_state(source: dict, thread_id: str, new_thread_id: str, request: ReviewOrder) -> dict:
    """生成独立的待确认版本。只保留核对所需的原分和证据，不复制整份简历，也不写回评分表。"""
    screening = source.get("screening") or {}
    if request.one_per_resume and screening.get("duplicate_groups") is None:
        raise ValueError("这轮没有可核对的正文记录，请关闭相同正文选项。")
    results = source.get("match_results") or []
    ranked = order_scores(results, screening.get("duplicate_groups") or [], request)
    previous = [p["candidate_id"] for p in source["ranking_results"]["ranked_candidates"]]
    if request.expected_ids == previous:
        raise ValueError("调整后人选和顺序均相同，无需重复生成。")
    old, current = set(previous), set(request.expected_ids)
    if request.draft_ids is not None and (not set(request.draft_ids) <= current or
                                          len(set(request.draft_ids)) != len(request.draft_ids)):
        raise ValueError("预选人员不在本次排名内，请重新核对。")
    scores = [r["total_score"] for r in ranked]
    priorities = {"total": "总分", "technical_skills": "技术技能", "project_relevance": "项目相关性", "experience": "工作经验"}
    ranking = {
        "ranked_candidates": ranked,
        "shortlist": [r["candidate_id"] for r in ranked if r["total_score"] >= 65],
        "explanation": f"复用本轮 {len(results)} 份评分，按{priorities[request.priority]}排序，未重新调用模型。",
        "summary": {
            "total_candidates": len(ranked), "evaluated_candidates": len(results), "returned_candidates": len(ranked),
            "strong_match": sum(n >= 80 for n in scores), "medium_match": sum(65 <= n < 80 for n in scores),
            "weak_match": sum(50 <= n < 65 for n in scores), "not_recommended": sum(n < 50 for n in scores),
        },
        "review": {
            "parent_thread_id": thread_id, "priority": request.priority, "one_per_resume": request.one_per_resume,
            "excluded_ids": request.excluded_ids, "draft_ids": request.draft_ids,
            "added": [cid for cid in request.expected_ids if cid not in old],
            "displaced": [cid for cid in previous if cid not in current],
        },
    }
    return {
        "progress_run_id": new_thread_id, "job_id": source["job_id"], "requested_limit": request.limit,
        "total_candidates": source.get("total_candidates", len(results)),
        "prescreened_count": source.get("prescreened_count", len(results)),
        "screening": screening, "match_results": results, "ranking_results": ranking,
        "evidence_agent_runs": source.get("evidence_agent_runs", []),
        "selected_candidate_ids": [], "human_review_status": "", "errors": [],
    }
