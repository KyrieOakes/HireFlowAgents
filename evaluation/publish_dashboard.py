"""从已验证的合成数据和实验发布可展示快照，供项目评测页只读浏览。"""

import argparse
import hashlib
import json
from collections import Counter
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from evaluation.dataset import load_dataset
from evaluation.evaluators import DIMENSION_LIMITS, citation_checks, evaluate_prediction, minimum_support, prediction_hash
from evaluation.models import ClaimReview, Prediction


CASE_COPY = {
    "regular": ("常规匹配", "技能与生产经历均有明确描述，检查正常排序。"),
    "semantic_recall": ("同义表达", "优先人选使用同义技术表达，检查关键词召回损失。"),
    "no_qualified": ("无合格人选", "关键词齐全但经历不达预设要求，检查错误推荐。"),
    "insufficient": ("合格人数不足", "六人中预设两人适合面试，检查是否合理少推荐。"),
}
ISSUE_COPY = {
    "missing_as_negative": "把未披露写成不具备",
    "profile_source_mismatch": "画像年限缺少原文依据",
    "unsupported_seniority": "年限或资历判断缺少依据",
    "capability_overreach": "从局部经历外推整体能力",
}


def read_report(path: Path) -> dict:
    """仅允许发布明确合成样例的报告，避免把私人报告误拷入前端。"""
    report = json.loads(path.read_text(encoding="utf-8"))
    if report.get("dataset", {}).get("purpose") != "framework_smoke" or report["dataset"].get("annotation_source") != "synthetic_assertions":
        raise ValueError("展示快照仅接受明确标记的合成冒烟数据")
    return report


def score_example(prediction: Prediction) -> dict | None:
    """从修复后同一人的分项和总分取例，绝不把两次实验的分数拼成一次计算。"""
    for match in prediction.matches:
        if match.get("score_formula") == "normalized_positive_v1":
            dimensions = match["dimension_scores"]
            rubric = (prediction.jd_profile or {}).get("rubric", {})
            return {
                "dimensions": [{"key": key, "points": dimensions[key],
                                "maximum": rubric.get(key, {}).get("max_score", limit)}
                               for key, limit in DIMENSION_LIMITS.items()],
                "candidate_id": match["candidate_id"],
                "positive": sum(dimensions[key] for key in DIMENSION_LIMITS),
                "maximum": match["positive_score_max"],
                "penalty": dimensions["risk_penalty"],
                "total": match["total_score"],
            }
    return None


