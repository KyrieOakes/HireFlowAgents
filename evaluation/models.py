"""评测数据契约：严格检查标签、案例、预测与复核记录，拒绝静默补零。"""

import math
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    """所有评测结构的基类；未知字段通常是拼写错误，应立即报错。"""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    @model_validator(mode="after")
    def finite_json(self):
        """Any 字段也不能藏 NaN/Infinity，否则严格 JSON 报告无法复现。"""
        def check(value):
            """递归检查任意结构，不打印输入内容。"""
            if isinstance(value, float) and not math.isfinite(value):
                raise ValueError("评测数据不得包含 NaN 或 Infinity")
            if isinstance(value, dict):
                for item in value.values():
                    check(item)
            elif isinstance(value, list):
                for item in value:
                    check(item)
        check(self.model_dump())
        return self


class Manifest(StrictModel):
    """数据集来源和口径；smoke 数据永远不能被报告成正式 benchmark。"""

    dataset_id: str = Field(min_length=1)
    version: str = Field(min_length=1)
    purpose: Literal["framework_smoke", "benchmark"]
    annotation_source: Literal["synthetic_assertions", "developer", "human_reviewed"]
    description: str
    aliases: dict[str, str] = Field(default_factory=dict)
    cases_file: str = "cases.jsonl"
    human_reviewed_facets: list[Literal["ranking", "parsing", "evidence"]] = Field(default_factory=list)


class CandidateInput(StrictModel):
    """目标系统可见的简历输入；不包含相关度标签和人工期望答案。"""

    candidate_id: str = Field(min_length=1)
    identity_group: str = Field(min_length=1)
    document_group: str = Field(min_length=1)
    resume_text: str = Field(min_length=1)
    profile: dict[str, Any] | None = None


class CaseInput(StrictModel):
    """传给待测系统的公开输入，避免适配器误读人工标签。"""

    case_id: str = Field(min_length=1)
    job_id: str = Field(min_length=1)
    split: Literal["smoke", "dev", "test", "challenge"]
    family: str = Field(min_length=1)
    template_group: str = Field(min_length=1)
    jd_text: str = Field(min_length=1)
    jd_profile: dict[str, Any] | None = None
    candidates: list[CandidateInput] = Field(min_length=1)
    k: int = Field(default=5, ge=1)

    @model_validator(mode="after")
    def unique_candidates(self):
        """同一岗位不能重复计算一个人，否则排序指标会被重复 ID 抬高。"""
        ids = [candidate.candidate_id for candidate in self.candidates]
        if len(ids) != len(set(ids)):
            raise ValueError("同一案例中 candidate_id 不得重复")
        return self


class PairLabel(StrictModel):
    """人工匹配标签：等级仅表示面试相关性，不是录用决定。"""

    grade: int = Field(ge=0, le=3, strict=True)
    rationale: str = Field(min_length=1)
    requirement_status: dict[str, Literal["met", "unmet", "unknown"]] = Field(default_factory=dict)


class GoldEvidence(StrictModel):
    """以原文事实片段作为检索标准，不把某种 chunk 切法写死为标准答案。"""

    fact_id: str = Field(min_length=1)
    candidate_id: str
    requirement_id: str
    text: str = Field(min_length=1)


class Acceptance(StrictModel):
    """运行前约定的单任务门槛；未填写的质量门槛不自动推断。"""

    min_precision: float | None = Field(default=None, ge=0, le=1)
    min_recall: float | None = Field(default=None, ge=0, le=1)
    min_faithfulness: float | None = Field(default=None, ge=0, le=1)
    required_candidate_ids: list[str] = Field(default_factory=list)
    require_human_approval: bool = True


