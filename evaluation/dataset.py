"""加载版本化 JSONL 数据集，检查全池标签和跨 split 泄漏。"""

import hashlib
import json
from pathlib import Path

from evaluation.models import EvalCase, Manifest


def read_jsonl(path: Path) -> list[dict]:
    """按行读取 JSON 对象；错误包含行号，方便手工标注后排查。"""
    rows = []
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            row = json.loads(line, parse_constant=lambda value: (_ for _ in ()).throw(ValueError(value)))
            if not isinstance(row, dict):
                raise ValueError("每一行必须是对象")
            rows.append(row)
        except (ValueError, TypeError) as exc:
            raise ValueError(f"{path.name}:{number}: JSONL 格式错误: {exc}") from exc
    return rows


def dataset_fingerprint(directory: Path, manifest: Manifest) -> str:
    """同时哈希 manifest 和案例原始字节，数据或别名变化都会产生新版本指纹。"""
    digest = hashlib.sha256()
    for path in [directory / "manifest.json", directory / manifest.cases_file]:
        digest.update(path.read_bytes())
    return digest.hexdigest()


def load_dataset(directory: str | Path, split: str | None = None, allow_unreviewed: bool = False):
    """先验证整个数据集再筛选 split，避免只读 test 时漏检 dev/test 泄漏。"""
    directory = Path(directory).resolve()
    manifest = Manifest.model_validate_json((directory / "manifest.json").read_text(encoding="utf-8"))
    case_path = (directory / manifest.cases_file).resolve()
    if not case_path.is_relative_to(directory):
        raise ValueError("cases_file 必须位于数据集目录内")
    cases = [EvalCase.model_validate(row) for row in read_jsonl(case_path)]
    if not cases:
        raise ValueError("数据集不能为空")
    seen_cases: set[str] = set()
    groups: dict[tuple[str, str], str] = {}
    for case in cases:
        if case.case_id in seen_cases:
            raise ValueError(f"case_id 重复: {case.case_id}")
        seen_cases.add(case.case_id)
        keys = [("jd_template", case.template_group)]
        keys.append(("jd_text", hashlib.sha256(" ".join(case.jd_text.split()).encode()).hexdigest()))
        for candidate in case.candidates:
            keys.extend([("identity", candidate.identity_group), ("document", candidate.document_group)])
            normalized = " ".join(candidate.resume_text.split())
            keys.append(("resume_text", hashlib.sha256(normalized.encode()).hexdigest()))
        for key in keys:
            previous = groups.setdefault(key, case.split)
            if previous != case.split:
                raise ValueError(f"跨 split 数据泄漏: {key[0]}，{previous} / {case.split}")
    selected = [case for case in cases if split is None or case.split == split]
    if not selected:
        raise ValueError(f"split={split} 没有案例")
    reviewed = manifest.annotation_source == "human_reviewed" and "ranking" in manifest.human_reviewed_facets and all(
        case.annotation_status in {"reviewed", "adjudicated"} and case.reviewers for case in selected
    )
    if manifest.purpose == "benchmark" and not reviewed and not allow_unreviewed:
        raise ValueError("benchmark 尚未完成人工标注；仅试跑时使用 --allow-unreviewed")
    # 正式能力声明同时要求 benchmark 目的和已审标签，合成 smoke 永远不满足。
    formal = manifest.purpose == "benchmark" and reviewed
    return manifest, selected, dataset_fingerprint(directory, manifest), formal
