"""用完全合成的简历复现第六名被截断、正文重复、重排和确认。测试不接真实模型或招聘库。"""

from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient
from langgraph.checkpoint.memory import InMemorySaver
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.agents.match_agent import _build_match_prompt, _scoring_evidence, _score_skill_overlap
from app.api import workflow
from app.database import models
from app.database.session import Base, get_db
from app.graph import nodes, workflow as graph
from app.main import app
from app.services.pre_screening import pre_screen_candidates
from app.services.review_ranking import ReviewOrder, order_scores
from app.services.screening import condition_report, review_pool
from app.services.skill_conditions import skill_group


LANGUAGES = "至少熟练使用一门编程语言（C/C++/Python/Go/Java等）；"
PROJECTS = "有Agent开发、Agent框架、Agent Skills等相关经验者优先。"


@pytest.mark.parametrize("label,sentence,status", [
    (LANGUAGES, "负责 Python 接口开发，没用过 Java", "found"),
    (LANGUAGES, "参与 C++ 开发", "found"),
    ("至少掌握 C/C++/Python/Go/Java 中一门", "负责维护 Python 服务", "found"),
    ("至少会 Python、Go、Java 中的一门", "熟悉 Go", "found"),
    ("熟练使用一门编程语言，如 Python、Java、Go", "使用 Java 开发", "found"),
    ("精通 Python/Go/Java 之一", "使用 Golang", "found"),
    ("至少会两门 Python 或 Java", "使用 Python 开发", "unknown"),
    ("熟悉 Python 或 Java，且精通 SQL", "使用 Python 开发", "unknown"),
    (LANGUAGES, "我不熟悉 Java", "unknown"),
    (LANGUAGES, "使用 JavaScript、C# 和 Django", "unknown"),
    ("Java、Go、Python 三选一", "从未用过 Go，能用 Python 做数据分析", "found"),
    ("Python 或 Java", "没有用过 Python。没有用过 Java。", "negative"),
    ("掌握算法、数据结构等基础知识", "数据结构", "unknown"),
    ("掌握算法、数据结构等基础知识", "学习算法与数据结构", "found"),
    (PROJECTS, "开发了检索增强智能体，负责服务部署", "found"),
    (PROJECTS, "负责 AI Agent 的设计与落地", "found"),
    (PROJECTS, "技能标签：Agent", "unknown"),
    (PROJECTS, "求职意向：AI Agent 开发工程师", "unknown"),
    (PROJECTS, "技能特长：AI Agent开发", "unknown"),
    (PROJECTS, "负责维护请求头 User-Agent 信息", "unknown"),
    (PROJECTS, "负责部署监控 Agent", "unknown"),
    (PROJECTS, "没有参与 Agent 开发项目", "negative"),
    (PROJECTS, "课程项目，用 LangGraph 搭建智能体，尚未上线", "found"),
    (PROJECTS, "课程项目，智能体未上线", "unknown"),
    (PROJECTS, "智能体计划部署", "unknown"),
    (PROJECTS, "智能体没有上线", "unknown"),
    (PROJECTS, "希望开发智能体", "unknown"),
    (PROJECTS, "我做过 AI Agent 开发", "found"),
    (PROJECTS, "没有参与 Agent 开发。负责智能体部署。", "unknown"),
    ("有 AI Agent 开发经验者优先", "负责检索 Agent 的开发", "found"),
    (PROJECTS, "负责搭建 Multi-Agents 工具调用系统", "found"),
    (PROJECTS, "仅了解 AI Agent，课程作业", "unknown"),
    ("Python 和 Java", "精通 Python", "unknown"),
])
def test_structured_conditions(label, sentence, status):
    """任选和全部的语义分开，不能把不确定写成否定。"""
    counts = condition_report([label], {label}, [({}, sentence)])
    assert counts["all_required"][status] == 1


def test_choice_groups_count_once_in_screening_and_prompt():
    jd = {"required_skills": [LANGUAGES], "preferred_skills": [PROJECTS]}
    people = [{"candidate_id": "a", "skills": ["Java", "Go"]}, {"candidate_id": "b", "skills": ["Python"]}]
    source = {"a": "Java、Go", "b": "使用 Python 开发智能体"}
    plan = review_pool(jd, people, source, pre_screen_candidates(jd, people, 1))
    assert plan["recommended"] == ["b"]
    assert plan["rows"][0]["matched_clues"] == ["Python", "智能体"]
    assert plan["rows"][1]["matched"] == [LANGUAGES]
    assert "任选一项 · C、C++、Python、Go、Java" in _build_match_prompt(jd, people[1])
    assert skill_group("Python 和 Java 或 Go")[0] == "single"
    assert _score_skill_overlap([LANGUAGES], ["Python3"], 30) == 30
    assert _score_skill_overlap(["Java"], ["JavaScript"], 30) == 0


