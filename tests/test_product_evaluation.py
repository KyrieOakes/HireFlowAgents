"""产品评测回归：覆盖错误分母、标注泄漏、无证据高分、回放与真实 API 适配。"""

import asyncio
import csv
import json
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from evaluation.annotate import apply_annotations, export_annotations
from evaluation.cli import main
from evaluation.compare import compare_reports
from evaluation.dataset import load_dataset
from evaluation.evaluators import contract_issues, evaluate_prediction, evidence_metrics, prediction_hash
from evaluation.metrics import parsing_metrics, ranking_metrics
from evaluation.models import ClaimReview, EvalCase, Manifest, Prediction
from evaluation.runner import run_experiment, write_report
from evaluation.targets import ReplayTarget, WorkflowAPITarget, make_stage_target


DATASET = Path(__file__).resolve().parents[1] / "evaluation/datasets/smoke"


@pytest.fixture
def dataset():
    """每次返回独立 Pydantic 对象，避免测试间修改污染。"""
    return load_dataset(DATASET)


@pytest.fixture
def case(dataset):
    """常规十八人候选池，其中前五人符合人工断言。"""
    return dataset[1][0]


@pytest.fixture
def prediction(case):
    """从显式合成回放夹具取一份输出，不表示真实模型运行。"""
    return ReplayTarget(DATASET / "predictions.jsonl").predictions[(case.case_id, 1)].model_copy(deep=True)


def write_dataset(tmp_path, manifest, cases):
    """将测试对象写进独立临时目录，供校验器读取真实文件。"""
    tmp_path.mkdir(exist_ok=True)
    (tmp_path / "manifest.json").write_text(manifest.model_dump_json())
    (tmp_path / "cases.jsonl").write_text("".join(case.model_dump_json() + "\n" for case in cases))
    return tmp_path


def test_smoke_is_never_formal_and_target_cannot_read_gold(dataset):
    """合成样例不被标成正式成绩，系统输入也不携带标签。"""
    manifest, cases, _, formal = dataset
    assert formal is False
    assert sum(len(case.candidates) for case in cases) == 48
    assert "labels" not in cases[0].public_input().model_dump()
    assert "acceptance" not in cases[0].public_input().model_dump()


def test_dataset_rejects_missing_labels(case):
    """未标注候选人不能被默认为不相关。"""
    payload = case.model_dump()
    payload["labels"].pop(case.candidates[-1].candidate_id)
    with pytest.raises(ValueError, match="覆盖"):
        EvalCase.model_validate(payload)


def test_dataset_detects_leakage_before_split_filter(tmp_path, dataset):
    """即使只选择 test，也要发现身份/文档模板与 dev 的重叠。"""
    manifest, cases, _, _ = dataset
    first, second = cases[:2]
    first.split, second.split = "dev", "test"
    second.candidates[0].identity_group = first.candidates[0].identity_group
    directory = write_dataset(tmp_path, manifest, [first, second])
    with pytest.raises(ValueError, match="泄漏"):
        load_dataset(directory, split="test")


def test_unreviewed_benchmark_requires_opt_in(tmp_path, dataset):
    """正式 benchmark 的未审标签必须显式选择试跑，不能自动放行。"""
    manifest, cases, _, _ = dataset
    manifest.purpose = "benchmark"
    directory = write_dataset(tmp_path, manifest, cases)
    with pytest.raises(ValueError, match="人工标注"):
        load_dataset(directory)
    assert load_dataset(directory, allow_unreviewed=True)[-1] is False


@pytest.mark.parametrize("ids", [["a", "a"], ["unknown"]])
def test_rankings_reject_duplicates_and_unknowns(ids):
    """重复人选或池外人选不能提高 P@K。"""
    with pytest.raises(ValueError):
        ranking_metrics(ids, {"a": 3, "b": 0}, 2)


def test_ranking_short_outputs_and_zero_relevance():
    """少返回仍使用固定 K；没有合格者时召回不适用，零 gain 时 NDCG 不适用。"""
    scores = ranking_metrics(["a"], {"a": 3, "b": 2, "c": 0}, 3)
    assert scores["precision_at_k"] == pytest.approx(1 / 3)
    assert scores["recall_at_k"] == .5
    zero = ranking_metrics([], {"a": 0}, 5)
    assert zero["ndcg_at_k"] is None and zero["recall_at_k"] is None
    tied = ranking_metrics(["b", "a"], {"a": 3, "b": 3}, 2)
    assert tied["ndcg_at_k"] == 1


