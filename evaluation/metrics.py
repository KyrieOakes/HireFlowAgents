"""纯计算指标：无网络、无 LLM；缺失和不适用使用 None，不伪造满分。"""

import hashlib
import json
import math
from statistics import mean
from typing import Any


def stable_hash(value: Any) -> str:
    """规范 JSON 的哈希用于绑定输入、预测、复核和数据版本。"""
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def safe_mean(values):
    """只聚合适用值；调用方同时保存有效样本数，None 不是零。"""
    usable = [value for value in values if value is not None]
    return mean(usable) if usable else None


def ranking_metrics(ranked_ids: list[str], grades: dict[str, int], k: int) -> dict:
    """计算完整候选池下的排序质量；未知/重复 ID 是输入错误。"""
    if k < 1 or len(ranked_ids) != len(set(ranked_ids)) or not set(ranked_ids) <= grades.keys():
        raise ValueError("k 非法，或排名包含重复/未知候选人")
    if any(type(grade) is not int or not 0 <= grade <= 3 for grade in grades.values()):
        raise ValueError("相关度必须是 0–3 的整数")
    top = ranked_ids[:k]
    relevant = {cid for cid, grade in grades.items() if grade >= 2}
    hits = len(set(top) & relevant)
    gains = [(2 ** grades[cid] - 1) / math.log2(index + 2) for index, cid in enumerate(top)]
    ideal = sorted(grades.values(), reverse=True)[:k]
    idcg = sum((2 ** grade - 1) / math.log2(index + 2) for index, grade in enumerate(ideal))
    return {
        "precision_at_k": hits / k if len(grades) >= k else None,
        "returned_precision": hits / len(top) if top else None,
        "recall_at_k": hits / len(relevant) if relevant else None,
        "recall_ceiling": min(k, len(relevant)) / len(relevant) if relevant else None,
        "ndcg_at_k": sum(gains) / idcg if idcg else None,
        "relevant_count": len(relevant),
        "returned_count": len(top),
        "under_supply": len(relevant) < k,
    }


def set_metrics(predicted: set, expected: set) -> dict:
    """集合抽取指标保留 TP/FP/FN，空集之间不生成凭空的满分 F1。"""
    tp, fp, fn = len(predicted & expected), len(predicted - expected), len(expected - predicted)
    denominator = 2 * tp + fp + fn
    return {
        "tp": tp, "fp": fp, "fn": fn,
        "precision": tp / (tp + fp) if tp + fp else None,
        "recall": tp / (tp + fn) if tp + fn else None,
        "f1": 2 * tp / denominator if denominator else None,
    }


def canonical(value: Any, aliases: dict[str, str]):
    """仅做预先约定的大小写、空白和同义词标准化，不用宽泛相似度放过幻觉。"""
    if isinstance(value, str):
        text = " ".join(value.split()).casefold()
        mapping = {key.casefold(): target.casefold() for key, target in aliases.items()}
        return mapping.get(text, text)
    if isinstance(value, list):
        return sorted((canonical(item, aliases) for item in value), key=lambda item: json.dumps(item, sort_keys=True))
    if isinstance(value, dict):
        return {key: canonical(item, aliases) for key, item in value.items()}
    return value


def parsing_metrics(predicted: dict, gold: dict, aliases: dict[str, str]) -> dict:
    """只评已标注字段；候选字段中的空值单列，不能让空字段抬高非空准确率。"""
    fields = []
    skill_counts = {"tp": 0, "fp": 0, "fn": 0}
    for key, expected in gold.items():
        actual = predicted.get(key)
        normalized_expected, normalized_actual = canonical(expected, aliases), canonical(actual, aliases)
        missing_expected = expected is None or expected == [] or expected == ""
        row = {"field": key, "exact": normalized_actual == normalized_expected, "expected_empty": missing_expected}
        if key in {"skills", "required_skills", "preferred_skills", "technical_requirements"}:
            if not isinstance(expected, list) or any(not isinstance(item, str) for item in expected):
                raise ValueError("技能标准答案必须为字符串列表")
            valid_type = isinstance(actual, list) and all(isinstance(item, str) for item in actual)
            row["type_error"] = actual is not None and not valid_type
            scores = set_metrics(set(normalized_actual) if valid_type else set(), set(normalized_expected))
            row.update(scores)
            for count in skill_counts:
                skill_counts[count] += scores[count]
        if key == "estimated_years_of_experience" and expected is not None:
            row["absolute_error"] = abs(float(actual) - float(expected)) if isinstance(actual, (float, int)) else None
        fields.append(row)
    tp, fp, fn = (skill_counts[key] for key in ("tp", "fp", "fn"))
    return {
        "fields": fields,
        "annotated_fields": len(fields),
        "field_accuracy": safe_mean([row["exact"] for row in fields]),
        "nonempty_field_accuracy": safe_mean([row["exact"] for row in fields if not row["expected_empty"]]),
        "expected_empty_fields": sum(row["expected_empty"] for row in fields),
        "skill_micro_f1": 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else None,
        "skill_counts": skill_counts,
    }
