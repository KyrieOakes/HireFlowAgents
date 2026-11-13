"""统一命令行：默认离线冒烟；显式选择 LLM/RAG/API 才调用真实服务。"""

import argparse
import asyncio
from pathlib import Path

from evaluation.dataset import load_dataset, read_jsonl
from evaluation.models import ClaimReview
from evaluation.runner import run_experiment, write_report
from evaluation.targets import ReplayTarget, WorkflowAPITarget, make_stage_target


def main(argv=None, suite: str = "all") -> int:
    """解析参数、运行并保存报告；执行失败或要求的质量门槛未通过时返回非零。"""
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description="HireFlow 独立标注驱动的产品测评")
    parser.add_argument("--dataset", type=Path, default=root / "evaluation/datasets/smoke")
    parser.add_argument("--split", choices=["smoke", "dev", "test", "challenge"])
    parser.add_argument("--case-id", action="append", help="只运行指定案例，可重复提供以控制真实模型试跑预算")
    parser.add_argument("--target", choices=["keyword", "parsing", "llm", "fixed_rag", "react", "workflow_api", "replay"],
                        default={"parsing": "parsing", "rag": "fixed_rag", "workflow": "workflow_api"}.get(suite, "keyword"))
    parser.add_argument("--suite", choices=["all", "ranking", "parsing", "rag", "workflow"], default=suite)
    parser.add_argument("--repetitions", type=int, default=1)
    parser.add_argument("--timeout", type=float, default=300)
    parser.add_argument("--parse-inputs", action="store_true", help="从原文调用真实 JD/Resume Agent；适用时会产生模型费用")
    parser.add_argument("--full-pool", action="store_true", help="绕过粗筛截断，用于诊断召回损失")
    parser.add_argument("--allow-unreviewed", action="store_true")
    parser.add_argument("--predictions", type=Path, help="replay 使用的 predictions.jsonl")
    parser.add_argument("--reviews", type=Path, help="人工填写的 claim_reviews.jsonl")
    parser.add_argument("--api-base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--output", type=Path, default=root / "evaluation/reports/experiments")
    parser.add_argument("--fail-on-quality", action="store_true", help="任何案例质量失败或未评估均返回退出码 2")
    args = parser.parse_args(argv)
    if args.repetitions < 1 or args.timeout <= 0:
        parser.error("repetitions 和 timeout 必须大于零")
    if args.target == "replay" and args.predictions is None:
        parser.error("replay 必须提供 --predictions")
    if args.target == "workflow_api" and (args.parse_inputs or args.full_pool):
        parser.error("workflow_api 使用服务已解析画像及真实召回配置，不接受阶段实验参数")
    if args.suite == "parsing" and args.target not in {"parsing", "replay"}:
        parser.error("parsing 专项请使用 --target parsing 或 replay")
    try:
        manifest, cases, fingerprint, formal = load_dataset(args.dataset, args.split, args.allow_unreviewed)
        if args.case_id:
            if not set(args.case_id) <= {case.case_id for case in cases}:
                raise ValueError("--case-id 包含不存在或不属于所选 split 的案例")
            cases = [case for case in cases if case.case_id in args.case_id]
        reviews = [ClaimReview.model_validate(row) for row in read_jsonl(args.reviews)] if args.reviews else []
        if args.target == "replay":
            target = ReplayTarget(args.predictions)
        elif args.target == "workflow_api":
            target = WorkflowAPITarget(args.api_base_url)
        else:
            target = make_stage_target(args.target, args.parse_inputs or args.target == "parsing", args.full_pool)
        configuration = {"parse_inputs": args.parse_inputs or args.target == "parsing", "full_pool": args.full_pool,
                         "timeout_seconds": args.timeout, "input_mode": "raw_text" if args.parse_inputs or args.target == "parsing" else "provided_profiles",
                         "ndcg_gain": "2^grade-1", "relevance_threshold": 2}
        if args.target not in {"keyword", "replay", "workflow_api"} or args.parse_inputs:
            from app.utils.config import settings
            # 只挑选非敏感配置；禁止 model_dump() 整个 Settings 导出密钥。
            configuration["model_mode"] = settings.llm.mode
            configuration["model"] = settings.llm.local_model if settings.llm.mode == "local" else settings.llm.cloud_model
            configuration["temperature"] = settings.llm.temperature
            configuration["max_tokens"] = settings.llm.max_tokens
            configuration["embedding"] = {"mode": settings.embedding.mode, "model": settings.embedding.local_model if settings.embedding.mode == "local" else settings.embedding.cloud_model,
                                          "dimension": settings.embedding.dimension}
            configuration["chunking"] = {"size": settings.document.chunk_size, "overlap": settings.document.chunk_overlap}
            configuration["evidence_budget"] = {key: getattr(settings.evidence_agent, key) for key in
                ["max_iterations", "max_tool_calls", "max_attempts", "max_correctable_errors", "candidate_concurrency"]}
        if args.target == "workflow_api":
            configuration["input_mode"] = "api_stored_profiles"
            configuration["server_model_configuration"] = "not_exposed_by_api"
        report = asyncio.run(run_experiment(manifest, cases, fingerprint, formal, target, args.target,
                                            args.repetitions, args.timeout, reviews, root, args.suite, configuration))
        directory = write_report(report, args.output)
    except (ValueError, OSError) as exc:
        print(f"评测输入错误：{exc}")
        return 2
    print(f"报告：{directory / 'report.md'}")
    print(f"岗位={report['summary']['unique_jobs']}，运行={report['summary']['attempted_runs']}，执行失败={report['summary']['failed_runs']}")
    print("标签状态：" + ("人工已审（仍以具体标注口径为准）" if formal else "合成/未审核，仅用于链路验证"))
    if report["summary"]["failed_runs"]:
        return 1
    if args.fail_on_quality and any(row["quality_pass"] is not True for row in report["cases"]):
        return 2
    return 0
