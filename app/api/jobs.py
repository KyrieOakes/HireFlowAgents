"""
app/api/jobs.py
================
岗位描述相关 API。

POST /jobs/upload  → 上传岗位描述文本，创建岗位记录
POST /jobs/{job_id}/parse → 调用 JD Agent 解析
GET  /jobs/{job_id} → 获取岗位详情和解析结果
GET  /jobs/ → 获取所有岗位列表
"""

import asyncio

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy.orm import Session
from pydantic import BaseModel, Field

from app.database.session import get_db
from app.database import crud
from app.agents.jd_agent import analyze_jd, _generate_rubric
from app.services.job_document import DocumentError, MAX_BYTES, extract_job
from app.services.job_draft import (
    Confirmation, Criteria, EditedDraft, ImpactRequest, Source, apply_criteria, confirmed_job, edited_options, prepare_draft,
)
from app.services.screening import condition_report

router = APIRouter(prefix="/jobs", tags=["jobs"])


# ---- 请求/响应模型 ----

class JobUploadRequest(BaseModel):
    """上传岗位描述的请求体。"""
    # 岗位描述全文 (必填)
    jd_text: str
    # 岗位名称 (可选，解析后可更新)
    title: str | None = Field(default=None, max_length=120)


class JobResponse(BaseModel):
    """岗位信息响应体。"""
    job_id: str
    title: str | None
    jd_text: str
    jd_profile: dict | None
    rubric: dict | None


class JobTitleUpdateRequest(BaseModel):
    """人工修改岗位名称的请求体。"""

    # 限制长度可以拦住空字符串和误粘贴的整段 JD。
    title: str = Field(..., min_length=1, max_length=120)


# ---- API 端点 ----

@router.post("/extract")
async def extract_document(file: UploadFile = File(...)):
    """从 PDF 或截图临时提取文字。此接口不会创建岗位或调用模型。"""
    try:
        raw = await file.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise HTTPException(status_code=413, detail="请上传 10 MB 以内的岗位文件。")
        return await asyncio.to_thread(extract_job, file.filename or "", raw)
    except DocumentError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    finally:
        await file.close()


@router.post("/preview")
async def preview_job(request: Source):
    """按需整理原文，先比较、后选择。"""
    return await prepare_draft(request)


@router.post("/options")
def check_edited_draft(request: EditedDraft):
    """用户编辑整理稿后，关闭已删的旧条件并提示可补充的技能。"""
    return edited_options(request)


@router.post("/impact")
def preview_criteria(request: ImpactRequest, db: Session = Depends(get_db)):
    """只读预演。未解析的简历不参与，和匹配页的口径一致。"""
    # 逐项切换时不返回姓名。用户展开变化明细后，再用数据库里最新的姓名。
    people = [
        (dict(c.profile_json, candidate_id=c.candidate_id, name=c.name or c.profile_json.get("name")), c.resume_text or "")
        for c in crud.get_all_candidates(db) if c.profile_json
    ]
    return condition_report(
        [item.label for item in request.criteria],
        {item.label for item in request.criteria if item.level == "required"},
        people, initial_required=set(request.initial_required), include_changes=request.include_changes,
    )


@router.post("/confirm")
def confirm_job(request: Confirmation, db: Session = Depends(get_db)):
    """一次提交岗位、原稿、画像和条件，避免两个请求中途失败产生重复岗位。"""
    text, profile = confirmed_job(request)
    job = crud.create_job(db, text, profile["job_title"], profile=profile, rubric=_generate_rubric(profile))
    return {"job_id": job.job_id, "title": job.title, "jd_profile": job.jd_profile_json}


@router.patch("/{job_id}/criteria")
def calibrate_job(job_id: str, request: Criteria, db: Session = Depends(get_db)):
    """给已解析的老岗位重新校准条件，不修改以前的匹配检查点。"""
    job = crud.get_job(db, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="岗位不存在")
    if not job.jd_profile_json:
        raise HTTPException(status_code=400, detail="请先解析岗位。")
    updated = apply_criteria(job.jd_profile_json, request.criteria)
    saved = crud.update_job_profile(db, job_id, updated, job.rubric_json or _generate_rubric(updated))
    return {"job_id": job_id, "title": saved.title, "jd_profile": saved.jd_profile_json}


