"""岗位条件预演和初筛复查共用的原文匹配。旧关键词实现保留作对照，绝不读取评测标签。"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from functools import lru_cache

# 只合并含义明确的别名。相邻技术不能互相代替，例如 Java 和 JavaScript。
ALIASES = (
    ("PostgreSQL", "Postgres"), ("JavaScript", "JS"), ("TypeScript", "TS"),
    ("Node.js", "NodeJS"), ("Vue.js", "VueJS", "Vue"), ("React.js", "ReactJS", "React"),
    ("Kubernetes", "K8s"), ("Go", "Golang"), ("C#", "CSharp"), ("C++", "CPP"),
    ("生产部署", "上线经验", "生产经验", "上线部署", "生产环境部署", "发布上线", "部署上线", "线上部署",
     "生产上线", "生产环境上线", "生产环境上线经验", "生产环境部署经验", "生产部署经验", "线上部署经验", "部署上线经验"),
)
EXPANSIONS = {alias.casefold(): group for group in ALIASES for alias in group}
# 否定只影响所在的短句，不能把“没用过 Java，但用过 Python”整句判成否定。
_NEGATIVE = re.compile(r"(?:从未|没有|尚无|未曾|不具备|不满足|未达到|没(?:有)?(?:用|做|接触|参与|掌握|使用|学)|不(?:会|懂|熟悉|擅长|了解)|未(?:用|做|接触|参与|掌握|使用|学|做过)|零经验|无(?!锡|障碍|关|论|法确认|缝|损|状态|需|限|线)|缺少)[^，,。；;、\n]{0,12}$")
_AFTER_NEGATIVE = re.compile(r"^\s*(?:经验)?(?:暂?无经验|不熟悉|不会|未使用过|没有经验|未接触)")
_UNCERTAIN = re.compile(r"(?:(?:没(?:有)?|未)(?:提及|提供|说明|披露|确认|列出|提到)|无法确认|待核实|待确认|不详|未知|计划学|准备学|希望学|尚在学习)")
_ACTION = re.compile(r"负责|上线|部署|开发|维护|搭建|设计|实现|交付|实现了|优化|运营|发布|主导|构建|落地|排查|迁移|built|deploy|maintain|implemented", re.I)
_COURSE = re.compile(r"入门练习|仅.{0,5}课程|课程作业|课程项目|课堂练习|仅了解|尚无生产|没有生产|未上线|从未上线|学习中")
_CLAUSE = re.compile(r"[，,。；;、\n]|但(?:是)?|不过")


@lru_cache(maxsize=512)
def _pattern(label: str) -> re.Pattern:
    """用英文边界防止短词误命中；中文和英文技术名之间通常没有空格。"""
    term = re.sub(r"^(?:熟练掌握|熟练使用|熟悉|掌握|精通|具有|具备|了解)\s*", "", label.strip()).strip() or label
    words = EXPANSIONS.get(term.casefold(), (term,))
    expr = "|".join(re.escape(word) for word in words)
    # 简历常写 Python3、Java17 或 PostgreSQL15。版本后缀不应让通用技能漏掉。
    if term.casefold() in ("python", "java", "postgresql", "mysql", "vue", "react"):
        expr = f"(?:{expr})" + r"(?:\d{1,2}(?:\.\d+)*)?"
    left = r"(?<![a-z0-9])" if term[0].isascii() else ""
    right = r"(?![a-z0-9+#])" if term[-1].isascii() else ""
    return re.compile(left + "(?:" + expr + ")" + right, re.I)


def has_term(label: str, text: str) -> bool:
    """检查原文是否出现过该条件，不把同义推断当作已确认的能力。"""
    return bool(label.strip() and _pattern(label).search(text))


def _excerpts(profile: dict, resume: str) -> list[str]:
    """优先从简历原文取片段。只有旧记录没有原文时才回看项目画像。"""
    if not resume.strip():
        resume = "\n".join(
            str(row.get("description") or "") for key in ("projects", "work_experience")
            for row in (profile.get(key) or []) if isinstance(row, dict)
        )
    return [part.strip() for part in re.split(r"[\n。！？；;]", resume) if part.strip()]


@dataclass(frozen=True)
class Signal:
    """明确否定、资料未说明、技能线索和项目上下文用不同等级表达。"""
    kind: str
    excerpt: str = ""


def _find(label: str, skills: list[str], lines: list[str]) -> Signal:
    """检索单项。遇到相互矛盾的信息保留为待核实，不能用画像把否定覆盖掉。"""
    pattern = _pattern(label)
    yes = no = unknown = action = ""
    for line in lines:
        for match in pattern.finditer(line):
            # 只返回命中位置附近的一段，避免把整份简历复制进摘要。
            excerpt = line[max(0, match.start()-60):match.end()+62]
            prefix = _CLAUSE.split(line[max(0, match.start()-22):match.start()])[-1]
            suffix = _CLAUSE.split(line[match.end():match.end()+16])[0]
            if _UNCERTAIN.search(prefix + suffix):
                unknown = excerpt
            elif _NEGATIVE.search(prefix) or _AFTER_NEGATIVE.search(suffix):
                no = excerpt
            else:
                yes = yes or excerpt
                if _ACTION.search(excerpt) and not _COURSE.search(excerpt):
                    action = action or excerpt
    if no and yes:
        return Signal("unknown", no)
    if no:
        return Signal("negative", no)
    if action or yes:
        return Signal("project" if action else "mention", action or yes)
    if unknown:
        return Signal("unknown", unknown)
    tag = next((tag for tag in skills if (hit := pattern.search(tag))
                and not _NEGATIVE.search(tag[:hit.start()]) and not _UNCERTAIN.search(tag)
                and not _AFTER_NEGATIVE.search(tag[hit.end():])), "")
    return Signal("tag", tag[:100]) if tag else Signal("unknown")


def _coverage(states: dict[str, str], required: set[str]) -> str:
    """多项必备中出现否定时先提醒 HR 核对。没有设置必备项时单独显示。"""
    if not required:
        return "none"
    buckets = {states[label] for label in required}
    return "negative" if "negative" in buckets else "unknown" if "unknown" in buckets else "found"


def condition_report(labels: list[str], required: set[str], people: list[tuple[dict, str]], *,
                     initial_required: set[str] | None = None, include_changes: bool = False) -> dict:
    """只返回线索计数。主动展开时返回状态有变化的人名和原因，不返回原文或联系方式。"""
    counts = {name: {"found": 0, "negative": 0, "unknown": 0} for name in labels}
    totals = {"found": 0, "negative": 0, "unknown": 0}
    initial = required if initial_required is None else initial_required
    compare = initial != required
    changes, changed = [], 0
    lookup = set(labels) | initial
    for profile, resume in people:
        lines = _excerpts(profile, resume)
        skills = [s for s in profile.get("skills") or [] if isinstance(s, str)]
        states = {}
        # 对比只多计算已经移除的必备项。相同的条件在同一份简历只查一次。
        for label in lookup:
            kind = _find(label, skills, lines).kind
            state = kind if kind in ("unknown", "negative") else "found"
            states[label] = state
            if label in counts:
                counts[label][state] += 1
        bucket = _coverage(states, required)
        if required:
            totals[bucket] += 1
        if not compare:
            continue
        before = _coverage(states, initial)
        if before == bucket:
            continue
        changed += 1
        if include_changes:
            affected = sorted(label for label in initial ^ required if states[label] != "found")
            changes.append({
                "candidate_id": profile.get("candidate_id", ""),
                "name": profile.get("name") or profile.get("candidate_id") or "未命名",
                "before": before, "after": bucket, "labels": affected,
            })
    return {"total": len(people), "all_required": totals, "conditions": counts, "changed": changed, "changes": changes}


def _labels(jd: dict, key: str) -> list[str]:
    """兼容旧版画像中带空白的技能列表，去除空项和重复项。"""
    return list(dict.fromkeys(s.strip() for s in jd.get(key) or [] if isinstance(s, str) and s.strip()))


def review_pool(jd: dict, profiles: list[dict], texts: dict[str, str], baseline: list[dict],
                pinned: list[str] | None = None) -> dict:
    """固定精排预算，比较技能标签与原文召回。返回短摘要及可供 HR 调整的候选顺序。"""
    required = _labels(jd, "required_skills")
    preferred = _labels(jd, "preferred_skills")
    labels = list(dict.fromkeys(required + preferred))
    original = {p["candidate_id"] for p in baseline}
    budget = len(baseline)
    # 只有岗位明确需要生产经验时，才把上线材料用作同分比较依据。
    # 老岗位保留原有经验描述。主动校准后只参考 HR 选中的项目，防止“仅面试确认”绕回初筛。
    calibrated = bool((jd.get("calibration") or {}).get("confirmed"))
    production = not calibrated and bool(re.search(r"上线|生产环境|生产经验|生产部署", jd.get("experience_requirements") or ""))
    rows = []
    # 仅用于确认预览没有过期，绝不把原始简历写进浏览器的持久存储或日志。
    digest = hashlib.sha256(json.dumps([jd, budget], ensure_ascii=False, sort_keys=True).encode())
    for person in sorted(profiles, key=lambda p: p["candidate_id"]):
        cid = person["candidate_id"]
        text = texts.get(cid) or ""
        digest.update(json.dumps([person, text], ensure_ascii=False, sort_keys=True).encode())
        lines = _excerpts(person, text)
        tags = [v for v in person.get("skills") or [] if isinstance(v, str)]
        exact = {tag.lower() for tag in tags}
        evidence = {label: _find(label, tags, lines) for label in labels}
        found = {key for key, signal in evidence.items() if signal.kind not in ("unknown", "negative")}
        projects = [k for k in labels if evidence[k].kind == "project"]
        bonus = _find("生产部署", tags, lines) if production else None
        # 必备和加分沿用 70/30。项目线索只用于同分比较，初筛不直接决定约面。
        req_hits = len(found.intersection(required))
        pref_hits = len(found.intersection(preferred))
        score = (70 * req_hits / len(required) if required else 35) + (
            30 * pref_hits / len(preferred) if preferred else 15
        )
        contextual = int(bool(bonus and bonus.kind == "project"))
        key = (round(score, 6), contextual, len(projects))
        signal = next((evidence[k] for k in projects or labels if k in found and evidence[k].excerpt), None)
        if contextual and bonus:
            signal = bonus
        if not signal:
            signal = next((s for s in evidence.values() if s.excerpt), None)
        rows.append({
            "candidate_id": cid, "name": person.get("name") or cid,
            "matched": [s for s in labels if s in found],
            "extra_matches": [s for s in labels if s in found and s.lower() not in exact],
            "negative": [s for s in labels if evidence[s].kind == "negative"],
            "unverified": [s for s in labels if evidence[s].kind == "unknown"],
            "original": cid in original, "project": bool(projects or contextual),
            "excerpt": signal.excerpt if signal else "",
            "source": "技能标签" if signal and signal.kind == "tag" else ("简历原文" if text.strip() else "项目画像"),
            "_key": key,
        })
    # 保持完整池的原顺序。真正需要截断时才重排，完全同分按固定编号，避免上传顺序左右结果。
    if budget < len(rows) and (labels or production):
        rows.sort(key=lambda r: r["_key"], reverse=True)
    else:
        order = {p["candidate_id"]: i for i, p in enumerate(baseline)}
        rows.sort(key=lambda r: order.get(r["candidate_id"], budget))
    recommended = [r["candidate_id"] for r in rows[:budget]]
    cutoff = rows[budget-1]["_key"] if budget and budget < len(rows) else None
    chosen = list(pinned or [])
    outside = {r["candidate_id"] for r in rows[budget:]}
    if len(chosen) != len(set(chosen)) or len(chosen) > budget or not set(chosen) <= outside:
        raise ValueError("复查名单有变化，请重新打开初筛复查。")
    # 人工补看的候选人占用原来的名额，补足后不额外增加模型调用。
    fixed = set(chosen)
    recommended_ids = set(recommended)
    remaining = [cid for cid in recommended if cid not in fixed]
    selected = fixed | set(remaining[:budget-len(fixed)])
    for row in rows:
        key = row.pop("_key")
        row["tied"] = key == cutoff
        # 只解释可核对的增量。完全同分保留真实的排序依据，不能把稳定排序归功给 AI。
        reason = ""
        if not row["original"] and row["candidate_id"] in recommended_ids:
            if row["extra_matches"]:
                reason = "标签没有直接写明，复查找到 " + "、".join(row["extra_matches"])
            elif key[1]:
                reason = "技能分相近，原文还有生产部署经历"
            elif row["project"]:
                reason = "原文包含实际项目中的使用线索"
            elif row["tied"]:
                reason = "与末位同分，按固定编号排序，请人工核对"
            else:
                reason = "核对完整简历后，其他人选的线索或排序发生了变化"
        row["reason"] = reason
        row["included"] = row["candidate_id"] in selected
        row["pinned"] = row["candidate_id"] in fixed
    return {
        "budget": budget, "total": len(rows), "fingerprint": digest.hexdigest(),
        "recommended": recommended, "rows": rows, "has_conditions": bool(labels or production),
        "added": [r["candidate_id"] for r in rows if r["included"] and not r["original"]],
        "displaced": [r["candidate_id"] for r in rows if r["original"] and not r["included"]],
    }
