"""独立评估器：审查输出契约、全池排序、原文引用与人工证据复核。"""

import math
from typing import Any

from evaluation.metrics import parsing_metrics, ranking_metrics, safe_mean, stable_hash
from evaluation.models import ClaimReview, EvalCase, Prediction


# 与当前业务 Rubric 一致；评估器发现矛盾但不静默修改生产评分。
DIMENSION_LIMITS = {
    "technical_skills": 30, "project_relevance": 20, "experience": 15,
    "education": 10, "domain_relevance": 10, "communication": 5,
}


def prediction_hash(case: EvalCase, prediction: Prediction) -> str:
    """绑定公开输入和业务输出；回放时不因机器耗时不同而使人工复核失效。"""
    excluded = {"duration_seconds", "input_tokens", "output_tokens", "cost", "metadata"}
    output = prediction.model_dump(exclude=excluded)
    output["ranking_explanation"] = prediction.metadata.get("ranking_explanation", "")
    return stable_hash({"input": case.public_input().model_dump(), "output": output})


def contract_issues(case: EvalCase, prediction: Prediction) -> list[str]:
    """验证身份、列表、评分算术和审核状态；不以可解析 JSON 代替业务约束。"""
    issues = []
    ids = {candidate.candidate_id for candidate in case.candidates}
    for name in ["ranked_ids", "shortlist", "prescreened_ids", "selected_candidate_ids"]:
        values = getattr(prediction, name)
        if len(values) != len(set(values)) or not set(values) <= ids:
            issues.append(f"{name}: 包含重复或未知候选人")
    if len(prediction.ranked_ids) > case.k:
        issues.append("ranked_ids: 返回人数超过 k")
    if not set(prediction.shortlist) <= set(prediction.ranked_ids):
        issues.append("shortlist: 推荐名单不是本轮排名的子集")
    if prediction.prescreened_ids and not set(prediction.ranked_ids) <= set(prediction.prescreened_ids):
        issues.append("ranked_ids: 排名包含未召回候选人")
    if not set(prediction.candidate_profiles) <= ids or not set(prediction.retrieved_evidence) <= ids:
        issues.append("画像或证据属于其他候选人")
    match_ids = [match.get("candidate_id") for match in prediction.matches]
    if len(match_ids) != len(set(match_ids)) or not set(match_ids) <= ids:
        issues.append("matches: 包含重复或未知候选人")
    # 基线没有维度分，故不要求伪造七维评分；模型评分则必须自洽。
    rubric = (prediction.jd_profile or case.jd_profile or {}).get("rubric", {})
    limits = {key: rubric.get(key, {}).get("max_score", value) for key, value in DIMENSION_LIMITS.items()}
    for match in prediction.matches:
        cid = match.get("candidate_id", "unknown")
        score = match.get("total_score")
        dimensions = match.get("dimension_scores")
        if not isinstance(score, (int, float)) or isinstance(score, bool) or not math.isfinite(score) or not 0 <= score <= 100:
            issues.append(f"{cid}: 总分超出 0–100 或缺失")
            continue
        if not isinstance(dimensions, dict):
            issues.append(f"{cid}: 缺少维度分")
            continue
        values = []
        for key, upper in {**limits, "risk_penalty": 0}.items():
            value = dimensions.get(key)
            lower = -10 if key == "risk_penalty" else 0
            if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value) or not lower <= value <= upper:
                issues.append(f"{cid}: {key} 越界或缺失")
            else:
                values.append(value)
        formula = match.get("score_formula", "legacy_raw_sum")
        if formula not in {"legacy_raw_sum", "normalized_positive_v1"}:
            issues.append(f"{cid}: 未知评分公式")
        if len(values) == 7:
            expected_total = sum(values)
            if formula == "normalized_positive_v1":
                # 独立计算而非调用生产 scoring 函数，避免两边共享同一个算术错误。
                positive_max = sum(limits.values())
                expected_total = max(0, min(100, sum(dimensions[key] for key in limits) / positive_max * 100 + dimensions["risk_penalty"]))
                if match.get("positive_score_max") != positive_max:
                    issues.append(f"{cid}: 归一化分母与 Rubric 不一致")
            if not math.isclose(expected_total, score, abs_tol=0.11):
                issues.append(f"{cid}: 总分与维度之和或已声明公式不一致")
        expected = "Strong Match" if score >= 80 else "Medium Match" if score >= 65 else "Weak Match" if score >= 50 else "Not Recommended"
        if match.get("recommendation") != expected:
            issues.append(f"{cid}: 推荐等级与分数不一致")
    if prediction.scope == "workflow" and prediction.status == "completed":
        if prediction.human_review_status not in {"approved", "modified"}:
            issues.append("completed: 缺少人工确认")
        if prediction.persisted is not True:
            issues.append("completed: 未验证保存后的状态")
    return issues


