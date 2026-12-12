"""固定评测样本和名额，独立重放原关键词与简历原文复查。不会调用大模型或连接招聘库。"""

import argparse
import hashlib
import json
import random
from pathlib import Path

from app.services.pre_screening import pre_screen_candidates
from app.services.screening import review_pool

SOURCE = Path(__file__).parent / "published" / "dashboard.json"
REPORT = SOURCE.with_name("screening.json")
SHUFFLES = 20


def compare(scene: dict) -> tuple[list[str], dict]:
    """使用同一岗位和同一批候选人。先产生两个名单，再读取预设等级进行核对。"""
    candidates = scene["candidates"]
    jd = scene["jd_profile"]
    profiles = [dict(person["profile"], candidate_id=person["candidate_id"]) for person in candidates]
    texts = {person["candidate_id"]: person["resume_text"] for person in candidates}
    budget = min(len(profiles), max(3 * scene["k"], 15))
    baseline = pre_screen_candidates(jd, profiles, budget)
    before = {person["candidate_id"] for person in baseline}
    after = review_pool(jd, profiles, texts, baseline)["recommended"]
    if len(before) != budget or len(set(after)) != budget:
        raise ValueError("复查前后的名额不一致")
    if before != {c["candidate_id"] for c in candidates if c["recalled"]}:
        raise ValueError("关键词结果和已发布的基线不一致，请先检查实验来源")

    # 打乱输入只能改变完全并列样本的旧基线。没有截断时只看集合，不要求改变旧版顺序。
    for seed in range(SHUFFLES):
        shuffled = profiles[:]
        random.Random(seed).shuffle(shuffled)
        first = pre_screen_candidates(jd, shuffled, budget)
        new = review_pool(jd, shuffled, texts, first)["recommended"]
        if set(after) != set(new):
            raise ValueError(f"调整输入顺序后名单发生变化：{scene['case_id']}，种子 {seed}")

    # 预设等级只在这里使用，禁止交给生产排序。没有合格者时召回率没有定义。
    truth = {person["candidate_id"] for person in candidates if person["grade"] >= 2}
    kept = [len(truth & ids) for ids in (before, set(after))]
    return after, {
        "title": scene["title"], "count": len(candidates), "budget": budget, "qualified": len(truth),
        "kept": kept, "other": [budget - n for n in kept],
    }


def run(source: bytes) -> tuple[dict, list[dict]]:
    """网页额外读取的文件只包含快照摘要和入围编号。统计从同一组预设标签推导。"""
    scenes = json.loads(source)["dataset"]["cases"]
    ids, metrics = {}, []
    for scene in scenes:
        ids[scene["case_id"]], result = compare(scene)
        metrics.append(result)
    return {"source_sha256": hashlib.sha256(source).hexdigest(), "recommended": ids}, metrics


def main() -> None:
    """默认只打印前后对照。显式传入 --publish 才会更新单独的复查文件。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--publish", action="store_true", help="更新合成样本复查名单，不修改原评测报告")
    args = parser.parse_args()
    report, metrics = run(SOURCE.read_bytes())
    for row in metrics:
        start, end = row["kept"]
        old, new = row["other"]
        print(f"{row['title']} · {row['count']} 份，保留 {row['budget']} 份 · "
              f"预设合格 {row['qualified']} 人，留住 {start} → {end} 人，其他入围 {old} → {new} 人")
    print(f"每组重排 {SHUFFLES} 次，复查后的入围集合均一致。本次仅比较初筛，无额外模型调用。")
    if args.publish:
        REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