def build_snapshot(project: Path, reviewed_path: Path, references: dict[str, Path], verification: dict | None = None) -> dict:
    """由逐例结果复算展示值，拒绝数据版本、预测与AI复核来源不一致。"""
    manifest, cases, dataset_sha, formal = load_dataset(project / "evaluation/datasets/smoke")
    reviewed = read_report(reviewed_path)
    sources = {key: read_report(path) for key, path in references.items()}
    all_reports = {"reviewed": reviewed, **sources}
    if formal or any(report["dataset"]["sha256"] != dataset_sha for report in all_reports.values()):
        raise ValueError("公开数据集与实验指纹不一致")
    if len(reviewed["cases"]) != 1:
        raise ValueError("当前复核展示要求一份固定案例结果")
    row = reviewed["cases"][0]
    case_map = {case.case_id: case for case in cases}
    case = case_map[row["case_id"]]
    prediction = Prediction.model_validate(row["prediction"])
    queue = [ClaimReview.model_validate(record) for record in reviewed["claim_review_queue"]]
    if not queue or any(item.verdict is None or item.reviewer_type != "ai" for item in queue):
        raise ValueError("本轮须完整、明确标记AI复核来源")
    expected_hash = prediction_hash(case, prediction)
    if any(item.prediction_hash != expected_hash for item in queue):
        raise ValueError("复核不属于本次预测")
    # 校验队列与报告指标相符，不能手工将卡片改成更好看的分数。
    counts = Counter(item.verdict for item in queue)
    denominator = counts["supported"] + counts["unsupported"]
    faithfulness = counts["supported"] / denominator if denominator else None
    if faithfulness != row["evidence"]["faithfulness"] or row["evidence"]["assessment_method"] != "ai":
        raise ValueError("复核队列与语义指标不一致")
    before, after = sources["before"]["cases"][0], sources["after"]["cases"][0]
    if before["case_id"] != case.case_id or after["case_id"] != case.case_id:
        raise ValueError("修复对照必须使用同一案例")
    # 仅凭案例编号相同，不能证明 AI 核验的是“修复后”这一次输出。
    if prediction_hash(case, Prediction.model_validate(after["prediction"])) != expected_hash:
        raise ValueError("修复后预测与复核记录不一致")
    # 从原始预测重算分母和验收结论。重复、删减或伪造记录都不能生成新的展示页。
    checked, originals = evaluate_prediction(case, prediction, manifest.aliases, queue)
    if originals != reviewed["claim_review_queue"] or checked["evidence"] != row["evidence"]:
        raise ValueError("引用或核验明细与原始预测不一致")
    if checked["quality_pass"] != row["quality_pass"]:
        raise ValueError("验收结论与逐项结果不一致")
    # 历史报告的错误文案可能变化，比较异常数量、排名和输出来源，不比较文案本身。
    for source in sources.values():
        for item in source["cases"]:
            original = Prediction.model_validate(item["prediction"])
            current, _ = evaluate_prediction(case_map[item["case_id"]], original, manifest.aliases, [])
            if (current["ranking"] != item["ranking"] or current["output_sources"] != item["output_sources"]
                    or len(current["contract_issues"]) != len(item["contract_issues"])):
                raise ValueError("排名或评分异常数量与原始预测不一致")
    baseline_rows = {item["case_id"]: item for item in sources["baseline"]["cases"] if item["repetition"] == 1}
    issue_counts = Counter(item.issue_type for item in queue if item.verdict == "unsupported")
    records = []
    for index, item in enumerate(queue, 1):
        records.append({"number": index, **item.model_dump(), "issue_label": ISSUE_COPY.get(item.issue_type, "与来源一致")})
    dataset_cases = []
    for dataset_case in cases:
        baseline = baseline_rows.get(dataset_case.case_id)
        if baseline is None:
            raise ValueError("基线未覆盖整个展示数据集")
        recalled = set(baseline["prediction"]["prescreened_ids"])
        candidates = []
        for candidate in dataset_case.candidates:
            candidates.append({**candidate.model_dump(), "grade": dataset_case.labels[candidate.candidate_id].grade,
                               "label_rationale": dataset_case.labels[candidate.candidate_id].rationale,
                               "recalled": candidate.candidate_id in recalled})
        title, description = CASE_COPY.get(dataset_case.case_id, (dataset_case.case_id, ""))
        dataset_cases.append({"case_id": dataset_case.case_id, "job_id": dataset_case.job_id, "title": title,
                              "description": description, "jd_text": dataset_case.jd_text,
                              "jd_profile": dataset_case.jd_profile, "k": dataset_case.k,
                              "baseline": {**baseline["ranking"], "shortlist_count": len(baseline["prediction"]["shortlist"])},
                              "candidates": candidates})
    def stage_summary(report: dict, label: str):
        """将独立实验的测量范围随数值一起保存，避免跨范围误比较。"""
        item = report["cases"][0]
        return {"experiment_id": report["experiment_id"], "label": label,
                "candidate_count": len(item["prediction"]["matches"]),
                "score_issues": len(item["contract_issues"]),
                "ranking": {**item["ranking"], "shortlist_count": len(item["prediction"]["shortlist"])},
                "duration_seconds": item["duration_seconds"], "output_sources": item["output_sources"],
                "configuration": report["configuration"], "created_at": report["created_at"]}
    return {
        "schema_version": "1.1", "published_at": datetime.now(ZoneInfo("Australia/Sydney")).isoformat(),
        "snapshot_id": "hireflow-source-grounding-v1.1",
        "scope": {"dataset_kind": "synthetic", "reviewer_type": "ai", "reviewed_case_id": case.case_id,
                  "reviewed_candidates": len(case.candidates), "dataset_cases": len(cases),
                  "dataset_pairs": sum(len(item.candidates) for item in cases), "formal_labels": False},
        "review": {"supported": counts["supported"], "unsupported": counts["unsupported"],
                   "not_applicable": counts["not_applicable"], "total": len(queue), "coverage": 1,
                   "faithfulness": faithfulness, "citation_source_validity": row["evidence"]["citation_source_validity"],
                   "citations": citation_checks(case, prediction), "minimum_support": minimum_support(case),
                   "minimum_precision": case.acceptance.min_precision,
                   "critical_unsupported": sum(item.critical and item.verdict == "unsupported" for item in queue),
                   "quality_pass": row["quality_pass"], "method": "证据核验", "human_faithfulness": None,
                   "reviewer": "Codex 当前会话", "rubric_version": "source-grounding-v1.1",
                   "issue_breakdown": [{"type": kind, "label": ISSUE_COPY.get(kind, kind), "count": count}
                                       for kind, count in issue_counts.most_common()]},
        "comparison": {"before": stage_summary(sources["before"], "模型自报总分"),
                       "after": stage_summary(sources["after"], "代码归一化总分"),
                       "score_example": score_example(prediction)},
        "baseline": {"experiment_id": sources["baseline"]["experiment_id"],
                     "unique_jobs": sources["baseline"]["summary"]["unique_jobs"],
                     "attempted_runs": sources["baseline"]["summary"]["attempted_runs"],
                     "failed_runs": sources["baseline"]["summary"]["failed_runs"]},
        "dataset": {"dataset_id": manifest.dataset_id, "version": manifest.version, "sha256": dataset_sha,
                    "annotation_source": manifest.annotation_source, "aliases": manifest.aliases, "cases": dataset_cases},
        "reviews": records, "verification": verification,
        "lineage": {"reviewed_experiment": reviewed["experiment_id"], "prediction_hash": expected_hash,
                    "source_code_sha256": reviewed["provenance"]["python_source_sha256"],
                    "git_commit": reviewed["provenance"]["git_commit"],
                    "source_experiments": {name: report["experiment_id"] for name, report in all_reports.items()}},
        "method": {"formula": "支持片段 /（支持片段 + 不支持片段）",
                   "scope_note": "6份合成简历的57条输出片段；由Codex当前会话核验，非独立人工或真实招聘准确率。",
                   "compound_rule": "一条片段若包含重要的未支持子句，整条判为不支持；不拆改原始输出。",
                   "upstream_note": "部分年限由合成输入画像预置；对源文不成立，不等于匹配模型凭空生成。",
                   "citation_note": "字面引用与语义支持分别测量；转述不必逐字相同。",
                   "limits": ["合成样例预设匹配标签未经过招聘专家标注。", "复合片段和重复表达不等于独立事实或事故数。",
                              "真实RAG增益、HR工时收益与重启恢复尚未实测。"]},
    }


