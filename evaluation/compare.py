"""比较同一数据版本、同一案例集合的两次实验，按岗位做配对 bootstrap。"""

import argparse
import json
import random
from collections import defaultdict
from pathlib import Path

from evaluation.metrics import safe_mean


def compare_reports(first: dict, second: dict, samples: int = 2000, seed: int = 42) -> dict:
    """重复运行先按岗位平均；不把多次运行误当作独立岗位。"""
    if first["dataset"]["sha256"] != second["dataset"]["sha256"]:
        raise ValueError("数据集指纹不同，拒绝比较")
    def by_job(report):
        """返回完整岗位分组；失败输出已由 runner 计入指标。"""
        result = defaultdict(list)
        for row in report["cases"]:
            result[row["job_id"]].append(row)
        return result
    a, b = by_job(first), by_job(second)
    if {(row["case_id"], row["job_id"], row["k"]) for row in first["cases"]} != {(row["case_id"], row["job_id"], row["k"]) for row in second["cases"]}:
        raise ValueError("案例集合或 k 不同，不得挑选共同成功案例")
    if set(a) != set(b):
        raise ValueError("案例集合不同，不能只比较共同的成功案例")
    if samples < 1:
        raise ValueError("bootstrap samples 必须大于零")
    output = {}
    for metric in ["precision_at_k", "ndcg_at_k", "prescreen_recall", "shortlist_precision", "shortlist_recall"]:
        differences = []
        for case_id in sorted(a):
            if {row["k"] for row in a[case_id]} != {row["k"] for row in b[case_id]}:
                raise ValueError("同一案例的 k 不一致")
            left = safe_mean([row["ranking"][metric] for row in a[case_id]])
            right = safe_mean([row["ranking"][metric] for row in b[case_id]])
            if left is not None and right is not None:
                differences.append(right - left)
        rng = random.Random(seed)
        boot = sorted(safe_mean(rng.choices(differences, k=len(differences))) for _ in range(samples)) if len(differences) >= 2 else []
        output[metric] = {"delta_second_minus_first": safe_mean(differences), "applicable_jobs": len(differences),
                          "paired_job_bootstrap_95_interval": [boot[int(.025 * (samples - 1))], boot[int(.975 * (samples - 1))]] if boot else None}
    return {"first": first["experiment_id"], "second": second["experiment_id"], "metrics": output,
            "limitation": "小样本区间可能很宽；合成 smoke 上的区间不代表真实招聘收益。"}


def main():
    """命令行输出 JSON，可重定向保存，指标方向固定为第二份减第一份。"""
    parser = argparse.ArgumentParser(description="同数据版本的岗位级配对实验比较")
    parser.add_argument("first", type=Path)
    parser.add_argument("second", type=Path)
    args = parser.parse_args()
    result = compare_reports(json.loads(args.first.read_text()), json.loads(args.second.read_text()))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
