"""待测系统适配器：关键词、LLM、固定 RAG、ReAct、真实 API 和原始结果回放。"""

import asyncio
import time
from typing import Any

from evaluation.dataset import read_jsonl
from evaluation.models import CaseInput, Prediction


class ReplayTarget:
    """从 JSONL 回放逐例原始输出；缺一次运行就报错，不能挑成功结果汇总。"""

    def __init__(self, path):
        """输入预测 JSONL 路径，检查重复键后建立索引。"""
        self.predictions = {}
        for row in read_jsonl(path):
            prediction = Prediction.model_validate(row)
            key = (prediction.case_id, prediction.repetition)
            if key in self.predictions:
                raise ValueError(f"回放预测重复: {key}")
            self.predictions[key] = prediction

    async def __call__(self, case: CaseInput, repetition: int) -> Prediction:
        """保持原始业务输出与耗时，供人工复核后重新计算同一次实验。"""
        key = (case.case_id, repetition)
        if key not in self.predictions:
            raise ValueError(f"回放预测缺失: {key}")
        return self.predictions[key].model_copy(deep=True)


async def _profiles(case: CaseInput, parse_inputs: bool):
    """选择真实解析或提供的画像；未要求解析时绝不把 gold 字段补成预测。"""
    if parse_inputs:
        from app.agents.jd_agent import analyze_jd
        from app.agents.resume_agent import parse_resume
        jd = await analyze_jd(case.jd_text)
        profiles = []
        # 逐份解析便于定位问题，也避免冒烟测评突然给本地模型施加高并发。
        for candidate in case.candidates:
            profiles.append(await parse_resume(candidate.resume_text, candidate.candidate_id))
        return jd, profiles
    if case.jd_profile is None or any(candidate.profile is None for candidate in case.candidates):
        raise ValueError("缺少系统输入画像；请提供 profile 或使用 --parse-inputs")
    jd = dict(case.jd_profile)
    profiles = [dict(candidate.profile, candidate_id=candidate.candidate_id) for candidate in case.candidates]
    return jd, profiles


def make_stage_target(name: str, parse_inputs: bool = False, full_pool: bool = False):
    """构建隔离于人工标签的阶段实验；full_pool 用于测粗筛导致的质量损失。"""
    async def run(case: CaseInput, repetition: int, retriever=None) -> Prediction:
        """输入一份公开案例，运行当前业务函数，返回未经人工打分的预测。"""
        from app.services.pre_screening import pre_screen_candidates
        started = time.perf_counter()
        jd, profiles = await _profiles(case, parse_inputs)
        pool_size = len(profiles) if full_pool else min(len(profiles), max(case.k * 3, 15))
        recalled = pre_screen_candidates(jd, profiles, top_k=pool_size)
        common = {
            "case_id": case.case_id, "repetition": repetition,
            "scope": "ranking_stage", "status": "stage_completed",
            "prescreened_ids": [profile["candidate_id"] for profile in recalled],
            "candidate_profiles": {profile["candidate_id"]: profile for profile in profiles},
            "jd_profile": jd, "profiles_parsed": parse_inputs,
            "metadata": {"prescreening_observed": True, "retrieval_observed": False, "profile_source": "live_parse" if parse_inputs else "provided"},
        }
        if name == "parsing":
            return Prediction(**common, duration_seconds=time.perf_counter() - started)
        if name == "keyword":
            top = recalled[:case.k]
            # 基线阈值明确固定为当前关键词分 65，不使用人工标签来决定名单。
            return Prediction(**common, ranked_ids=[p["candidate_id"] for p in top],
                              shortlist=[p["candidate_id"] for p in top if p.get("_prescore", 0) >= 65],
                              duration_seconds=time.perf_counter() - started)
        from app.agents.match_agent import batch_match_candidates
        from app.agents.ranking_agent import rank_candidates
        evidence, runs = {}, []
        if name in {"fixed_rag", "react"}:
            texts = {candidate.candidate_id: candidate.resume_text for candidate in case.candidates}
            # 显式索引到本次案例独占集合，不修改业务全局变量。
            for profile in recalled:
                cid = profile["candidate_id"]
                await asyncio.to_thread(retriever.index, texts[cid], cid, f"evaluation:{case.case_id}")
            common["metadata"]["retrieval_observed"] = True
            if name == "fixed_rag":
                for profile in recalled:
                    cid = profile["candidate_id"]
                    evidence[cid] = await asyncio.to_thread(retriever.fixed_search, jd, cid)
            else:
                from app.agents.evidence_agent import run_evidence_agent
                from app.utils.config import settings
                semaphore = asyncio.Semaphore(settings.evidence_agent.candidate_concurrency)
                async def collect(profile):
                    """运行真实 ReAct Agent，仅将搜索依赖替换为独占评测索引。"""
                    async with semaphore:
                        return await run_evidence_agent(jd_profile=jd, candidate_profile=profile, search_fn=retriever.search)
                run_models = await asyncio.gather(*(collect(profile) for profile in recalled))
                evidence = {result.candidate_id: result.evidence for result in run_models}
                runs = [run.model_dump() for run in run_models]
                if any(run["status"] == "needs_human_review" for run in runs):
                    common["status"] = "evidence_agent_needs_review"
                    return Prediction(**common, retrieved_evidence=evidence, agent_runs=runs,
                                      duration_seconds=time.perf_counter() - started)
        matches = await batch_match_candidates(jd_profile=jd, candidate_profiles=recalled,
                                               evidence_by_candidate=evidence, rubric=jd.get("rubric"))
        ranking = await rank_candidates(matches, limit=case.k)
        common["metadata"]["ranking_explanation"] = ranking.get("explanation", "")
        return Prediction(**common, matches=matches, retrieved_evidence=evidence, agent_runs=runs,
                          ranked_ids=[p["candidate_id"] for p in ranking["ranked_candidates"]],
                          shortlist=ranking["shortlist"], duration_seconds=time.perf_counter() - started)
    async def isolated_run(case: CaseInput, repetition: int) -> Prediction:
        """成功后清理独占集合；失败/超时保留随机集合，避免与未结束线程竞态。"""
        from evaluation.retrieval import EvaluationRetriever
        retriever = EvaluationRetriever()
        isolated_run.evaluation_collection = retriever.collection
        try:
            prediction = await run(case, repetition, retriever)
        except BaseException:
            # 独占集合可在确认任务/线程结束后手动清理，不接触业务集合。
            raise
        prediction.metadata.update(evaluation_collection=retriever.collection, logical_search_calls=retriever.search_calls,
                                   embedding_batches=retriever.embedding_batches)
        try:
            await asyncio.wait_for(asyncio.to_thread(retriever.close), timeout=5)
            prediction.metadata["index_cleanup"] = "completed"
        except Exception as exc:
            prediction.metadata["index_cleanup"] = type(exc).__name__
        return prediction
    return isolated_run if name in {"fixed_rag", "react"} else run


