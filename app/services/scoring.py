"""评分契约 v1：正向满分 90 归一化到 100，再扣除 0–10 分风险，由代码定级。"""

import math
from typing import Any


SCORE_FORMULA = "normalized_positive_v1"
DIMENSION_MAXIMA = {"technical_skills": 30, "project_relevance": 20, "experience": 15,
                   "education": 10, "domain_relevance": 10, "communication": 5}


def calculate_total_score(dimensions: dict[str, Any]) -> float:
    """输入合法维度分；正向除以 90 转百分制，风险扣分在归一化之后应用。"""
    for key, maximum in {**DIMENSION_MAXIMA, "risk_penalty": 0}.items():
        value = dimensions.get(key)
        minimum = -10 if key == "risk_penalty" else 0
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not minimum <= value <= maximum:
            raise ValueError(f"评分维度 {key} 缺失、非有限数值或超出允许范围")
    positive = sum(dimensions[key] for key in DIMENSION_MAXIMA)
    return round(max(0.0, min(100.0, positive / sum(DIMENSION_MAXIMA.values()) * 100 + dimensions["risk_penalty"])), 1)


def recommendation_for_score(score: float) -> str:
    """使用现有业务阈值统一生成等级；等级只是面试建议，保留人工审核。"""
    if score >= 80:
        return "Strong Match"
    if score >= 65:
        return "Medium Match"
    if score >= 50:
        return "Weak Match"
    return "Not Recommended"


def normalize_match_result(result: dict[str, Any]) -> dict[str, Any]:
    """保留模型原始总分供审计，覆盖对外总分/等级并标记公式版本。"""
    normalized = dict(result)
    normalized["model_total_score"] = result.get("total_score") if result.get("output_source") == "llm" else None
    normalized["total_score"] = calculate_total_score(result["dimension_scores"])
    normalized["recommendation"] = recommendation_for_score(normalized["total_score"])
    normalized["score_formula"] = SCORE_FORMULA
    normalized["positive_score_max"] = sum(DIMENSION_MAXIMA.values())
    return normalized
