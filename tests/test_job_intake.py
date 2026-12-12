"""岗位导入与校准的回归测试。只用临时内存库和程序生成的文件，不访问模型服务。"""

from pathlib import Path
from unittest.mock import AsyncMock

import pymupdf
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.agents.interview_agent import _build_question_prompt
from app.api import jobs
from app.database import models
from app.database.session import Base, get_db
from app.main import app
from app.services import job_document, job_draft
from app.services.job_draft import Revision


@pytest.fixture
def client(monkeypatch):
    """覆盖本测试的依赖，退出后还原其他测试文件的依赖。"""
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine)

    def session():
        with factory() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_db, session)
    with factory() as db:
        for index, text in enumerate(["使用 Python 维护程序", "熟练使用表格", "未使用过 Python", "尚未解析"]):
            db.add(models.Candidate(candidate_id=f"ID{index}", resume_text=text,
                                    profile_json={"skills": []} if index != 3 else None))
        db.commit()
    yield TestClient(app)
    engine.dispose()


def document(*lines: str) -> bytes:
    """用文字页和空页构建临时 PDF。"""
    with pymupdf.open() as pdf:
        for line in lines:
            page = pdf.new_page()
            if line:
                page.insert_text((36, 72), line)
        return pdf.tobytes()


def test_text_pdf_without_model_or_job(client, monkeypatch):
    """纯文本 PDF 不调用 OCR。多页阅读顺序保持一致，导入之后不应有任何岗位。"""
    monkeypatch.setattr(job_document, "_read_image", lambda _: pytest.fail("意外调用 OCR"))
    r = client.post("/jobs/extract", files={"file": ("Job.PDF", document("Python", "Java"))})
    assert r.status_code == 200
    assert r.json() == {"text": "Python\n\nJava", "pages": 2, "ocr_pages": []}
    assert client.get("/jobs/").json() == []


def test_image_and_scanned_pdf(client, monkeypatch):
    """图片通过 OCR；混合 PDF 只有扫描的那一页需要 OCR。"""
    monkeypatch.setattr(job_document, "_read_image", lambda _: "软件开发工程师")
    png = pymupdf.Pixmap(pymupdf.csRGB, (0, 0, 100, 100), False)
    png.clear_with(200)
    content = png.tobytes("png")
    result = client.post("/jobs/extract", files={"file": ("screen.png", content)})
    assert result.json()["text"] == "软件开发工程师"
    with pymupdf.open(stream=document("Page 1", ""), filetype="pdf") as pdf:
        pdf[1].insert_image(pdf[1].rect, stream=content)
        response = client.post("/jobs/extract", files={"file": ("scan.pdf", pdf.tobytes())})
    assert response.json() == {"text": "Page 1\n\n软件开发工程师", "pages": 2, "ocr_pages": [2]}


@pytest.mark.parametrize("name,content", [
    ("bad.pdf", b"%PDF-xxxx"), ("job.jpg", b"plain"), ("demo.html", b"hello"),
    ("empty.png", b""), ("empty.pdf", document("")), ("many.pdf", document(*(["abc"] * 11))),
])
def test_invalid_documents_are_recoverable(client, name, content):
    """拒绝伪装格式、损坏、过长和不能识别的文件，不返回底层路径。"""
    r = client.post("/jobs/extract", files={"file": (name, content)})
    assert r.status_code == 422
    assert str(Path.home()) not in r.text and "Traceback" not in r.text
    assert client.get("/jobs/").json() == []


def test_invalid_size(client, monkeypatch):
    monkeypatch.setattr(jobs, "MAX_BYTES", 50)
    assert client.post("/jobs/extract", files={"file": ("huge.pdf", b"x" * 51)}).status_code == 413


def test_generic_software_is_not_automatically_python(client, monkeypatch):
    """复现真实模型把多个语言合成一个建议、还建议学历年限的情况。"""
    example = Revision(
        job_title="软件开发", polished_text="岗位职责\n负责软件开发。\n加分项\n- 原文未提供加分项信息。",
        required_skills=["Java"], suggestions=[
            {"label": "明确主力语言（如 Java、Python、Go）", "reason": "确认使用哪种语言。"},
            {"label": "明确学历与工作年限门槛", "reason": "申请条件。"},
        ],
    )
    monkeypatch.setattr(job_draft, "call_llm_structured", AsyncMock(return_value=example))
    r = client.post("/jobs/preview", json={"jd_text": "软件开发"}).json()
    assert r["mode"] == "ai" and "原文未提供" not in r["revised_text"]
    options = {item["label"]: item for item in r["options"]}
    assert {"Python", "Java", "Go"} <= set(options)
    assert not any("学历" in label or "明确" in label for label in options)
    assert all(v["level"] == "off" and v["suggested"] for v in options.values())
    assert client.get("/jobs/").json() == []
    req = {"version": "original", "title": "软件开发", "jd_text": "软件开发", "revised_text": "改写版",
           "profile": r["profile"], "criteria": []}
    job_id = client.post("/jobs/confirm", json=req).json()["job_id"]
    saved = client.get(f"/jobs/{job_id}").json()
    assert saved["jd_text"] == "软件开发"
    assert saved["jd_profile"]["required_skills"] == []
    assert "Java" not in str(saved)


