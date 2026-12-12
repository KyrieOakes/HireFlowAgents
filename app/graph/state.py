"""
app/graph/state.py
==================
LangGraph 全局共享状态定义。

HiringState 是整个工作流的"数据总线"。
每个 Agent 节点只负责读写自己对应的字段，
所有节点通过这个共享字典传递数据。

LangGraph 的 StateGraph 会在每个节点执行后自动合并返回的字典。
"""

from typing import List, Dict, Any, TypedDict


class HiringState(TypedDict):
    """
    招聘工作流的全局共享状态。

    每个字段对应工作流中某一阶段产生的数据。
    TypedDict 是 Python 类型提示的一种，用于定义字典的键和值的类型。
    这个类型定义让 IDE 可以给出自动补全提示，也能在运行时做类型检查。
    """

    # ---- 岗位相关 ----
    # job_id: 岗位的唯一标识符 (字符串)
    job_id: str
    # progress_run_id: 当前后台任务 ID，用于把节点真实进度推送到 SSE
    progress_run_id: str
    # jd_text: 用户上传的原始岗位描述全文
    jd_text: str
    # jd_profile: JD Agent 解析后的结构化岗位信息 (JSON 字典)
    jd_profile: Dict[str, Any]
    # requested_limit: 用户要求最终精排的人数，0 表示全部候选人
    requested_limit: int
    # total_candidates: 数据库中已经解析完成的候选人总数
    total_candidates: int
    # prescreened_count: 关键词粗筛阶段进入候选池的人数
    prescreened_count: int
    # 保留本轮初筛与纯关键词的差异，避免恢复任务时拿新简历重算旧名单。
    screening: Dict[str, Any]

    # ---- 简历相关 ----
    # resume_texts: 上传的简历文本列表, 每个元素包含 candidate_id, text, filename
    # 格式: [{"candidate_id": "xxx", "text": "简历全文...", "filename": "xxx.pdf"}, ...]
    resume_texts: List[Dict[str, str]]
    # candidate_profiles: Resume Agent 解析后的候选人信息列表
    candidate_profiles: List[Dict[str, Any]]

    # ---- RAG 检索相关 ----
    # resume_chunks: 简历文本切分后的 chunk 列表，每个 chunk 包含文本和来源页码
    resume_chunks: List[Dict[str, Any]]
    # retrieved_evidence: 检索到的证据，key 是候选人 ID，value 是该候选人的证据列表
    retrieved_evidence: Dict[str, List[Dict[str, Any]]]
    # evidence_agent_runs: 每个候选人的 ReAct Tool Calling 轨迹和停止原因
    evidence_agent_runs: List[Dict[str, Any]]
    # evidence_interventions: 工具重试耗尽后需要人工选择的结构化问题
    evidence_interventions: List[Dict[str, Any]]
    # evidence_review_status: 证据人工节点的选择，用于条件路由
    evidence_review_status: str

    # ---- 匹配和排序 ----
    # match_results: Match Agent 对每个候选人的评分结果列表
    match_results: List[Dict[str, Any]]
    # ranking_results: Ranking Agent 的完整结果，包含 ranked_candidates 和 shortlist
    ranking_results: Dict[str, Any]

    # ---- 面试相关 ----
    # selected_candidate_ids: 人工审核后选中的候选人 ID 列表
    selected_candidate_ids: List[str]
    # interview_questions: 面试问题，key 是候选人 ID，value 是该候选人的问题列表
    interview_questions: Dict[str, List[Dict[str, Any]]]

    # ---- 面试评价 ----
    # interview_feedback: 面试反馈文本，key 是候选人 ID，value 是反馈文字
    interview_feedback: Dict[str, str]
    # final_evaluations: 最终评价结果，key 是候选人 ID，value 是结构化评价
    final_evaluations: Dict[str, Dict[str, Any]]

    # ---- 邮件 ----
    # email_drafts: 邮件草稿，key 是类型(如 "invite"/"reject")，value 包含标题和正文
    email_drafts: Dict[str, Dict[str, str]]

    # ---- 流程控制 ----
    # human_review_status: 人工审核状态 ("pending"/"approved"/"rejected")
    human_review_status: str
    # errors: 流程中收集的错误信息列表
    errors: List[str]
