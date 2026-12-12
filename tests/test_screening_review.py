"""固定名额、别名、人工补看、模型建议与工作流恢复的回归检查。"""

import asyncio
import json
import random
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from app.agents import screening_review
from app.api import workflow
from app.services.pre_screening import pre_screen_candidates
from app.services.screening import condition_report, review_pool


def _example(case_id="semantic_recall"):
    """向待测函数只交岗位、简历和画像，预设等级只在断言里用。"""
    path = Path(__file__).resolve().parents[1] / "evaluation/published/dashboard.json"
    cases = json.loads(path.read_text(encoding="utf-8"))["dataset"]["cases"]
    case = next(c for c in cases if c["case_id"] == case_id)
    profiles = [c["profile"] for c in case["candidates"]]
    texts = {c["candidate_id"]: c["resume_text"] for c in case["candidates"]}
    truth = {c["candidate_id"] for c in case["candidates"] if c["grade"] >= 2}
    return case["jd_profile"], profiles, texts, truth


def test_recall_stable_across_upload_orders():
    """只认关键词会漏 3 人。打乱输入后，复查结果与名额都不应改变。"""
    jd, profiles, texts, truth = _example()
    assert len(truth) == 3
    first = pre_screen_candidates(jd, profiles, 15)
    assert not truth.intersection(row["candidate_id"] for row in first)
    ref = review_pool(jd, profiles, texts, first)
    assert set(ref["added"]) == truth
    assert len(ref["displaced"]) == 3
    assert all(row["excerpt"] in texts[row["candidate_id"]] for row in ref["rows"])
    for seed in range(20):
        random.Random(seed).shuffle(profiles)
        plan = review_pool(jd, profiles, texts, pre_screen_candidates(jd, profiles, 15))
        assert len(plan["recommended"]) == plan["budget"] == 15
        assert plan["recommended"] == ref["recommended"]
        assert truth <= set(plan["recommended"])
        assert plan["fingerprint"] == ref["fingerprint"]
    assert all("_prescore" not in p for p in profiles)


def test_non_technical_context_beats_keyword_only():
    """同样写用户调研，有项目记录的简历能在同分时进入下一轮。"""
    jd = {"required_skills": ["用户调研"]}
    people = [{"candidate_id": "a", "skills": ["用户调研"]}, {"candidate_id": "b", "skills": []}]
    texts = {"a": "技能：用户调研", "b": "负责用户调研，访谈了 30 位使用者"}
    result = review_pool(jd, people, texts, pre_screen_candidates(jd, people, 1))
    assert result["recommended"] == ["b"]
    assert result["rows"][0]["project"]


@pytest.mark.parametrize("text,term,expected", [
    ("熟悉 Postgres", "PostgreSQL", "found"),
    ("只用过 JavaScript 和 GitHub", "Java", "unknown"),
    ("维护 PostgreSQL", "SQL", "unknown"),
    ("使用 TypeScript", "JavaScript", "unknown"),
    ("开发地图导航", "Go", "unknown"),
    ("没有提及 Python", "Python", "unknown"),
    ("没有 Python 经验", "Python", "negative"),
    ("Python 暂无经验", "Python", "negative"),
    ("未使用 Java，但维护 Python 脚本", "Python", "found"),
    ("不满足岗位要求的生产经验", "上线经验", "negative"),
    ("没有用过 Python。使用 Python 开发平台。", "Python", "unknown"),
    ("从未使用过 C++", "C++", "negative"),
    ("使用 C# 开发", "C#", "found"),
    ("部署 PostgreSQL15", "PostgreSQL", "found"),
    ("无锡团队负责 Python3.11 项目", "Python", "found"),
    ("负责 Web 服务生产部署", "生产环境上线经验", "found"),
    ("没有生产环境上线经验", "生产部署", "negative"),
    ("无状态服务使用 Java17", "Java", "found"),
])
def test_word_boundaries_and_contradictions(text, term, expected):
    report = condition_report([term], {term}, [({"skills": []}, text)])
    assert report["all_required"][expected] == 1


def test_full_pool_and_ties():
    jd, profiles, texts, _ = _example()
    base = pre_screen_candidates(jd, profiles, len(profiles))
    plan = review_pool(jd, profiles, texts, base)
    assert plan["added"] == plan["displaced"] == []
    assert plan["budget"] == len(profiles)
    assert not any(item["tied"] for item in plan["rows"])
    partial = review_pool(jd, profiles, texts, base[:15])
    assert sum(item["tied"] for item in partial["rows"]) == 15
    for chosen in (["bad-id"], ["S2-15", "S2-15"], [partial["recommended"][0]]):
        with pytest.raises(ValueError):
            review_pool(jd, profiles, texts, base[:15], chosen)