def test_calibration_and_reparse(client, monkeypatch):
    """原文、选用版本、确认条件到再次解析仍保持一致。"""
    c = [{"label": "Python", "level": "required"}, {"label": "SQL", "level": "preferred"},
         {"label": "部署", "level": "interview"}]
    req = {"version": "ai", "jd_text": "软件开发", "revised_text": "参与后端开发。",
           "title": "后端", "criteria": c}
    saved = client.post("/jobs/confirm", json=req).json()
    url = "/jobs/" + saved["job_id"]
    job = client.get(url).json()
    assert job["jd_text"] == req["revised_text"]
    assert job["jd_profile"]["calibration"]["original_text"] == "软件开发"
    assert saved["jd_profile"]["technical_requirements"] == ["Python"]
    assert job["rubric"]["positive_score_max"] == 90
    assert "部署" in _build_question_prompt(job["jd_profile"], {}, {})
    assert client.patch(url + "/criteria", json={"criteria": c[1:]}).status_code == 200
    monkeypatch.setattr(jobs, "analyze_jd", AsyncMock(return_value={
        "job_title": "另一个名字", "required_skills": ["Python", "Java"], "technical_requirements": ["部署"]
    }))
    parsed = client.post(url + "/parse").json()["jd_profile"]
    assert parsed["required_skills"] == [] and parsed["preferred_skills"] == ["SQL"]
    assert parsed["interview_checks"] == ["部署"] and not parsed["technical_requirements"]
    assert parsed["job_title"] == "后端"
    assert client.get(url).json()["jd_profile"]["calibration"]["original_text"] == "软件开发"


def test_preview_degraded_and_manual(client, monkeypatch):
    """模型中断仍可校准，绝不将模板伪装成 AI 结果。"""
    monkeypatch.setattr(job_draft, "call_llm_structured", AsyncMock(side_effect=TimeoutError("hidden")))
    r = client.post("/jobs/preview", json={"title": "软件开发"}).json()
    assert r["mode"] == "template" and "hidden" not in str(r)
    assert "Python" in [x["label"] for x in r["options"] if x["level"] == "off"]
    r = client.post("/jobs/upload", json={"jd_text": "原始岗位"}).json()
    assert client.get("/jobs/" + r["job_id"]).json()["jd_profile"] is None


@pytest.mark.parametrize("line,skill,expected", [
    ("熟悉 Python，FastAPI 优先", "FastAPI", "preferred"),
    ("熟悉 Python，FastAPI 优先", "Python", "required"),
    ("Python 或 Java", "Python", "off"),
    ("Java、Python 任选一种", "Java", "off"),
    ("不要求 Python 背景", "Python", "off"),
    ("重视团队协作", "团队协作", "interview"),
    ("Java、Go、Python 三选一", "Python", "off"),
    ("明确不需要 Python", "Python", "off"),
    ("Java/Python，SQL 必备", "SQL", "required"),
    ("Java/Python，SQL 必备", "Java", "off"),
    ("Python or Java", "Java", "off"),
    ("至少掌握一种后端语言，比如 Python 或 Go", "Python", "off"),
    ("加分项\n- 熟悉 SQL\n岗位要求\n掌握 Git", "SQL", "preferred"),
    ("加分项\n- 熟悉 SQL\n岗位要求\n掌握 Git", "Git", "required"),
])
def test_priority_qualifiers(line, skill, expected):
    assert job_draft._source_level(skill, line) == expected


def test_impact_counts_and_input_guards(client):
    """仅预演必备条件。软性条件不会将待核实的人直接过滤。"""
    c = [{"label": "Python", "level": "required"}, {"label": "SQL", "level": "interview"}]
    r = client.post("/jobs/impact", json={"criteria": c}).json()
    assert r["total"] == 3 and r["all_required"] == {"found": 1, "negative": 1, "unknown": 1}
    assert "ID0" not in str(r)
    assert client.post("/jobs/impact", json={"criteria": c + c}).status_code == 422
    assert client.post("/jobs/confirm", json={"jd_text": " ", "version": "original"}).status_code == 422
    assert client.post("/jobs/confirm", json={"jd_text": "研发", "version": "ai"}).status_code == 422
    assert client.post("/jobs/upload", json={"jd_text": "\n"}).status_code == 422