class WorkflowAPITarget:
    """针对已准备好的隔离评测服务运行真实工作流；默认停在人工审核。"""

    def __init__(self, base_url: str, client=None, poll_interval: float = 0.5):
        """可注入 HTTP 客户端用于测试，线上客户端由 __call__ 自动关闭。"""
        self.base_url, self.client, self.poll_interval = base_url.rstrip("/"), client, poll_interval

    async def __call__(self, case: CaseInput, repetition: int) -> Prediction:
        """先校验服务候选池和原文，再启动任务并轮询到审核/失败终点。"""
        import httpx
        if self.client is not None:
            return await self._run(self.client, case, repetition)
        async with httpx.AsyncClient(base_url=self.base_url, timeout=30) as client:
            return await self._run(client, case, repetition)

    async def _run(self, client, case: CaseInput, repetition: int) -> Prediction:
        """不自动上传到业务库、不自动批准名单，拒绝被非测试候选人污染的结果。"""
        started = time.perf_counter()
        async def request(method, path, **kwargs):
            """只暴露状态码，不把错误页中的地址、凭据或业务数据直接写进异常。"""
            response = await client.request(method, path, **kwargs)
            if response.status_code >= 400:
                raise RuntimeError(f"工作流 API 请求失败，HTTP {response.status_code}")
            return response.json()

        job = await request("GET", f"/jobs/{case.job_id}")
        if " ".join(str(job.get("jd_text", "")).split()) != " ".join(case.jd_text.split()):
            raise ValueError("API 岗位原文与数据集不一致")
        candidates = await request("GET", "/resumes/")
        eligible = {row["candidate_id"] for row in candidates if row.get("has_profile") or row.get("profile")}
        if eligible != {candidate.candidate_id for candidate in case.candidates}:
            raise ValueError("API 候选池与数据集不一致；请使用独立评测数据库")
        profiles = {}
        for candidate in case.candidates:
            record = await request("GET", f"/resumes/{candidate.candidate_id}")
            if " ".join(str(record.get("resume_text", "")).split()) != " ".join(candidate.resume_text.split()):
                raise ValueError("API 简历原文与数据集不一致")
            if record.get("profile"):
                profiles[candidate.candidate_id] = record["profile"]
        initial = await request("POST", "/workflow/run", json={"job_id": case.job_id, "limit": case.k})
        thread_id = initial["thread_id"]
        while True:
            response = await request("GET", f"/workflow/{thread_id}/state")
            if response.get("status") not in {"queued", "running"}:
                break
            await asyncio.sleep(self.poll_interval)
        # 再读取一次，验证结果可从状态接口重新取出，而不只相信启动请求的返回值。
        saved = await request("GET", f"/workflow/{thread_id}/state")
        ranking = response.get("ranking", {})
        runs = response.get("agent_runs", [])
        retrieved = {run["candidate_id"]: run.get("evidence", []) for run in runs}
        return Prediction(
            case_id=case.case_id, repetition=repetition, scope="workflow", status=response.get("status", "failed"),
            ranked_ids=[item["candidate_id"] for item in ranking.get("ranked_candidates", [])],
            shortlist=ranking.get("shortlist", []), matches=response.get("match_results", []),
            prescreened_ids=list(retrieved), retrieved_evidence=retrieved, agent_runs=runs,
            human_review_status=response.get("human_review_status", ""),
            selected_candidate_ids=response.get("selected_candidate_ids", []),
            jd_profile={**(job.get("jd_profile") or {}), "rubric": job.get("rubric") or {}},
            candidate_profiles=profiles,
            thread_id=thread_id, persisted=None,
            state_readback_verified=saved.get("status") == response.get("status") and saved.get("ranking") == response.get("ranking"),
            errors=response.get("errors", []), duration_seconds=time.perf_counter() - started,
            metadata={"prescreening_observed": bool(runs), "retrieval_observed": bool(runs),
                      "ranking_explanation": ranking.get("explanation", ""),
                      "persistence_check": "same_process_state_readback; restart recovery requires separate integration test"},
        )
