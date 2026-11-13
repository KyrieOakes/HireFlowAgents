"""实验编排与报告：逐例保留失败，按岗位聚合重复运行，记录可复现指纹。"""

import asyncio
import hashlib
import json
import platform
import subprocess
import time
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

from evaluation.evaluators import evaluate_prediction
from evaluation.metrics import safe_mean, stable_hash
from evaluation.models import ClaimReview, Prediction


def provenance(project_root: Path) -> dict:
    """记录代码哈希和 Git 状态；不读取 .env，不导出 API Key 或服务地址。"""
    def git(*arguments):
        """Git 不可用时保留未知，不让来源记录阻断独立目录中的回归测试。"""
        result = subprocess.run(["git", *arguments], cwd=project_root, capture_output=True, timeout=10)
        return result.stdout if result.returncode == 0 else b""

    digest = hashlib.sha256()
    for folder in [project_root / "app", Path(__file__).resolve().parent]:
        for path in sorted(folder.rglob("*.py")):
            digest.update(str(path.relative_to(folder.parent)).encode())
            digest.update(path.read_bytes())
    return {
        "git_commit": git("rev-parse", "HEAD").decode().strip() or None,
        "git_status": git("status", "--porcelain").decode().splitlines(),
        "tracked_diff_sha256": hashlib.sha256(git("diff", "HEAD", "--binary")).hexdigest(),
        "python_source_sha256": digest.hexdigest(), "python": platform.python_version(),
        "platform": platform.platform(),
    }


def aggregate(rows: list[dict]) -> dict:
    """先合并一个岗位的重复实验，再宏平均；失败任务仍属于该岗位。"""
    groups = defaultdict(list)
    for row in rows:
        groups[row["job_id"]].append(row)
    paths = {
        "precision_at_k": ("ranking", "precision_at_k"), "ndcg_at_k": ("ranking", "ndcg_at_k"),
        "recall_at_k": ("ranking", "recall_at_k"), "prescreen_recall": ("ranking", "prescreen_recall"),
        "shortlist_precision": ("ranking", "shortlist_precision"), "shortlist_recall": ("ranking", "shortlist_recall"),
        "citation_source_validity": ("evidence", "citation_source_validity"), "faithfulness": ("evidence", "faithfulness"),
        "review_coverage": ("evidence", "review_coverage"), "gold_span_recall": ("evidence", "gold_span_recall"),
    }
    metrics = {}
    for name, (section, key) in paths.items():
        job_values = [safe_mean([row[section][key] for row in attempts]) for attempts in groups.values()]
        metrics[name] = {"macro_mean": safe_mean(job_values), "applicable_jobs": sum(value is not None for value in job_values)}
    for name in ["quality_pass", "task_delivered", "artifact_ready", "execution_ok", "fallback_rate", "duration_seconds"]:
        values = [safe_mean([row[name] for row in attempts]) for attempts in groups.values()]
        metrics[name] = {"macro_mean": safe_mean(values), "applicable_jobs": sum(value is not None for value in values)}
    for name in ["parsing_nonempty_field_accuracy", "parsing_skill_micro_f1"]:
        job_values = []
        for attempts in groups.values():
            attempt_values = []
            for row in attempts:
                documents = list(row["parsing"].values())
                if name == "parsing_nonempty_field_accuracy":
                    attempt_values.append(safe_mean([field["exact"] for document in documents for field in document["fields"] if not field["expected_empty"]]))
                else:
                    counts = {key: sum(document["skill_counts"][key] for document in documents) for key in ["tp", "fp", "fn"]}
                    denominator = 2 * counts["tp"] + counts["fp"] + counts["fn"]
                    attempt_values.append(2 * counts["tp"] / denominator if denominator else None)
            job_values.append(safe_mean(attempt_values))
        metrics[name] = {"macro_mean": safe_mean(job_values), "applicable_jobs": sum(value is not None for value in job_values)}
    stability = []
    case_groups = defaultdict(list)
    for row in rows:
        case_groups[row["case_id"]].append(row)
    for case_id, attempts in case_groups.items():
        sets = [set(row["prediction"]["shortlist"]) for row in attempts if row["execution_ok"]]
        scores = []
        for index, first in enumerate(sets):
            for second in sets[index + 1:]:
                union = first | second
                scores.append(len(first & second) / len(union) if union else 1.0)
        stability.append({"case_id": case_id, "successful_repetitions": len(sets), "shortlist_jaccard": safe_mean(scores)})
    known_costs = [row["cost"] for row in rows if row["cost"] is not None]
    verified_lower = safe_mean([safe_mean([row["quality_pass"] is True for row in attempts]) for attempts in groups.values()])
    possible_upper = safe_mean([safe_mean([row["quality_pass"] is not False for row in attempts]) for attempts in groups.values()])
    return {
        "unique_jobs": len(groups), "attempted_runs": len(rows),
        "failed_runs": sum(not row["execution_ok"] for row in rows),
        "contract_failed_runs": sum(bool(row["contract_issues"]) for row in rows),
        "quality_unassessed_runs": sum(row["quality_pass"] is None for row in rows),
        "quality_pass_bounds_due_to_unassessed": [verified_lower, possible_upper],
        "metrics": metrics, "stability": stability,
        "cost_observed_runs": len(known_costs), "known_cost_total": sum(known_costs) if known_costs else None,
        "total_cost": sum(known_costs) if len(known_costs) == len(rows) else None,
        "output_sources": {source: sum(row["output_sources"][source] for row in rows) for source in ["llm", "rule_fallback", "unknown"]},
    }