def extract_claims(prediction: Prediction) -> list[dict]:
    """将优势、风险、总结和证据断言去重后导出；不让模型给自己自动判真。"""
    claims: dict[tuple[str, str], dict] = {}
    for match in prediction.matches:
        cid = str(match.get("candidate_id", "unknown"))
        items = []
        for field in ("strengths", "risks"):
            items.extend((field, text) for text in match.get(field, []) if isinstance(text, str))
        if match.get("summary"):
            items.append(("summary", match["summary"]))
        items.extend(("evidence", ev.get("claim", "")) for ev in match.get("evidence", []) if isinstance(ev, dict))
        for field, raw in items:
            text = " ".join(str(raw).split())
            if text:
                key = (cid, text)
                claims.setdefault(key, {"candidate_id": cid, "text": text, "fields": [], "claim_id": stable_hash(key)[:20]})
                if field not in claims[key]["fields"]:
                    claims[key]["fields"].append(field)
    explanation = str(prediction.metadata.get("ranking_explanation") or "").strip()
    if explanation:
        key = ("__ranking__", explanation)
        claims[key] = {"candidate_id": "__ranking__", "text": explanation, "fields": ["ranking_explanation"], "claim_id": stable_hash(key)[:20]}
    return list(claims.values())


def citation_checks(case: EvalCase, prediction: Prediction) -> list[dict]:
    """逐条检查引用是否能在本人的简历里找到，保留与结论的关联供评测页对照。"""
    resumes = {candidate.candidate_id: " ".join(candidate.resume_text.split()) for candidate in case.candidates}
    citations = []
    for match in prediction.matches:
        cid = match.get("candidate_id")
        for evidence in match.get("evidence", []):
            # 格式损坏的引用仍计入分母，不能因为无法展示就把它排除。
            entry = evidence if isinstance(evidence, dict) else {}
            text = " ".join(str(entry.get("text", "")).split())
            source_cid = (entry.get("metadata") or {}).get("candidate_id", cid)
            claim = " ".join(str(entry.get("claim", "")).split())
            citations.append({
                "candidate_id": cid, "claim_id": stable_hash((cid, claim))[:20] if claim else None,
                "text": text, "valid": bool(text and cid in resumes and text in resumes[cid] and source_cid == cid),
            })
    return citations


def minimum_support(case: EvalCase) -> float:
    """发布页和实际验收使用同一个门槛，案例可以覆盖项目的默认值。"""
    threshold = case.acceptance.min_faithfulness
    return threshold if threshold is not None else .95