class EvalCase(CaseInput):
    """评测器可见的完整案例；public_input 只向目标系统暴露公开输入。"""

    labels: dict[str, PairLabel]
    annotation_status: Literal["synthetic", "draft", "reviewed", "adjudicated"]
    reviewers: list[str] = Field(default_factory=list)
    gold_jd_fields: dict[str, Any] = Field(default_factory=dict)
    gold_candidate_fields: dict[str, dict[str, Any]] = Field(default_factory=dict)
    gold_evidence: list[GoldEvidence] = Field(default_factory=list)
    acceptance: Acceptance = Field(default_factory=Acceptance)

    def public_input(self) -> CaseInput:
        """复制公开字段，让基线、LLM 和工作流适配器拿不到 gold。"""
        return CaseInput.model_validate({key: getattr(self, key) for key in CaseInput.model_fields})

    @model_validator(mode="after")
    def complete_labels(self):
        """标签必须覆盖全候选池；缺标签时直接失败，不能默认不相关。"""
        ids = {candidate.candidate_id for candidate in self.candidates}
        if set(self.labels) != ids:
            raise ValueError("labels 必须恰好覆盖全部候选人")
        if not set(self.gold_candidate_fields) <= ids:
            raise ValueError("解析标签包含案例之外的候选人")
        if not set(self.acceptance.required_candidate_ids) <= ids:
            raise ValueError("验收名单包含案例之外的候选人")
        if any(self.labels[cid].grade < 2 for cid in self.acceptance.required_candidate_ids):
            raise ValueError("必保留候选人必须具有至少 2 级人工相关度")
        if len(self.acceptance.required_candidate_ids) > self.k:
            raise ValueError("必保留人数不能超过推荐预算 k")
        by_id = {candidate.candidate_id: candidate for candidate in self.candidates}
        facts: set[str] = set()
        for fact in self.gold_evidence:
            if fact.fact_id in facts or fact.candidate_id not in ids:
                raise ValueError("证据 fact_id 重复或 candidate_id 非法")
            facts.add(fact.fact_id)
            if " ".join(fact.text.split()) not in " ".join(by_id[fact.candidate_id].resume_text.split()):
                raise ValueError("gold 证据必须来自对应候选人的原文")
        return self


class Prediction(StrictModel):
    """一次系统输出；阶段结果与工作流交付结果使用不同 scope。"""

    case_id: str
    repetition: int = Field(default=1, ge=1)
    scope: Literal["ranking_stage", "workflow"] = "ranking_stage"
    status: str
    ranked_ids: list[str] = Field(default_factory=list)
    shortlist: list[str] = Field(default_factory=list)
    prescreened_ids: list[str] = Field(default_factory=list)
    matches: list[dict[str, Any]] = Field(default_factory=list)
    jd_profile: dict[str, Any] | None = None
    candidate_profiles: dict[str, dict[str, Any]] = Field(default_factory=dict)
    profiles_parsed: bool = False
    retrieved_evidence: dict[str, list[dict[str, Any]]] = Field(default_factory=dict)
    agent_runs: list[dict[str, Any]] = Field(default_factory=list)
    human_review_status: str = ""
    selected_candidate_ids: list[str] = Field(default_factory=list)
    thread_id: str | None = None
    persisted: bool | None = None
    state_readback_verified: bool | None = None
    errors: list[str] = Field(default_factory=list)
    duration_seconds: float = Field(default=0, ge=0)
    input_tokens: int | None = Field(default=None, ge=0)
    output_tokens: int | None = Field(default=None, ge=0)
    cost: float | None = Field(default=None, ge=0)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def match_shapes(self):
        """先拦截损坏字段类型，业务分数和推荐逻辑留给独立契约评估。"""
        for match in self.matches:
            if not isinstance(match.get("candidate_id"), str):
                raise ValueError("匹配结果必须包含字符串 candidate_id")
            for field in ("strengths", "risks"):
                value = match.get(field, [])
                if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
                    raise ValueError("优势和风险必须是字符串列表")
            evidence = match.get("evidence", [])
            if not isinstance(evidence, list) or any(not isinstance(item, dict) for item in evidence):
                raise ValueError("evidence 必须是对象列表")
            if any(not isinstance(item.get("metadata", {}), dict) for item in evidence):
                raise ValueError("证据 metadata 必须为对象")
        return self


class ClaimReview(StrictModel):
    """复核绑定预测哈希与断言 ID；显式标记人工、AI 或未声明来源。"""

    case_id: str
    repetition: int = Field(ge=1)
    prediction_hash: str
    candidate_id: str
    claim_id: str
    verdict: Literal["supported", "unsupported", "not_applicable"] | None = None
    reviewer: str = ""
    reason: str = ""
    critical: bool = False
    text: str = ""
    fields: list[str] = Field(default_factory=list)
    reviewer_type: Literal["human", "ai", "unspecified"] = "unspecified"
    reviewer_model: str = ""
    rubric_version: str = ""
    source_excerpts: list[str] = Field(default_factory=list)
    issue_type: str = ""

    @model_validator(mode="after")
    def reviewed_by_person(self):
        """已评分需说明来源与理由；AI 复核还必须声明模型/会话来源。"""
        if self.verdict is not None and (not self.reviewer.strip() or not self.reason.strip()):
            raise ValueError("已评分的断言必须填写 reviewer 和 reason")
        if self.verdict is not None and self.reviewer_type == "ai" and not self.reviewer_model.strip():
            raise ValueError("AI 复核必须填写 reviewer_model，不能冒充独立人工")
        return self