def test_evidence_space_for_projects():
    # 技术证据占据前三项时，仍应给后续的项目经历留一个位置，最多三段。
    items = [{"dimension": "technical_skills", "text": f"开发技能 {i}"} for i in range(3)]
    project = {"dimension": "project_relevance", "text": "构建 RAG 应用"}
    case = items + [project, {**project, "text": "维护知识库"}]
    assert _scoring_evidence(case) == [items[0], project, items[1]]
    assert _scoring_evidence([items[0]] * 3) == [items[0]]
    assert case[1]["text"] == "开发技能 1"


def test_same_resume_is_a_choice_and_pinning_swaps_with_its_group():
    jd = {"required_skills": ["Python"]}
    people = [{"candidate_id": cid, "skills": ["Python"]} for cid in "abcde"]
    texts = {"a": "Python", "b": "Python", "c": "Java", "d": "", "e": ""}
    base = pre_screen_candidates(jd, people, 5)
    first = review_pool(jd, people, texts, base)
    assert first["budget"] == 5 and first["duplicate_groups"] == [["a", "b"]]
    compact = review_pool(jd, people, texts, base, one_per_resume=True)
    assert compact["budget"] == 4 and compact["fingerprint"] != first["fingerprint"]
    assert compact["recommended"] == ["a", "c", "d", "e"]
    chosen = review_pool(jd, people, texts, base, ["b"], one_per_resume=True)
    assert {r["candidate_id"] for r in chosen["rows"] if r["included"]} == set("bcde")
    partial = review_pool(jd, people, texts, base[:2], one_per_resume=True)
    assert partial["recommended"] == ["a", "c"]


def _scored():
    """总分、分项、编号全为测试构造，包含两份正文相同但姓名不同的记录。"""
    return [{
        "candidate_id": cid, "total_score": total, "dimension_scores": {
            "project_relevance": project, "technical_skills": 24, "experience": 9,
        }, "evidence": [{"text": "合成证据" + cid}], "risks": [], "strengths": [],
        "recommendation": "Medium Match", "summary": "合成示例",
    } for cid, total, project in zip("ABCDEFG", [90, 84, 83, 79, 71, 68, 52], [11, 14, 18, 15, 16, 20, 13])]


def test_local_order_guardrails():
    results = _scored()
    options = ReviewOrder(limit=5, priority="project_relevance", expected_ids=list("FCEDB"), source_status="pending_review")
    ranked = order_scores(results, [], options)
    assert ranked[0]["total_score"] == 68 and results[0]["total_score"] == 90
    with pytest.raises(ValueError):
        order_scores(results, [], options.model_copy(update={"excluded_ids": ["X"]}))
    with pytest.raises(ValueError):
        order_scores(results, [], options.model_copy(update={"expected_ids": list("ABCDE")}))


@pytest.fixture
def review_client(tmp_path, monkeypatch):
    """独立 SQLite 和内存检查点。首轮以外一旦调用评分、检索或解释，测试立即失败。"""
    from app.agents import ranking_agent
    engine = create_engine(f"sqlite:///{tmp_path}/test.db", connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)

    def db_dep():
        with session() as db:
            yield db

    with session() as db:
        db.add(models.Job(job_id="review", title="开发", jd_text="开发", jd_profile_json={"required_skills": ["Python"]}))
        for cid in "ABCDEFG":
            text = "相同的合成材料" if cid in "BE" else "合成材料" + cid
            db.add(models.Candidate(candidate_id=cid, name=cid, resume_text=text, profile_json={"skills": ["Python"]}))
        db.commit()

    saver = InMemorySaver()

    @asynccontextmanager
    async def memory():
        yield graph.build_workflow(saver)

    mock_search = AsyncMock(return_value=({}, []))
    mock_score = AsyncMock(return_value=_scored())
    mock_explain = AsyncMock(return_value="说明")
    monkeypatch.setitem(app.dependency_overrides, get_db, db_dep)
    monkeypatch.setattr(workflow, "SessionLocal", session)
    monkeypatch.setattr(graph, "open_workflow", memory)
    monkeypatch.setattr(workflow, "ensure_candidate_indexes", AsyncMock())
    monkeypatch.setattr(nodes, "batch_collect_evidence", mock_search)
    monkeypatch.setattr(nodes, "batch_match_candidates", mock_score)
    monkeypatch.setattr(ranking_agent, "_generate_explanation", mock_explain)
    client = TestClient(app)
    first = client.post("/workflow/run", json={"job_id": "review", "limit": 5})
    assert first.status_code == 202
    tid = first.json()["thread_id"]
    yield client, tid
    assert (mock_search.await_count, mock_score.await_count, mock_explain.await_count) == (1, 1, 1)
    engine.dispose()


