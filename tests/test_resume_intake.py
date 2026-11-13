"""简历导入回归测试：技能标签持久展示、PDF 原有提取方式、解析与索引分别重试。"""

import asyncio
from unittest.mock import AsyncMock, patch

import fitz
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api import resumes
from app.database import crud
from app.database.session import Base, get_db
from app.services.rag_service import index_resume_text


@pytest.fixture
def intake_client():
    """每个测试使用独立的 SQLite 内存库，不连接真实数据库、LLM 或 Qdrant。"""
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool,
    )
    sessions = sessionmaker(bind=engine)
    Base.metadata.create_all(engine)
    application = FastAPI()
    application.include_router(resumes.router)

    def test_db():
        """每次请求提供独立会话，并在请求结束后释放连接。"""
        with sessions() as db:
            yield db

    application.dependency_overrides[get_db] = test_db
    with TestClient(application) as client:
        yield client
    Base.metadata.drop_all(engine)
    engine.dispose()


def create_resume(client):
    """通过真实上传接口创建匿名样例，返回系统分配的候选人 ID。"""
    response = client.post(
        "/resumes/upload-file",
        files={"file": ("sample.txt", b"Python LangGraph resume", "text/plain")},
    )
    assert response.status_code == 200
    return response.json()["candidate_id"]


def test_skills_remain_in_list_after_parse_and_rename(intake_client):
    """解析、重新取列表和改名后再取列表，都必须包含相同的技能标签。"""
    cid = create_resume(intake_client)
    profile = {"candidate_id": cid, "name": "测试候选人", "skills": ["Python", "LangGraph"]}
    with patch.object(resumes, "parse_resume", new=AsyncMock(return_value=profile)), patch.object(
        resumes, "_index_candidate_resume", new=AsyncMock(),
    ):
        assert intake_client.post(f"/resumes/{cid}/parse").status_code == 200

    before_rename = intake_client.get("/resumes/").json()[0]
    assert before_rename["profile"]["skills"] == ["Python", "LangGraph"]
    assert before_rename["resume_filename"] == "sample.txt"
    assert before_rename["has_profile"] is True
    intake_client.patch(f"/resumes/{cid}", json={"name": "人工确认姓名"})
    after_rename = intake_client.get("/resumes/").json()[0]
    assert after_rename["name"] == "人工确认姓名"
    assert after_rename["profile"]["skills"] == ["Python", "LangGraph"]


def test_pdf_upload_keeps_pymupdf_and_isolates_invalid_file(intake_client):
    """一份损坏 PDF 失败后，下一份真实 PDF 仍可按原有 PyMuPDF 路径上传。"""
    invalid = intake_client.post(
        "/resumes/upload-file", files={"file": ("broken.pdf", b"invalid pdf", "application/pdf")},
    )
    assert invalid.status_code == 500
    with fitz.open() as document:
        page = document.new_page()
        page.insert_text((72, 72), "Sample Resume: Python LangGraph")
        content = document.tobytes()
    uploaded = intake_client.post(
        "/resumes/upload-file", files={"file": ("valid.pdf", content, "application/pdf")},
    )
    assert uploaded.status_code == 200
    cid = uploaded.json()["candidate_id"]
    assert "LangGraph" in intake_client.get(f"/resumes/{cid}").json()["resume_text"]
    assert len(intake_client.get("/resumes/").json()) == 1


def test_failed_parse_can_retry_same_candidate(intake_client):
    """解析失败后复用候选人 ID 重试，数据库中始终只有一份候选人记录。"""
    cid = create_resume(intake_client)
    profile = {"candidate_id": cid, "name": "测试候选人", "skills": ["LangGraph"]}
    with patch.object(
        resumes, "parse_resume", new=AsyncMock(side_effect=[RuntimeError("模型暂时不可用"), profile]),
    ), patch.object(resumes, "_index_candidate_resume", new=AsyncMock()):
        assert intake_client.post(f"/resumes/{cid}/parse").status_code == 500
        assert intake_client.post(f"/resumes/{cid}/parse").status_code == 200
    items = intake_client.get("/resumes/").json()
    assert len(items) == 1
    assert items[0]["candidate_id"] == cid
    assert items[0]["profile"]["skills"] == ["LangGraph"]


def test_index_retry_does_not_call_llm_again(intake_client):
    """索引失败保留画像；单独重建索引不重复调用 LLM，并替换数据库文本块映射。"""
    cid = create_resume(intake_client)
    profile = {"candidate_id": cid, "name": "测试候选人", "skills": ["Python"]}
    with patch.object(resumes, "parse_resume", new=AsyncMock(return_value=profile)) as parser, patch(
        "app.services.rag_service.index_resume_text",
        side_effect=[RuntimeError("Embedding 暂时不可用"), ["point-1"], ["point-1"]],
    ):
        parsed = intake_client.post(f"/resumes/{cid}/parse").json()
        assert parsed["rag_indexed"] is False
        assert "Embedding" in parsed["rag_index_warning"]
        assert intake_client.post(f"/resumes/{cid}/index").json()["rag_indexed"] is True
        assert intake_client.post(f"/resumes/{cid}/index").status_code == 200
        assert parser.await_count == 1
    assert intake_client.get("/resumes/").json()[0]["profile"]["skills"] == ["Python"]
    assert intake_client.post("/resumes/unknown/index").status_code == 404


def test_repeated_indexing_uses_same_vector_ids():
    """网络失败后再次写入相同简历时使用相同向量 ID，避免重试产生重复向量。"""
    with patch("app.services.rag_service.generate_embeddings", return_value=[[0.1]]), patch(
        "app.services.rag_service.init_collection",
    ), patch("app.services.rag_service.store_chunks", side_effect=lambda **kwargs: kwargs["point_ids"]):
        first = index_resume_text("Python LangGraph", "C001")
        retried = index_resume_text("Python LangGraph", "C001")
        another = index_resume_text("Python LangGraph", "C002")
    assert first == retried
    assert first != another


def test_index_network_call_does_not_block_event_loop():
    """索引网络请求等待时，事件循环必须仍能执行其他解析任务。"""
    import threading
    from types import SimpleNamespace

    started = threading.Event()
    release = threading.Event()

    def blocking_index(**kwargs):
        """模拟一个尚未完成的同步网络调用，测试结束前由主事件循环释放。"""
        started.set()
        assert release.wait(timeout=2)
        return ["point-1"]

    async def exercise():
        """主循环能在索引尚未结束时继续运行，就证明同步 I/O 已正确移到线程。"""
        with patch("app.services.rag_service.index_resume_text", side_effect=blocking_index), patch.object(
            crud, "save_resume_chunks",
        ):
            candidate = SimpleNamespace(candidate_id="C001", resume_text="Python")
            task = asyncio.create_task(resumes._index_candidate_resume(None, candidate))
            try:
                async with asyncio.timeout(1):
                    while not started.is_set():
                        await asyncio.sleep(0)
                assert not task.done()
            finally:
                release.set()
                await task

    asyncio.run(exercise())