def test_manual_revision_drops_removed_terms_and_rechecks_priorities(client, monkeypatch):
    """手改后使用本地核对，不能重复调用模型，也不能让旧版里已删的技能继续生效。"""
    monkeypatch.setattr(job_draft, "call_llm_structured", AsyncMock(side_effect=AssertionError("不应调用模型")))
    data = {
        "title": "开发工程师", "jd_text": "要求 Python 和 SQL。熟悉 Git 优先",
        "revised_text": "SQL 优先。掌握 Git，了解 Redis。",
        "profile": {"job_title": "工程师", "required_skills": ["Python", "SQL"], "preferred_skills": ["Git"]},
    }
    options = {item["label"]: item for item in client.post("/jobs/options", json=data).json()}
    assert options["Python"]["level"] == "off" and "删去" in options["Python"]["reason"]
    assert options["SQL"]["level"] == "preferred"
    assert options["Git"]["level"] == "required"
    assert options["Redis"]["suggested"] and options["Redis"]["level"] == "off"
    job_draft.call_llm_structured.assert_not_called()


def test_changes_are_only_sent_when_requested(client):
    """只发会变化的人。去掉必备条件后明确显示“未设置”，不能当成所有人都已满足。"""
    data = {"initial_required": ["Python"], "criteria": [{"label": "Python", "level": "interview"}]}
    overview = client.post("/jobs/impact", json=data).json()
    assert overview["changed"] == 3 and not overview["changes"] and "ID0" not in str(overview)
    changed = client.post("/jobs/impact", json={**data, "include_changes": True}).json()["changes"]
    assert {c["before"] for c in changed} == {"found", "negative", "unknown"}
    assert all(c["after"] == "none" for c in changed)
    assert "使用 Python 维护" not in str(changed)
    data["criteria"] = [{"label": "Python", "level": "required"}]
    assert not client.post("/jobs/impact", json={**data, "include_changes": True}).json()["changed"]


def test_ambiguous_bundle_never_makes_python_mandatory(client, monkeypatch):
    """模型错误地把多个语言写进必备列表时，仍提供独立开关。"""
    result = Revision(job_title="软件开发", polished_text="参与软件开发", required_skills=["熟练掌握 Java、Python"])
    monkeypatch.setattr(job_draft, "call_llm_structured", AsyncMock(return_value=result))
    values = client.post("/jobs/preview", json={"title": "软件开发"}).json()["options"]
    assert {"Java", "Python", "SQL"} <= {v["label"] for v in values if v["level"] == "off"}


def test_interview_questions_survive_incomplete_model_output(monkeypatch):
    """错误条目不入库，校准时留下的追问即使模型漏写也有一个入口。"""
    import asyncio
    from app.agents import interview_agent

    raw = '{"questions": [null, 5, {}, {"question": "请讲讲最近的项目。", "purpose": 3}]}'
    monkeypatch.setattr(interview_agent, "call_llm", lambda **kwargs: raw)
    result = asyncio.run(interview_agent.generate_questions({"interview_checks": ["协同排障"]}, {}, {}))
    assert len(result) == 2 and "协同排障" in result[-1]["question"]
    assert all(isinstance(q["purpose"], str) and q["question"] for q in result)


def test_first_interview_visit_is_an_empty_state(client, monkeypatch):
    """首次进入工作台没有评价是正常的，独立查询时保留旧接口的 404。"""
    path = "/jobs/J1/candidates/C1/evaluation"
    monkeypatch.setattr(jobs.crud, "get_match_result", lambda *_: object())
    assert client.get(path).status_code == 404
    response = client.get(path + "?allow_empty=true")
    assert response.status_code == 200 and response.json()["evaluation"] is None
    monkeypatch.setattr(jobs.crud, "get_match_result", lambda *_: None)
    assert client.get(path + "?allow_empty=true").status_code == 404


def test_image_dimensions_are_checked_before_ocr(client, monkeypatch):
    """超像素上限的截图不应传到外部识别程序。"""
    monkeypatch.setattr(job_document, "MAX_PIXELS", 16)
    monkeypatch.setattr(job_document, "_read_image", lambda _: pytest.fail("不该启动识别"))
    image = pymupdf.Pixmap(pymupdf.csRGB, (0, 0, 8, 8), False)
    image.clear_with(255)
    for extension in ["jpg", "png"]:
        response = client.post("/jobs/extract", files={"file": ("x." + extension, image.tobytes(extension))})
        assert response.status_code == 422 and "像素" in response.text


@pytest.mark.parametrize("check,question,expected_count", [
    ("上线经验", "请介绍一次服务上线的经历。", 1),
    ("PostgreSQL 经验", "请举例说明怎样优化 Postgres 慢查询。", 1),
    ("团队协作", "团队合作中遇到分歧，你如何处理？", 1),
    ("Java", "你在 JavaScript 项目中的分工是什么？", 2),
    ("SQL", "你如何选择 PostgreSQL 的索引？", 2),
])
def test_interview_avoids_duplicate_follow_ups(monkeypatch, check, question, expected_count):
    """同一追问只问一次。相邻的技术词不能互相替代。"""
    import asyncio
    import json
    from app.agents import interview_agent

    monkeypatch.setattr(interview_agent, "call_llm", lambda **kwargs: json.dumps([{"question": question}]))
    output = asyncio.run(interview_agent.generate_questions({"interview_checks": [check]}, {}, {}))
    assert len(output) == expected_count
    if expected_count == 2:
        assert check in output[1]["question"]
