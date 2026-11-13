"""排序专项入口：人工分级标签、关键词基线与 LLM/RAG 方案使用同一计算口径。"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from evaluation.cli import main


if __name__ == "__main__":
    raise SystemExit(main(suite="ranking"))