def test_reorder_keeps_original_approval_and_never_calls_models_again(review_client, monkeypatch):
    client, tid = review_client
    base = f"/workflow/{tid}"
    initial = client.get(base + "/state").json()
    assert initial["status"] == "pending_review"
    assert initial["screening"]["duplicate_groups"] == [["B", "E"]]
    # 旧的驳回入口须有明确反馈，不能再让同一批人重复付费。
    assert client.post(base + "/resume", json={"action": "reject"}).status_code == 409
    assert client.post(base + "/resume", json={"action": "modify", "selected_candidate_ids": ["F"]}).status_code == 409
    unchanged = {"limit": 5, "source_status": "pending_review", "expected_ids": list("ABCDE")}
    assert client.post(base + "/rerank", json=unchanged).status_code == 409
    new_req = {**unchanged, "one_per_resume": True, "expected_ids": list("ABCDF")}
    assert client.post(base + "/rerank", json={**new_req, "expected_ids": list("ABCDG")}).status_code == 409
    copy = client.post(base + "/rerank", json=new_req)
    assert copy.status_code == 200, copy.text
    newer = copy.json()
    assert newer["status"] == "pending_review" and newer["thread_id"] != tid
    assert newer["ranking"]["shortlist"] == list("ABCDF")
    assert newer["ranking"]["review"]["added"] == ["F"]
    assert newer["ranking"]["review"]["displaced"] == ["E"]
    assert client.get(base + "/state").json() == initial
    # 禁止确认操作顺带覆盖业务数据库中的其他轮次分数。
    save = Mock()
    monkeypatch.setattr(workflow, "_save_match_results", save)
    review = "/workflow/" + newer["thread_id"]
    approved = client.post(review + "/resume", json={"action": "approve_shortlist", "selected_candidate_ids": ["F"]})
    assert approved.status_code == 202, approved.text
    assert client.get(review + "/state").json()["selected_candidate_ids"] == ["F"]
    assert client.post(review + "/resume", json={"action": "modify", "selected_candidate_ids": ["B"]}).status_code == 409
    assert client.post(review + "/rerank", json=new_req).status_code == 409
    reopened = client.post(review + "/rerank", json={"expected_ids": list("BCDEFG"), "limit": 0,
                                                   "source_status": "completed", "excluded_ids": ["A"]})
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()["status"] == "pending_review"
    assert reopened.json()["ranking"]["shortlist"] == list("BCDEF")
    assert client.get(review + "/state").json()["selected_candidate_ids"] == ["F"]
    save.assert_not_called()

def test_legacy_material_uses_original_fingerprint_and_refuses_to_guess(review_client):
    """只有完整材料与历史任务一致时，旧版本才能使用相同正文选项。"""
    client, tid = review_client
    original = client.get(f"/workflow/{tid}/state").json()
    saved = {"fingerprint": original["screening"]["fingerprint"]}
    old = {"screening": saved, "job_id": "review", "match_results": original["match_results"],
           "prescreened_count": original["prescreened"]}
    with workflow.SessionLocal() as db:
        updated = workflow._review_material(old, db)
        assert updated["screening"]["duplicate_groups"] == [["B", "E"]]
        assert old["screening"] == saved and "duplicate_groups" not in saved
        incomplete = {**old, "prescreened_count": None}
        assert workflow._review_material(incomplete, db) is incomplete
        changed = db.query(models.Candidate).filter_by(candidate_id="E").one()
        changed.resume_text = "这是一份之后更新的简历"
        db.commit()
        assert workflow._review_material(old, db) is old
        # 新任务已经保存了当时的分组，核对时不受后续修改影响。
        assert workflow._review_material(updated, db) is updated