def evidence_metrics(case: EvalCase, prediction: Prediction, reviews: list[ClaimReview]) -> tuple[dict, list[dict]]:
    """引用归属与语义支持分开报告，复核来源显式区分 AI 与人工。"""
    citations = [item["valid"] for item in citation_checks(case, prediction)]
    claims = extract_claims(prediction)
    digest = prediction_hash(case, prediction)
    review_map = {(review.candidate_id, review.claim_id): review for review in reviews}
    queued, verdicts, critical_unsupported = [], [], 0
    for claim in claims:
        review = review_map.get((claim["candidate_id"], claim["claim_id"]))
        if review and review.prediction_hash != digest:
            raise ValueError("人工复核绑定的预测哈希不一致")
        if review and review.text and review.text != claim["text"]:
            raise ValueError("复核文本与实际断言不一致")
        verdict = review.verdict if review else None
        verdicts.append(verdict)
        critical_unsupported += bool(review and review.critical and verdict == "unsupported")
        queued.append({
            "case_id": case.case_id, "repetition": prediction.repetition,
            "prediction_hash": digest, **claim,
            "verdict": verdict, "reviewer": review.reviewer if review else "",
            "reason": review.reason if review else "", "critical": review.critical if review else False,
            "reviewer_type": review.reviewer_type if review else "unspecified",
            "reviewer_model": review.reviewer_model if review else "",
            "rubric_version": review.rubric_version if review else "",
            "source_excerpts": review.source_excerpts if review else [],
            "issue_type": review.issue_type if review else "",
        })
    supported = verdicts.count("supported")
    applicable = supported + verdicts.count("unsupported")
    reviewed_count = sum(verdict is not None for verdict in verdicts)
    retrieval_hits, consumed_hits = [], []
    for fact in case.gold_evidence:
        raw_texts = [" ".join(str(ev.get("text", "")).split()) for ev in prediction.retrieved_evidence.get(fact.candidate_id, [])]
        # 与当前 Match prompt 的前三条、260 字截断对应；这是显式声明的输入估计。
        consumed = [" ".join(str(ev.get("text", ""))[:260].rstrip().split()) for ev in prediction.retrieved_evidence.get(fact.candidate_id, [])[:3]]
        gold_text = " ".join(fact.text.split())
        retrieval_hits.append(any(gold_text in text for text in raw_texts))
        consumed_hits.append(any(gold_text in text for text in consumed))
    fully_reviewed = bool(claims) and reviewed_count == len(claims)
    source_counts = {kind: sum(item["verdict"] is not None and item["reviewer_type"] == kind for item in queued)
                     for kind in ["human", "ai", "unspecified"]}
    source_kinds = [kind for kind, count in source_counts.items() if count]
    method = "unreviewed" if not source_kinds else source_kinds[0] if len(source_kinds) == 1 else "mixed"
    return {
        "citation_count": len(citations), "citation_source_validity": safe_mean(citations),
        "claim_count": len(claims), "reviewed_claims": reviewed_count,
        "review_coverage": reviewed_count / len(claims) if claims else None,
        "reviewed_claim_support_rate": supported / applicable if applicable else None,
        "faithfulness": supported / applicable if fully_reviewed and applicable else None,
        "assessment_method": method, "reviewer_counts": source_counts,
        "supported_claims": supported, "unsupported_claims": verdicts.count("unsupported"),
        "not_applicable_claims": verdicts.count("not_applicable"),
        "human_faithfulness": supported / applicable if fully_reviewed and applicable and method == "human" else None,
        "critical_unsupported": critical_unsupported,
        "gold_evidence_count": len(case.gold_evidence),
        "gold_span_recall": safe_mean(retrieval_hits) if prediction.metadata.get("retrieval_observed") else None,
        "consumed_gold_span_recall_estimate": safe_mean(consumed_hits) if prediction.metadata.get("retrieval_observed") else None,
    }, queued


