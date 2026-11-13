"""证据专项入口：需要实际 RAG 预测或回放；原文引用与人工语义复核分别报告。"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from evaluation.cli import main


if __name__ == "__main__":
    raise SystemExit(main(suite="rag"))