@router.post("/upload")
async def upload_job(request: JobUploadRequest, db: Session = Depends(get_db)):
    """
    上传岗位描述文本，创建岗位记录。

    请求体:
      {"jd_text": "岗位描述全文...", "title": "可选标题"}

    返回: 创建的岗位基本信息
    """
    if not request.jd_text.strip() or "\x00" in request.jd_text or "\x00" in (request.title or ""):
        raise HTTPException(status_code=422, detail="请输入有效的岗位描述。")
    # 创建岗位记录
    job = crud.create_job(
        db=db,
        jd_text=request.jd_text,
        title=request.title,
    )
    return {
        "job_id": job.job_id,
        "title": job.title,
        "message": "岗位创建成功，请调用 /jobs/{job_id}/parse 进行解析",
    }


@router.post("/{job_id}/parse")
async def parse_job(job_id: str, db: Session = Depends(get_db)):
    """
    调用 JD Agent 解析岗位描述。

    步骤:
    1. 从数据库读取原始 JD 文本
    2. 调用 JD Agent 提取结构化信息 + 生成 Rubric
    3. 将解析结果保存回数据库

    返回: 解析后的结构化岗位信息
    """
    # Step 1: 查询岗位
    job = crud.get_job(db, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="岗位不存在")

    # Step 2: 调用 JD Agent
    try:
        jd_profile = await analyze_jd(job.jd_text)
    except Exception as e:
        raise HTTPException(status_code=503, detail="岗位解析暂时失败，请检查模型服务后重试。") from e

    # Step 3: 保存解析结果
    rubric = jd_profile.pop("rubric", None)
    # 在模型请求期间，另一位用户可能刚改过优先级。重新读取再合并。
    db.refresh(job)
    previous = job.jd_profile_json or {}
    if (previous.get("calibration") or {}).get("confirmed"):
        for key in ("required_skills", "preferred_skills", "technical_requirements", "soft_skills", "interview_checks", "calibration"):
            jd_profile[key] = previous.get(key, [])
    saved = crud.update_job_profile(db, job_id, jd_profile, rubric)
    jd_profile = dict(saved.jd_profile_json)

    # 把 rubric 放回去一起返回
    jd_profile["rubric"] = rubric

    return {
        "job_id": job_id,
        "jd_profile": jd_profile,
    }


@router.get("/{job_id}")
async def get_job(job_id: str, db: Session = Depends(get_db)):
    """
    获取岗位详情 (含解析结果)。

    返回: 岗位的原始文本 + 结构化解析结果 + Rubric
    """
    job = crud.get_job(db, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="岗位不存在")

    return {
        "job_id": job.job_id,
        "title": job.title,
        "jd_text": job.jd_text,
        "jd_profile": job.jd_profile_json,
        "rubric": job.rubric_json,
    }


@router.get("/")
async def list_jobs(db: Session = Depends(get_db)):
    """获取所有岗位列表。"""
    jobs = crud.get_all_jobs(db)
    return [
        {
            "job_id": j.job_id,
            "title": j.title,
            "has_profile": j.jd_profile_json is not None,
            # 匹配页只需要提示当前条件数量，不把整份文案或档案带入列表。
            "screening_count": sum(len((j.jd_profile_json or {}).get(key) or [])
                                   for key in ("required_skills", "preferred_skills")),
        }
        for j in jobs
    ]


@router.patch("/{job_id}")
async def update_job_title(
    job_id: str,
    request: JobTitleUpdateRequest,
    db: Session = Depends(get_db),
):
    """人工修改岗位名称，并同步更新结构化 JD 中的 job_title。"""
    # Pydantic 负责长度校验；这里再去掉用户无意输入的首尾空格。
    clean_title = request.title.strip()
    if not clean_title:
        raise HTTPException(status_code=400, detail="岗位名称不能为空")

    job = crud.update_job_title(db, job_id, clean_title)
    if not job:
        raise HTTPException(status_code=404, detail="岗位不存在")

    return {
        "job_id": job.job_id,
        "title": job.title,
        "jd_profile": job.jd_profile_json,
        "message": "岗位名称已更新",
    }


@router.delete("/{job_id}")
async def delete_job_endpoint(job_id: str, db: Session = Depends(get_db)):
    """删除岗位及其关联的匹配结果。"""
    if crud.delete_job(db, job_id):
        return {"message": "岗位已删除", "job_id": job_id}
    raise HTTPException(status_code=404, detail="岗位不存在")
