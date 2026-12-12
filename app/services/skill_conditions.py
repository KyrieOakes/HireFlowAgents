"""把岗位中明确写出的成组要求拆成可核对的词。只读岗位短语，不让模型替 HR 添加门槛。"""

from __future__ import annotations

import re
from functools import lru_cache

# 只拆分意思明确的枚举。保留 C++、C# 等带符号的词，避免退化成 C。
_TERM = r"[A-Za-z][A-Za-z0-9.+#_-]{0,31}"
_SEP = r"\s*(?:[/、,，]|或者|或)\s*"
_LIST = re.compile(rf"(?<![A-Za-z0-9.+#_-]){_TERM}(?:{_SEP}{_TERM}){{1,15}}(?![A-Za-z0-9.+#_-])")
_ANY = re.compile(r"任选(?:其)?一|任意一|至少.{0,6}一(?:门|项|种|个)|其中一|其一|之一|中(?:的)?一(?:门|项|种|个)|"
                  r"[二三四五六七八九十2-9]选一|任一|一门编程语言")
# 句子同时包含“或”和多项要求时不能擅自放宽。多项数量、否定和复合句保留原句交给人工核对。
_MIXED = re.compile(r"且|以及|同时|并且|必须都|均需|都要|不要求|无需|不接受|不能|不得|不含|不包括|"
                    r"[两二三四五六七八九十2-9](?:门|项|种|个)|选[两二三四五六七八九十2-9]")
# 中文基础能力经常被旧岗位解析成一个清单。没有明确“或”的清单要逐项找到线索。
_BASICS = re.compile(r"^(?:掌握|熟悉|了解|具备|精通)?(?:基础)?(算法|数据结构)(?:、|和|与|及|以及)(算法|数据结构)(?:等)?(?:基础知识|基础|知识)?$")
# 只有明确要求智能体项目相关经验时才做主题匹配，普通英语 agent、代理商等不等于开发经历。
_AGENT_EXPERIENCE = re.compile(
    r"^(?:具有|具备|有|拥有|熟悉)?(?:AI\s*)?(?:Agent|智能体)(?:开发|应用开发|应用|框架|项目|构建|搭建)"
    r"(?:[、,，/](?:AI\s*)?(?:Agent|智能体)\s*(?:开发|框架|Skills?|应用|项目))*"
    r"(?:等)?(?:相关)?(?:项目)?经验(?:者)?(?:优先|加分)?$", re.I,
)


@lru_cache(maxsize=512)
def skill_group(label: str) -> tuple[str, tuple[str, ...]]:
    """返回任一、全部、项目方向或普通单项。含混的复合句原样保留，避免对岗位擅作决定。"""
    clean = label.strip().rstrip("，,。；;！! ").strip()
    basics = _BASICS.fullmatch(clean)
    if basics:
        return "all", tuple(dict.fromkeys(basics.groups()))
    if _AGENT_EXPERIENCE.fullmatch(re.sub(r"\s+", "", clean)):
        return "project", ("Agent", "智能体")
    # 只认一组明确的备选项，不能把“Python 和 Java”当成二选一。
    groups = list(_LIST.finditer(clean))
    if len(groups) == 1 and not _MIXED.search(clean):
        group = groups[0]
        # 例示短语中的逗号只在枚举前去掉，其他分句仍保留，防止吞掉并列的硬性条件。
        prefix = re.sub(r"[，,]\s*(?:例如|比如|如)\s*$", "", clean[:group.start()])
        remainder = prefix + clean[group.end():]
        if ("或" in group.group() or _ANY.search(clean)) and not re.search(r"[A-Za-z]|[和与、，,。；;]", remainder):
            choices = tuple(dict.fromkeys(re.split(_SEP, group.group())))
            if len(choices) >= 2:
                return "any", choices
    return "single", (clean or label,)


def group_guidance(labels: list[str]) -> list[str]:
    """评分提示和初筛展示使用同一份分组，方便人核实每条要求的含义。"""
    result = []
    for label in labels:
        if not isinstance(label, str):
            continue
        mode, terms = skill_group(label)
        if mode == "any":
            result.append("任选一项 · " + "、".join(terms))
        elif mode == "all":
            result.append("逐项核对 · " + "、".join(terms))
        elif mode == "project":
            result.append("看项目经历 · Agent / 智能体")
    return list(dict.fromkeys(result))