def test_all_rejected_cannot_pass_despite_perfect_p_at_k(case, prediction):
    """复现旧报告的业务漏洞：排名看似正确，全部拒荐仍应判质量失败。"""
    prediction.shortlist = []
    row, _ = evaluate_prediction(case, prediction, {}, [])
    assert row["ranking"]["precision_at_k"] == 1
    assert row["quality_pass"] is False


def test_insufficient_supply_uses_actual_shortlist(dataset):
    """只有两名合格者时，正确推荐两人不因未凑满五人而失败。"""
    case = dataset[1][-1]
    prediction = asyncio.run(make_stage_target("keyword")(case.public_input(), 1))
    row, _ = evaluate_prediction(case, prediction, {}, [])
    assert row["ranking"]["precision_at_k"] == .4
    assert row["ranking"]["shortlist_precision"] == 1
    assert row["quality_pass"] is True


def test_score_and_human_completion_contract(case, prediction):
    """总分与维度不一致、未经人工确认的 completed 都不能被当成成功。"""
    prediction.matches[0]["total_score"] = 85
    prediction.scope, prediction.status, prediction.persisted = "workflow", "completed", True
    issues = contract_issues(case, prediction)
    assert any("维度之和" in issue for issue in issues)
    assert any("人工确认" in issue for issue in issues)
    row, _ = evaluate_prediction(case, prediction, {}, [])
    assert row["task_delivered"] is False


def test_pending_review_is_ready_not_delivered(case, prediction):
    """正常人工审核是产物就绪，但协作交付尚未结束。"""
    prediction.scope, prediction.status = "workflow", "pending_review"
    row, _ = evaluate_prediction(case, prediction, {}, [])
    assert row["artifact_ready"] is True and row["task_delivered"] is False


def test_source_match_is_not_faithfulness(case, prediction):
    """能找到原文不会被自动转换成语义忠实度满分。"""
    metrics, queue = evidence_metrics(case, prediction, [])
    assert metrics["citation_source_validity"] == 1
    assert metrics["faithfulness"] is None
    assert metrics["review_coverage"] == 0
    assert queue


def test_wrong_candidate_citation_is_invalid(case, prediction):
    """即便文本存在，声明另一个候选人的来源仍属无效引用。"""
    prediction.matches[0]["evidence"][0]["metadata"] = {"candidate_id": "OTHER"}
    metrics, _ = evidence_metrics(case, prediction, [])
    assert metrics["citation_source_validity"] < 1


def test_human_review_binds_prediction_and_requires_complete_review(case, prediction):
    """部分复核只显示复核覆盖率；全部复核才产生 faithfulness。"""
    _, queue = evidence_metrics(case, prediction, [])
    reviews = [ClaimReview.model_validate({**item, "verdict": "supported", "reviewer": "test-reviewer", "reason": "合成夹具中与原文一致"}) for item in queue]
    partial, _ = evidence_metrics(case, prediction, reviews[:1])
    assert partial["faithfulness"] is None
    complete, _ = evidence_metrics(case, prediction, reviews)
    assert complete["faithfulness"] == 1
    prediction.matches[0]["summary"] = "一个新的待核验断言"
    with pytest.raises(ValueError, match="哈希"):
        evidence_metrics(case, prediction, reviews)


def test_fourth_evidence_not_counted_as_consumed(case, prediction):
    """检索到但被前三条限制截掉的证据，不能算已被 Match 看到。"""
    fact = case.gold_evidence[0]
    prediction.retrieved_evidence[fact.candidate_id] = [{"text": "无关文本"}] * 3 + [{"text": fact.text}]
    metrics, _ = evidence_metrics(case, prediction, [])
    assert metrics["gold_span_recall"] > metrics["consumed_gold_span_recall_estimate"]