def test_scoring_budget_requires_consistent_preview_and_caps_the_real_candidate_pool(review_client):
    """只看五人时可以主动少评。预览与启动使用同一上限，可直接验证进入索引检查的人数。"""
    import asyncio

    client, _ = review_client
    source = {"job_id": "review", "limit": 5}
    preview = client.post("/workflow/screening", json=source).json()
    assert preview["default_budget"] == preview["budget"] == 7
    choice = {**source, "one_per_resume": True, "scoring_limit": 5}
    short = client.post("/workflow/screening", json=choice).json()
    assert short["default_budget"] == 7 and short["budget"] == 5
    assert short["fingerprint"] != preview["fingerprint"]
    assert client.post("/workflow/run", json=choice).status_code == 409
    assert client.post("/workflow/run", json={**choice, "fingerprint": preview["fingerprint"]}).status_code == 409
    for invalid in ({"scoring_limit": 4}, {"scoring_limit": 8}, {"limit": 0, "scoring_limit": 5}):
        assert client.post("/workflow/screening", json={**source, **invalid}).status_code == 409
    req = workflow.WorkflowRunRequest(**choice, pinned_ids=["E"], fingerprint=short["fingerprint"])
    with workflow.SessionLocal() as db:
        state = asyncio.run(workflow._prepare_initial_state(req, db))
    assert state["prescreened_count"] == len(state["candidate_profiles"]) == 5
    actual = {p["candidate_id"] for p in state["candidate_profiles"]}
    assert actual == set(short["recommended"]) - {"B"} | {"E"}
    assert len(workflow.ensure_candidate_indexes.await_args.args[0]) == 5


def test_cannot_apply_an_invalid_draft_or_override_a_score(review_client):
    """客户端无权改分、伪造新名单、越过原任务状态或直接提交落选人。"""
    client, tid = review_client
    request = {"limit": 5, "source_status": "pending_review", "expected_ids": list("ABCDF"), "excluded_ids": ["E"]}
    route = f"/workflow/{tid}/rerank"
    for changes in ({"draft_ids": ["E"]}, {"draft_ids": ["A", "A"]}, {"source_status": "completed"},
                    {"excluded_ids": ["H"]}, {"excluded_ids": ["E", "E"]}):
        assert client.post(route, json={**request, **changes}).status_code == 409
    for changes in ({"priority": "name"}, {"total_score": 100}, {"limit": -3}, {"expected_ids": []}):
        assert client.post(route, json={**request, **changes}).status_code == 422
    valid = client.post(route, json={**request, "draft_ids": ["F"]}).json()
    assert valid["ranking"]["review"]["draft_ids"] == ["F"]
    assert valid["ranking"]["shortlist"] == list("ABCDF")


def test_no_additional_model_call_for_an_already_represented_resume(monkeypatch):
    """正文都已覆盖时，连可选的临界复查也没有必要再次调用模型。"""
    import asyncio
    from app.agents import screening_review

    stub = AsyncMock()
    monkeypatch.setattr(screening_review, "call_llm_structured", stub)
    plan = {"rows": [{"candidate_id": "B", "name": "匿名", "included": False, "original": True, "tied": False}],
            "recommended": ["A"], "duplicate_groups": [["A", "B"]], "one_per_resume": True}
    result = asyncio.run(screening_review.review_borderline({}, plan, {"B": "合成的技能测试内容"}))
    assert result == {"reviewed": [], "suggestions": []}
    stub.assert_not_awaited()


@pytest.mark.parametrize("cap", [5, 10, None])
def test_agent_jd_compound_conditions_at_three_budgets(cap):
    """18 份虚构简历中只有三份写清了智能体项目。三档名额下均应压过只写求职意向的人。"""
    import random

    jd = {"required_skills": ["掌握算法、数据结构等基础知识", LANGUAGES], "preferred_skills": [PROJECTS]}
    # 标签相同，整句岗位要求也没有直接出现在画像中。刻意把有项目的人放到最后。
    profiles = [{"candidate_id": f"case{i:02d}", "skills": ["Python", "算法", "数据结构"]} for i in range(18)]
    texts = {p["candidate_id"]: f"课程编号 {i}。求职意向：AI Agent 开发工程师。" for i, p in enumerate(profiles)}
    texts.update(case15="用 Python 构建了智能体，接入工具调用和人工审核。",
                 case16="使用 Python 负责 AI Agent 的部署与服务维护。",
                 case17="实现 Multi-Agent 任务分解和失败重试。")
    truth = {"case15", "case16", "case17"}
    budget = cap or 15
    first = pre_screen_candidates(jd, profiles, budget)
    assert not truth.intersection(p["candidate_id"] for p in first)
    request = workflow.WorkflowRunRequest(job_id="demo", limit=5, scoring_limit=cap)
    original = workflow._make_plan(request, jd, profiles, texts)
    assert original["budget"] == budget
    assert set(original["recommended"][:3]) == truth
    assert all(r["excerpt"] in texts[r["candidate_id"]] for r in original["rows"][:3])
    for seed in range(20):
        people = profiles[:]
        random.Random(seed).shuffle(people)
        result = workflow._make_plan(request, jd, people, texts)
        assert result["recommended"] == original["recommended"]
        assert result["fingerprint"] == original["fingerprint"]
