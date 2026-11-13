"""人工标注入口：导出空白 CSV，完整回填后另存新数据集，保留输入版本。"""

import argparse
import csv
import json
from pathlib import Path

from evaluation.dataset import load_dataset
from evaluation.metrics import stable_hash


def export_annotations(dataset: Path, destination: Path):
    """不预填模型/合成等级，降低人工被已有排序和标签锚定的风险。"""
    _, cases, _, _ = load_dataset(dataset, allow_unreviewed=True)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("x", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=["case_id", "candidate_id", "input_hash", "grade", "rationale", "reviewer"])
        writer.writeheader()
        for case in cases:
            for candidate in case.candidates:
                writer.writerow({"case_id": case.case_id, "candidate_id": candidate.candidate_id,
                                 "input_hash": stable_hash(case.public_input().model_dump()),
                                 "grade": "", "rationale": "", "reviewer": ""})


def apply_annotations(dataset: Path, source: Path, destination: Path):
    """要求每个岗位—候选人对都有人复核，缺失/重复/输入改变时拒绝生成正式集。"""
    manifest, cases, _, _ = load_dataset(dataset, allow_unreviewed=True)
    with source.open(encoding="utf-8-sig", newline="") as stream:
        entries = list(csv.DictReader(stream))
    rows = {}
    for entry in entries:
        key = (entry.get("case_id"), entry.get("candidate_id"))
        if key in rows:
            raise ValueError(f"标注重复: {key}")
        rows[key] = entry
    expected = {(case.case_id, candidate.candidate_id) for case in cases for candidate in case.candidates}
    if set(rows) != expected:
        raise ValueError("CSV 必须恰好覆盖全部岗位—候选人对")
    revised = []
    for case in cases:
        payload = case.model_dump()
        reviewers = set()
        for candidate in case.candidates:
            entry = rows[(case.case_id, candidate.candidate_id)]
            if entry["input_hash"] != stable_hash(case.public_input().model_dump()):
                raise ValueError("标注对应的输入已改变")
            if entry["grade"] not in {"0", "1", "2", "3"} or not entry["rationale"].strip() or not entry["reviewer"].strip():
                raise ValueError("每行必须填写 0–3 等级、判断理由和 reviewer")
            payload["labels"][candidate.candidate_id] = {"grade": int(entry["grade"]), "rationale": entry["rationale"], "requirement_status": {}}
            reviewers.add(entry["reviewer"])
        payload["annotation_status"] = "reviewed"
        payload["reviewers"] = sorted(reviewers)
        # 合成验收名单不可自动成为人审标准；清空后由标注负责人另行设置验收卡。
        payload["acceptance"] = {"require_human_approval": True}
        revised.append(payload)
    destination.mkdir(parents=True, exist_ok=False)
    output_manifest = manifest.model_dump()
    output_manifest.update(dataset_id=manifest.dataset_id + "-reviewed", version=manifest.version + "-reviewed",
                           purpose="benchmark", annotation_source="human_reviewed", cases_file="cases.jsonl",
                           human_reviewed_facets=["ranking"])
    (destination / "manifest.json").write_text(json.dumps(output_manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    (destination / "cases.jsonl").write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in revised), encoding="utf-8")
    load_dataset(destination)


def main():
    """支持 export/apply 两个动作，不触碰原数据集或已有输出文件。"""
    parser = argparse.ArgumentParser(description="导出/导入人工相关度标注")
    parser.add_argument("action", choices=["export", "apply"])
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--csv", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.action == "export":
        export_annotations(args.dataset, args.csv)
    elif args.output:
        apply_annotations(args.dataset, args.csv, args.output)
    else:
        parser.error("apply 需要 --output 新数据集目录")


if __name__ == "__main__":
    main()