def test_parser_aliases_missing_and_empty_fields():
    """同义技能可对齐，漏字段计损失，空字段不伪造技能 F1。"""
    scores = parsing_metrics({"skills": ["JS"]}, {"skills": ["JavaScript"], "name": "某人", "email": None}, {"JS": "JavaScript"})
    assert scores["skill_micro_f1"] == 1
    assert scores["nonempty_field_accuracy"] == .5
    assert parsing_metrics({"skills": []}, {"skills": []}, {})["skill_micro_f1"] is None


def test_nonfinite_nested_model_output_rejected(case):
    """模型的任意嵌套结构含 NaN 时，报告仍应保持严格 JSON。"""
    with pytest.raises(ValueError, match="NaN"):
        Prediction(case_id=case.case_id, status="stage_completed", matches=[{"total_score": float("nan")}])


def test_failure_timeout_and_repetitions_keep_denominators(tmp_path, dataset):
    """失败保留分母，重复两次仍然只有两个独立岗位。"""
    manifest, cases, digest, formal = dataset
    async def target(case_input, repetition):
        """一类抛错、一类超时，覆盖两种真实失败路径。"""
        if case_input.case_id == cases[0].case_id:
            raise RuntimeError("此文本不应进入公开报告")
        await asyncio.sleep(.1)
    report = asyncio.run(run_experiment(manifest, cases[:2], digest, formal, target, "test", 2, .001, project_root=tmp_path))
    assert report["summary"]["attempted_runs"] == 4
    assert report["summary"]["unique_jobs"] == 2
    assert report["summary"]["failed_runs"] == 4
    assert report["summary"]["metrics"]["precision_at_k"]["macro_mean"] == 0
    assert "此文本不应" not in json.dumps(report, ensure_ascii=False)
    directory = write_report(report, tmp_path / "reports")
    assert len((directory / "predictions.jsonl").read_text().splitlines()) == 4


def test_replay_missing_attempt_is_failure_and_stale_reviews_rejected(tmp_path, dataset):
    """缺少一次预测不能挑成功记录，过期复核也不能被忽略。"""
    manifest, cases, digest, formal = dataset
    target = ReplayTarget(DATASET / "predictions.jsonl")
    report = asyncio.run(run_experiment(manifest, cases[:1], digest, formal, target, "replay", 2, project_root=tmp_path))
    assert report["summary"]["failed_runs"] == 1
    review = ClaimReview(case_id="missing", repetition=1, prediction_hash="old", candidate_id="old", claim_id="old")
    with pytest.raises(ValueError, match="过期"):
        asyncio.run(run_experiment(manifest, cases[:1], digest, formal, target, "replay", reviews=[review], project_root=tmp_path))


def test_stage_llm_uses_full_recall_pool_and_source_counts(case):
    """有界召回池全部送入 Match，最终只返回 K，降级源单独统计。"""
    async def match(**kwargs):
        """生成可控业务输出以检查适配器的数据流，而非检查模型效果。"""
        assert len(kwargs["candidate_profiles"]) == 15
        return [{"candidate_id": p["candidate_id"], "output_source": "rule_fallback"} for p in kwargs["candidate_profiles"]]
    async def rank(results, limit):
        """替身只保留数据流，真实排序逻辑由原项目测试覆盖。"""
        return {"ranked_candidates": results[:limit], "shortlist": [], "explanation": ""}
    with patch("app.agents.match_agent.batch_match_candidates", new=match), patch("app.agents.ranking_agent.rank_candidates", new=rank):
        prediction = asyncio.run(make_stage_target("llm")(case.public_input(), 1))
    assert len(prediction.ranked_ids) == 5 and len(prediction.matches) == 15
    row, _ = evaluate_prediction(case, prediction, {}, [])
    assert row["fallback_rate"] == 1