async def run_experiment(manifest, cases, dataset_hash, formal, target, target_name: str,
                         repetitions: int = 1, timeout: float = 300,
                         reviews: list[ClaimReview] | None = None, project_root: Path | None = None,
                         suite: str = "all", configuration: dict | None = None) -> dict:
    """逐例限时运行，捕获执行失败并输出完整分母；复核错误则立即拒绝本次评分。"""
    if repetitions < 1 or timeout <= 0:
        raise ValueError("repetitions 和 timeout 必须大于零")
    rows, queue = [], []
    reviews = reviews or []
    review_keys = [(review.case_id, review.repetition, review.candidate_id, review.claim_id) for review in reviews]
    if len(review_keys) != len(set(review_keys)):
        raise ValueError("人工复核记录重复")
    for case in cases:
        for repetition in range(1, repetitions + 1):
            started = time.perf_counter()
            try:
                prediction = await asyncio.wait_for(target(case.public_input(), repetition), timeout=timeout)
                if prediction.case_id != case.case_id or prediction.repetition != repetition:
                    raise ValueError("预测 case_id/repetition 与本次请求不一致")
                input_hash = stable_hash(case.public_input().model_dump())
                if prediction.metadata.get("input_hash", input_hash) != input_hash:
                    raise ValueError("回放预测来自不同版本输入")
                prediction.metadata["input_hash"] = input_hash
            except Exception as exc:
                prediction = Prediction(
                    case_id=case.case_id, repetition=repetition,
                    scope="workflow" if target_name == "workflow_api" else "ranking_stage",
                    status="failed", duration_seconds=time.perf_counter() - started,
                    profiles_parsed=target_name == "parsing" or bool((configuration or {}).get("parse_inputs")),
                    # 仅保存类别；HTTP/模型异常可能携带服务地址或请求正文，不能直接外泄。
                    errors=[type(exc).__name__], metadata={"failure_stage": target_name,
                        "evaluation_collection": getattr(target, "evaluation_collection", None),
                        "index_cleanup": "retained_after_failure" if getattr(target, "evaluation_collection", None) else None},
                )
            applicable_reviews = [review for review in reviews if review.case_id == case.case_id and review.repetition == repetition]
            row, pending = evaluate_prediction(case, prediction, manifest.aliases, applicable_reviews)
            if suite == "parsing":
                row["quality_pass"] = None
                row["task_delivered"] = None
            rows.append(row)
            queue.extend(pending)
    generated_keys = {(item["case_id"], item["repetition"], item["candidate_id"], item["claim_id"]) for item in queue}
    if not set(review_keys) <= generated_keys:
        raise ValueError("复核文件含未知/过期断言，不得静默忽略")
    return {
        "schema_version": "1.0", "experiment_id": datetime.now(ZoneInfo("Australia/Sydney")).strftime("%Y%m%dT%H%M%S") + "-" + uuid4().hex[:8],
        "created_at": datetime.now(ZoneInfo("Australia/Sydney")).isoformat(),
        "dataset": {**manifest.model_dump(), "sha256": dataset_hash, "formal_labels": formal},
        "target": target_name, "suite": suite, "repetitions": repetitions,
        "configuration": configuration or {},
        "provenance": provenance(project_root or Path(__file__).resolve().parents[1]),
        "summary": aggregate(rows), "cases": rows, "claim_review_queue": queue,
        "limitations": [
            "合成/未审核标签的指标仅验证评测链路，不能证明真实招聘效果。" if not formal else "结论仅适用于当前数据集范围及标注口径。",
            "引用原文校验不等于语义支持；faithfulness 仅在全部适用断言完成复核后计算。",
            "阶段适配器不等于完整工作流；API 默认停在人工审核，不自动代替 HR 批准。",
            "当前业务调用未暴露完整 token/费用信息，未知值保留 null。",
            "耗时包含当前实验输入模式；未测 HR 主动时间，不生成省时百分比。",
        ],
    }