def test_ai_suggestions_need_source_and_are_bounded(monkeypatch):
    """模型建议不能跨人错引、杜撰引文或直接操作名单。"""
    texts = {f"C{i}": f"姓名: 测试者\n邮箱: qa@example.invalid\n项目 {i} 原始片段" for i in range(9)}
    rows = [{"included": False, "tied": True, "original": False, "candidate_id": k, "name": "测试者"} for k in texts]
    mocked = AsyncMock(return_value=screening_review.ReviewResult(suggestions=[
        {"ref": "R1", "quote": "项目 0 原始片段", "reason": "有关联"},
        {"ref": "R1", "quote": "项目 0 原始片段", "reason": "重复建议"},
        {"ref": "R2", "quote": "项目 0 原始片段", "reason": "错误人选"},
        {"ref": "R3", "quote": "不存在的片段", "reason": "虚构"},
        {"ref": "R30", "quote": "项目 0 原始片段", "reason": "越界"},
    ]))
    monkeypatch.setattr(screening_review, "call_llm_structured", mocked)
    result = asyncio.run(screening_review.review_borderline({}, {"rows": rows}, texts))
    assert len(result["reviewed"]) == 6
    assert [item["candidate_id"] for item in result["suggestions"]] == ["C0"]
    message = mocked.await_args.kwargs["user_message"]
    assert all(k not in message for k in ["测试者", "@", "项目 8", "C0"])
    assert not any(row["included"] for row in rows)


def test_pin_changes_real_workflow_and_stale_input_is_rejected(monkeypatch):
    """预演不调用向量服务。正式启动按确认名单查索引，并拒绝旧预览。"""
    jd, profiles, texts, _ = _example()
    records = [SimpleNamespace(candidate_id=p["candidate_id"], name=p["name"],
                              profile_json=p, resume_text=texts[p["candidate_id"]]) for p in profiles]
    job = SimpleNamespace(jd_text="岗位", jd_profile_json={**jd, "interview_checks": ["Q"], "calibration": {"original_text": "Z"}}, rubric_json=None)
    monkeypatch.setattr(workflow.crud, "get_job", lambda *_: job)
    monkeypatch.setattr(workflow.crud, "get_all_candidates", lambda *_: records)
    ensure = AsyncMock()
    monkeypatch.setattr(workflow, "ensure_candidate_indexes", ensure)
    request = workflow.WorkflowRunRequest(job_id="test", limit=5)
    plan = workflow.preview_screening(request, object())
    ensure.assert_not_called()
    chosen = plan["displaced"][0]
    amended = request.model_copy(update={"fingerprint": plan["fingerprint"], "pinned_ids": [chosen]})
    state = asyncio.run(workflow._prepare_initial_state(amended, object()))
    assert state["screening"]["pinned"] == [chosen]
    assert "interview_checks" not in state["jd_profile"] and "calibration" not in state["jd_profile"]
    ids = [item["candidate_id"] for item in ensure.await_args.args[0]]
    assert len(ids) == 15 and chosen in ids and plan["recommended"][-1] not in ids
    assert workflow._build_workflow_response(state, "t")["screening"] == state["screening"]
    records[-1].resume_text = "资料已变更"
    with pytest.raises(HTTPException) as exc:
        asyncio.run(workflow._prepare_initial_state(amended, object()))
    assert exc.value.status_code == 409 and ensure.await_count == 1


def test_old_experience_cannot_bypass_manual_calibration():
    """校准到面试时确认的上线经历不能再当作初筛门槛或同分优先项。"""
    people = [{"candidate_id": key, "skills": ["Python"]} for key in ["a", "b"]]
    texts = {"a": "掌握 Python", "b": "掌握 Python。负责生产部署"}
    jd = {"required_skills": ["Python"], "experience_requirements": "生产经验"}
    base = pre_screen_candidates(jd, people, 1)
    assert review_pool(jd, people, texts, base)["recommended"] == ["b"]
    jd.update(interview_checks=["上线经验"], calibration={"confirmed": True})
    assert review_pool(jd, people, texts, base)["recommended"] == ["a"]


def test_row_explains_what_plain_skill_tags_missed():
    """从技能简称找回人选后显示命中的词，同时区分否定和未提到。"""
    people = [{"candidate_id": key, "skills": []} for key in ["a", "b"]]
    texts = {"a": "没有 Postgres 经验", "b": "负责 Postgres 数据迁移"}
    jd = {"required_skills": ["PostgreSQL", "MySQL"]}
    rows = review_pool(jd, people, texts, pre_screen_candidates(jd, people, 1))["rows"]
    assert rows[0]["extra_matches"] == ["PostgreSQL"] and "PostgreSQL" in rows[0]["reason"]
    assert rows[1]["negative"] == ["PostgreSQL"] and rows[1]["unverified"] == ["MySQL"]


def test_public_result_is_reproducible():
    """原报告和新复查分开保存。算法更改后必须重放并核对新结果。"""
    from evaluation.screening_eval import REPORT, SOURCE, run

    replay, metrics = run(SOURCE.read_bytes())
    assert replay == json.loads(REPORT.read_text(encoding="utf-8"))
    assert sum(row["count"] for row in metrics) == 48
    assert all(row["kept"][0] <= row["kept"][1] for row in metrics)
    assert next(row for row in metrics if row["title"] == "同义表达")["kept"] == [0, 3]