def test_api_preflight_poll_and_pending_review(case):
    """真实 HTTP 适配器的协议测试：校验池、轮询、读回，但不代替人批准。"""
    requests = []
    async def respond(request):
        """MockTransport 模拟服务协议，避免触碰开发数据库。"""
        requests.append((request.method, request.url.path))
        path = request.url.path
        if path == f"/jobs/{case.job_id}":
            data = {"jd_text": case.jd_text}
        elif path == "/resumes/":
            data = [{"candidate_id": c.candidate_id, "has_profile": True} for c in case.candidates]
        elif path.startswith("/resumes/"):
            cid = path.split("/")[-1]
            data = {"resume_text": next(c.resume_text for c in case.candidates if c.candidate_id == cid)}
        elif path == "/workflow/run":
            data = {"thread_id": "test-thread", "status": "queued"}
        else:
            data = {"status": "pending_review", "ranking": {"ranked_candidates": [], "shortlist": []}, "thread_id": "test-thread"}
        return httpx.Response(200, json=data)
    async def run():
        """客户端由测试关闭，避免资源泄漏。"""
        async with httpx.AsyncClient(base_url="http://test", transport=httpx.MockTransport(respond)) as client:
            return await WorkflowAPITarget("http://test", client)(case.public_input(), 1)
    prediction = asyncio.run(run())
    assert prediction.status == "pending_review" and prediction.state_readback_verified is True
    assert prediction.persisted is None
    assert not any(path.endswith("/resume") for _, path in requests)


def test_api_rejects_foreign_candidate_pool(case):
    """发现业务候选人混入时必须在创建工作流之前失败。"""
    async def respond(request):
        """若实现误触发 POST，直接让测试失败。"""
        assert request.method == "GET"
        data = {"jd_text": case.jd_text} if request.url.path.startswith("/jobs/") else [{"candidate_id": "OTHER", "has_profile": True}]
        return httpx.Response(200, json=data)
    async def run():
        """受控客户端不连接任何真实服务。"""
        async with httpx.AsyncClient(base_url="http://test", transport=httpx.MockTransport(respond)) as client:
            await WorkflowAPITarget("http://test", client)(case.public_input(), 1)
    with pytest.raises(ValueError, match="候选池"):
        asyncio.run(run())


def test_annotation_export_is_blank_and_import_requires_every_pair(tmp_path, dataset):
    """人工标注不能被合成答案预填；完整、有来源的标注才可另存。"""
    csv_path = tmp_path / "labels.csv"
    export_annotations(DATASET, csv_path)
    with csv_path.open(encoding="utf-8-sig", newline="") as stream:
        rows = list(csv.DictReader(stream))
    assert all(row["grade"] == "" for row in rows)
    with pytest.raises(ValueError, match="每行"):
        apply_annotations(DATASET, csv_path, tmp_path / "incomplete")
    lookup = {(case.case_id, cid): label.grade for case in dataset[1] for cid, label in case.labels.items()}
    for row in rows:
        row.update(grade=str(lookup[row["case_id"], row["candidate_id"]]), rationale="测试导入协议，非真实人工标注", reviewer="test-only")
    with csv_path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)
    apply_annotations(DATASET, csv_path, tmp_path / "reviewed")
    manifest, _, _, formal = load_dataset(tmp_path / "reviewed")
    assert formal is True and manifest.human_reviewed_facets == ["ranking"]


def test_cli_smoke_and_quality_exit_code(tmp_path):
    """默认命令无需外部服务，质量门槛失败能用于 CI 阻断。"""
    assert main(["--dataset", str(DATASET), "--output", str(tmp_path / "normal")]) == 0
    assert main(["--dataset", str(DATASET), "--output", str(tmp_path / "gate"), "--fail-on-quality"]) == 2


def test_comparison_requires_same_data_and_groups_repetitions(tmp_path, dataset):
    """实验比较不能混用数据版本，重复运行不扩大独立岗位数。"""
    manifest, cases, digest, formal = dataset
    report = asyncio.run(run_experiment(manifest, cases, digest, formal, make_stage_target("keyword"), "keyword", 2, project_root=tmp_path))
    compared = compare_reports(report, report, samples=20)
    assert compared["metrics"]["precision_at_k"]["applicable_jobs"] == 4
    assert compared["metrics"]["precision_at_k"]["delta_second_minus_first"] == 0
    different = {**report, "dataset": {**report["dataset"], "sha256": "changed"}}
    with pytest.raises(ValueError, match="指纹"):
        compare_reports(report, different)