def _format(value):
    """Markdown 中将不适用显示为 N/A，布尔状态也不伪装成概率。"""
    return "N/A" if value is None else f"{value:.4f}" if isinstance(value, (int, float)) else str(value)


def write_report(report: dict, output_root: str | Path) -> Path:
    """写入不可覆盖的实验目录，包含逐例原始预测和可编辑的人工复核模板。"""
    directory = Path(output_root) / report["experiment_id"]
    directory.mkdir(parents=True, exist_ok=False)
    (directory / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")
    for filename, rows in [("predictions.jsonl", [row["prediction"] for row in report["cases"]]),
                           ("claim_reviews.jsonl", report["claim_review_queue"])]:
        (directory / filename).write_text("".join(json.dumps(row, ensure_ascii=False, allow_nan=False) + "\n" for row in rows), encoding="utf-8")
    title = "人工标签实验" if report["dataset"]["formal_labels"] else "合成/未审核样例的链路验证"
    lines = [f"# HireFlow 评测：{title}", "", f"时间：{report['created_at']}",
             f"目标：`{report['target']}`；数据集：`{report['dataset']['dataset_id']}`；suite：`{report['suite']}`", "",
             f"独立岗位 {report['summary']['unique_jobs']}；运行 {report['summary']['attempted_runs']}；执行失败 {report['summary']['failed_runs']}；契约异常 {report['summary']['contract_failed_runs']}。", "",
             "指标先按岗位合并重复运行，再做宏平均；N/A 不参与均值，同时报告适用岗位数。", "",
             "| 指标 | 岗位宏平均 | 适用岗位数 |", "|---|---:|---:|"]
    for key, value in report["summary"]["metrics"].items():
        lines.append(f"| {key} | {_format(value['macro_mean'])} | {value['applicable_jobs']} |")
    lines += ["", "## 逐例结果", "", "| 案例 | 重复 | 执行成功 | P@K | NDCG@K | 契约问题数 |", "|---|---:|---|---:|---:|---:|"]
    for row in report["cases"]:
        lines.append(f"| {row['case_id']} | {row['repetition']} | {row['execution_ok']} | {_format(row['ranking']['precision_at_k'])} | {_format(row['ranking']['ndcg_at_k'])} | {len(row['contract_issues'])} |")
    lines += ["", "## 解释边界", ""] + [f"- {limit}" for limit in report["limitations"]]
    lower, upper = report["summary"]["quality_pass_bounds_due_to_unassessed"]
    lines += ["", f"将未评估任务保留在分母，质量验收通过比例下界/上界为 {_format(lower)} / {_format(upper)}。这是未完成复核带来的计数界限，不是统计置信区间。"]
    lines += ["", "原始预测、契约问题、解析字段结果、输入/代码指纹及人工复核队列见同目录 JSON/JSONL。", ""]
    (directory / "report.md").write_text("\n".join(lines), encoding="utf-8")
    return directory
