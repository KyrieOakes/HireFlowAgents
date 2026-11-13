"""评分契约回归：验证归一化、风险顺序、范围、定级边界和独立审计。"""

import pytest

from app.services.scoring import calculate_total_score, normalize_match_result, recommendation_for_score
from app.schemas.match_schema import DimensionScores


def dimensions():
    """固定参考输入：正向79分，风险扣4分，对应百分制总分83.8。"""
    return dict(technical_skills=28, project_relevance=18, experience=12,
                education=8, domain_relevance=9, communication=4, risk_penalty=-4)


def test_code_calculates_total_and_keeps_model_reference():
    """模型自报85分保留供审计，对外总分由算术契约重算。"""
    result = normalize_match_result({"output_source": "llm", "total_score": 85,
                                     "dimension_scores": dimensions(), "recommendation": "Not Recommended"})
    assert result["model_total_score"] == 85
    assert result["total_score"] == 83.8
    assert result["recommendation"] == "Strong Match"
    assert result["positive_score_max"] == 90


def test_perfect_score_risk_order_and_floor():
    """风险分在归一化后扣除；90原始满分扣10后应为90而非88.9。"""
    maximum = dict(technical_skills=30, project_relevance=20, experience=15,
                   education=10, domain_relevance=10, communication=5, risk_penalty=0)
    assert calculate_total_score(maximum) == 100
    maximum["risk_penalty"] = -10
    assert calculate_total_score(maximum) == 90
    assert calculate_total_score({key: 0 if key != "risk_penalty" else -10 for key in maximum}) == 0


@pytest.mark.parametrize("key,value", [("technical_skills", 31), ("experience", -1),
                                      ("risk_penalty", 1), ("risk_penalty", -11),
                                      ("education", float("nan")), ("communication", True)])
def test_invalid_dimensions_rejected(key, value):
    """不夹取非法维度分，避免把损坏输出悄悄伪装成有效评分。"""
    values = dimensions()
    values[key] = value
    with pytest.raises(ValueError):
        calculate_total_score(values)


@pytest.mark.parametrize("score,expected", [(49.9, "Not Recommended"), (50, "Weak Match"),
                                           (64.9, "Weak Match"), (65, "Medium Match"),
                                           (79.9, "Medium Match"), (80, "Strong Match")])
def test_recommendation_boundaries(score, expected):
    """确保边界等级由代码决定，避免大模型自行越过阈值。"""
    assert recommendation_for_score(score) == expected


def test_schema_rejects_out_of_range_dimension():
    """模型结构化输出阶段也拦截越界维度。"""
    with pytest.raises(ValueError):
        DimensionScores(**{**dimensions(), "technical_skills": 99})