def main():
    """发布到版本化目录，保留经过合成来源验证的原始报告便于离线追溯。"""
    parser = argparse.ArgumentParser(description="发布 HireFlow 评测页面快照")
    parser.add_argument("--reviewed-report", type=Path, required=True)
    parser.add_argument("--verification", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    project = Path(__file__).resolve().parents[1]
    experiments = project / "evaluation/reports/experiments"
    references = {"baseline": experiments / "20261113T145655-23038548/report.json",
                  "before": experiments / "20261113T144842-45bf2cbd/report.json",
                  "after": experiments / "20261113T145433-a98df87c/report.json"}
    # 克隆仓库后可能没有被Git忽略的运行目录，使用已审核、版本化的同份合成来源。
    references = {name: path if path.exists() else project / "evaluation/published/sources" / f"{name}.json"
                  for name, path in references.items()}
    verification = json.loads(args.verification.read_text()) if args.verification else None
    snapshot = build_snapshot(project, args.reviewed_report, references, verification)
    output = args.output or project / "evaluation/published"
    output.mkdir(parents=True, exist_ok=True)
    sources = output / "sources"
    sources.mkdir(exist_ok=True)
    for name, path in {"reviewed": args.reviewed_report, **references}.items():
        report = read_report(path)
        (sources / f"{name}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")
    (output / "dashboard.json").write_text(json.dumps(snapshot, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")
    print(f"评测页快照：{output / 'dashboard.json'}")
    print(f"证据核验：{snapshot['review']['supported']}/{snapshot['review']['total']} 支持；数据集 {snapshot['scope']['dataset_pairs']} 对")


if __name__ == "__main__":
    main()