def evaluate_prediction(case: EvalCase, prediction: Prediction, aliases: dict, reviews: list[ClaimReview]) -> tuple[dict, list[dict]]:
    """单案例评测；未知质量为 None，已知执行/契约失败始终计入分母。"""
    issues = contract_issues(case, prediction)
    grades = {cid: label.grade for cid, label in case.labels.items()}
    try:
        ranking = ranking_metrics(prediction.ranked_ids, grades, case.k)
    except ValueError:
        # 非法排名算失败的空输出，不能因为无法计算而从汇总中消失。
        ranking = ranking_metrics([], grades, case.k)
    suitable = {cid for cid, grade in grades.items() if grade >= 2}
    prescreen_observed = prediction.metadata.get("prescreening_observed", False)
    ranking["prescreen_recall"] = len(set(prediction.prescreened_ids) & suitable) / len(suitable) if suitable and prescreen_observed else None
    valid_shortlist = set(prediction.shortlist) & grades.keys()
    ranking["shortlist_precision"] = len(valid_shortlist & suitable) / len(valid_shortlist) if valid_shortlist else None
    ranking["shortlist_recall"] = len(valid_shortlist & suitable) / len(suitable) if suitable else None
    ranking["correct_abstention"] = not prediction.shortlist if not suitable else None
    evidence, queue = evidence_metrics(case, prediction, reviews)
    parsing = {}
    if prediction.profiles_parsed:
        if case.gold_jd_fields:
            parsing["jd"] = parsing_metrics(prediction.jd_profile or {}, case.gold_jd_fields, aliases)
        for cid, gold in case.gold_candidate_fields.items():
            parsing[cid] = parsing_metrics(prediction.candidate_profiles.get(cid, {}), gold, aliases)
    execution_ok = prediction.status in {"stage_completed", "pending_review", "completed"} and not prediction.errors
    gates: list[bool | None] = [execution_ok, not issues]
    acceptance = case.acceptance
    if not suitable:
        gates.append(not prediction.shortlist)
    else:
        # 质量关注系统实际建议面试的人，不能用前五名中高分者掩盖全部拒荐。
        gates.append(bool(prediction.shortlist))
        if acceptance.min_precision is None and acceptance.min_recall is None and not acceptance.required_candidate_ids:
            # 标注了相关度但没写验收标准，不等于已经通过任务质量验收。
            gates.append(None)
    if acceptance.min_precision is not None:
        precision = ranking["shortlist_precision"] if ranking["under_supply"] else ranking["precision_at_k"]
        gates.append(precision >= acceptance.min_precision if precision is not None else not suitable and not prediction.shortlist)
    if acceptance.min_recall is not None:
        gates.append(ranking["shortlist_recall"] >= acceptance.min_recall if suitable else not prediction.shortlist)
    gates.append(set(acceptance.required_candidate_ids) <= set(prediction.shortlist))
    if acceptance.min_faithfulness is not None or evidence["claim_count"]:
        value = evidence["faithfulness"]
        gates.append(value >= minimum_support(case) if value is not None else None)
    if evidence["citation_count"]:
        gates.append(evidence["citation_source_validity"] == 1)
    gates.append(evidence["critical_unsupported"] == 0)
    quality_pass = False if False in gates else None if None in gates else True
    # 人工审核和持久化只有真实工作流/回放结果才适用，不能给阶段基线捏造交付率。
    delivered = None
    if prediction.scope == "workflow":
        approved = prediction.human_review_status in {"approved", "modified"}
        delivered = bool(prediction.status == "completed" and prediction.persisted is True and (approved or not acceptance.require_human_approval))
        delivered = False if not delivered or quality_pass is False else None if quality_pass is None else True
    source_counts = {"llm": 0, "rule_fallback": 0, "unknown": 0}
    for match in prediction.matches:
        source = match.get("output_source", "unknown")
        source_counts[source if source in source_counts else "unknown"] += 1
    return {
        "case_id": case.case_id, "job_id": case.job_id, "family": case.family,
        "split": case.split, "k": case.k, "repetition": prediction.repetition,
        "execution_ok": execution_ok, "contract_issues": issues,
        "quality_pass": quality_pass, "task_delivered": delivered,
        "artifact_ready": execution_ok and not issues,
        "ranking": ranking, "parsing": parsing, "evidence": evidence,
        "output_sources": source_counts,
        "fallback_rate": source_counts["rule_fallback"] / len(prediction.matches) if prediction.matches else None,
        "duration_seconds": prediction.duration_seconds,
        "input_tokens": prediction.input_tokens, "output_tokens": prediction.output_tokens, "cost": prediction.cost,
        "prediction_hash": prediction_hash(case, prediction),
        "prediction": prediction.model_dump(),
    }, queue