def test_parsing_target_never_calls_match(case):
    """解析专项只调用 JD/Resume，避免测抽取时额外消耗精排调用。"""
    async def parse(text, candidate_id):
        """模拟解析输出，并保持接口的参数名称。"""
        return {"candidate_id": candidate_id, "name": "解析样例", "skills": ["Python"]}
    with patch("app.agents.jd_agent.analyze_jd", new=AsyncMock(return_value={"required_skills": ["Python"]})), patch(
        "app.agents.resume_agent.parse_resume", new=AsyncMock(side_effect=lambda resume_text, candidate_id: {"candidate_id": candidate_id, "name": "解析样例", "skills": ["Python"]})
    ), patch("app.agents.match_agent.batch_match_candidates", new=AsyncMock()) as matching:
        prediction = asyncio.run(make_stage_target("parsing", parse_inputs=True)(case.public_input(), 1))
    matching.assert_not_called()
    assert prediction.profiles_parsed and len(prediction.candidate_profiles) == 18


def test_rag_index_is_explicitly_isolated_and_cleaned(case, prediction):
    """固定 RAG 使用独立索引；不替换业务全局 collection，正常完成才清理。"""
    from app.services import rag_service
    from evaluation.retrieval import EvaluationRetriever
    original = rag_service.RESUME_COLLECTION
    backend = EvaluationRetriever()
    backend.index = lambda *args: []
    backend.fixed_search = lambda *args: [{"text": "受控证据"}]
    backend.close = lambda: None
    async def ranking(results, limit):
        """只检查调用和输入预算，不模拟真实模型质量。"""
        return {"ranked_candidates": results[:limit], "shortlist": [], "explanation": ""}
    with patch("evaluation.retrieval.EvaluationRetriever", return_value=backend), patch(
        "app.agents.match_agent.batch_match_candidates", new=AsyncMock(return_value=prediction.matches)
    ), patch("app.agents.ranking_agent.rank_candidates", new=ranking):
        result = asyncio.run(make_stage_target("fixed_rag")(case.public_input(), 1))
    assert rag_service.RESUME_COLLECTION == original
    assert result.metadata["evaluation_collection"].startswith("hireflow_eval_")
    assert result.metadata["index_cleanup"] == "completed"


def test_rag_failure_keeps_only_private_collection_name(tmp_path, dataset):
    """索引线程失败时不冒险删除可能仍在写入的集合，报告保留清理线索。"""
    from evaluation.retrieval import EvaluationRetriever
    backend = EvaluationRetriever()
    def failing_index(*args):
        """模拟索引网络异常。"""
        raise ConnectionError("内部地址不得出现在报告")
    backend.index = failing_index
    backend.close = lambda: pytest.fail("失败时不得与后台线程竞态清理")
    manifest, cases, digest, formal = dataset
    with patch("evaluation.retrieval.EvaluationRetriever", return_value=backend):
        report = asyncio.run(run_experiment(manifest, cases[:1], digest, formal, make_stage_target("fixed_rag"), "fixed_rag", project_root=tmp_path))
    metadata = report["cases"][0]["prediction"]["metadata"]
    assert metadata["evaluation_collection"] == backend.collection
    assert metadata["index_cleanup"] == "retained_after_failure"


def test_same_job_variants_do_not_inflate_independent_sample_count(tmp_path, dataset):
    """同一岗位的两个案例变体，统计时仍然只有一个独立岗位。"""
    manifest, cases, digest, formal = dataset
    cases[1].job_id = cases[0].job_id
    report = asyncio.run(run_experiment(manifest, cases[:2], digest, formal, make_stage_target("keyword"), "keyword", project_root=tmp_path))
    assert report["summary"]["unique_jobs"] == 1
    assert compare_reports(report, report, samples=20)["metrics"]["precision_at_k"]["applicable_jobs"] == 1


def test_normalized_formula_checked_independently(case, prediction):
    """新公式由独立评估器复算；篡改归一化结果仍会被发现。"""
    from app.services.scoring import normalize_match_result
    prediction.matches = [normalize_match_result(match) for match in prediction.matches]
    assert not contract_issues(case, prediction)
    prediction.matches[0]["total_score"] += 1
    assert any("公式不一致" in issue for issue in contract_issues(case, prediction))


def test_missing_acceptance_is_unassessed_not_automatic_pass(case):
    """有标签但未设门槛时，不能因返回了名单就宣称任务质量合格。"""
    from evaluation.models import Acceptance
    case.acceptance = Acceptance()
    prediction = asyncio.run(make_stage_target("keyword")(case.public_input(), 1))
    row, _ = evaluate_prediction(case, prediction, {}, [])
    assert row["quality_pass"] is None
