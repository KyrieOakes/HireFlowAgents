"""评测展示回归：AI身份保留、指标与逐条判定一致、快照来源和范围可追溯。"""

import asyncio
import json
from pathlib import Path

import pytest

from evaluation.dataset import load_dataset
from evaluation.evaluators import evidence_metrics
from evaluation.models import ClaimReview, Prediction
from evaluation.publish_dashboard import build_snapshot, read_report


ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def sources():
    """从已发布的合成快照读取版本化来源，不依赖被Git忽略的运行目录。"""
    root = ROOT / "evaluation/published/sources"
    return root, {name: root / f"{name}.json" for name in ["baseline", "before", "after"]}


@pytest.fixture
def reviewed_case(sources):
    """AI复核只对应一个真实模型合成案例，不扩展到整个48对数据集。"""
    root, _ = sources
    report = read_report(root / "reviewed.json")
    case = next(case for case in load_dataset(ROOT / "evaluation/datasets/smoke")[1] if case.case_id == "insufficient")
    prediction = Prediction.model_validate(report["cases"][0]["prediction"])
    reviews = [ClaimReview.model_validate(row) for row in report["claim_review_queue"]]
    return case, prediction, reviews


def test_ai_review_is_not_human_gold(reviewed_case):
    """完整AI复核产生带来源的语义指标，同时人工忠实度仍未知。"""
    case, prediction, reviews = reviewed_case
    metrics, queue = evidence_metrics(case, prediction, reviews)
    assert metrics["faithfulness"] == pytest.approx(25 / 57)
    assert metrics["assessment_method"] == "ai"
    assert metrics["reviewer_counts"] == {"human": 0, "ai": 57, "unspecified": 0}
    assert metrics["human_faithfulness"] is None
    assert metrics["critical_unsupported"] == 31
    assert all(row["reviewer_type"] == "ai" and row["source_excerpts"] for row in queue)


def test_legacy_review_does_not_default_to_human(reviewed_case):
    """兼容旧复核格式，但缺失身份信息时只能标为未声明。"""
    case, prediction, reviews = reviewed_case
    legacy = [ClaimReview.model_validate({key: value for key, value in review.model_dump().items()
                                         if key not in {"reviewer_type", "reviewer_model"}}) for review in reviews]
    metrics, _ = evidence_metrics(case, prediction, legacy)
    assert metrics["assessment_method"] == "unspecified"
    assert metrics["human_faithfulness"] is None


def test_ai_requires_model_attribution(reviewed_case):
    """AI复核必须声明具体会话/模型来源，而非借用人工字段。"""
    payload = reviewed_case[2][0].model_dump()
    payload["reviewer_model"] = ""
    with pytest.raises(ValueError, match="reviewer_model"):
        ClaimReview.model_validate(payload)


def test_snapshot_reconciles_review_and_dataset(sources):
    """指标、复核条数和可读数据集来自同一来源。"""
    root, references = sources
    snapshot = build_snapshot(ROOT, root / "reviewed.json", references)
    assert snapshot["review"]["supported"] == 25
    assert snapshot["review"]["unsupported"] == 32
    assert snapshot["scope"]["dataset_pairs"] == 48
    assert snapshot["scope"]["reviewed_candidates"] == 6
    assert len(snapshot["reviews"]) == 57
    assert snapshot["scope"]["formal_labels"] is False
    assert snapshot["comparison"]["before"]["score_issues"] == 6
    assert snapshot["comparison"]["after"]["score_issues"] == 0


def test_publish_rejects_metric_tampering(tmp_path, sources):
    """显示卡片不能与逐条判定分离后手工改成高分。"""
    root, references = sources
    payload = json.loads((root / "reviewed.json").read_text())
    payload["cases"][0]["evidence"]["faithfulness"] = .99
    path = tmp_path / "tampered.json"
    path.write_text(json.dumps(payload))
    with pytest.raises(ValueError, match="不一致"):
        build_snapshot(ROOT, path, references)


def test_publish_does_not_copy_private_benchmark(tmp_path, sources):
    """公开展示构建不自动复制正式/私人候选人报告。"""
    root, _ = sources
    payload = json.loads((root / "reviewed.json").read_text())
    payload["dataset"]["purpose"] = "benchmark"
    path = tmp_path / "private.json"
    path.write_text(json.dumps(payload))
    with pytest.raises(ValueError, match="合成"):
        read_report(path)


def test_publish_rejects_unreviewed_or_human_mislabel(tmp_path, sources):
    """该展示版本声明AI复核，缺项或被改成人工身份必须拒绝发布。"""
    root, references = sources
    payload = json.loads((root / "reviewed.json").read_text())
    payload["claim_review_queue"][0]["reviewer_type"] = "human"
    path = tmp_path / "mislabel.json"
    path.write_text(json.dumps(payload))
    with pytest.raises(ValueError, match="AI复核来源"):
        build_snapshot(ROOT, path, references)
