"""解析专项入口：真实解析原文或回放已有解析预测，只评已标注字段。"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from evaluation.cli import main


if __name__ == "__main__":
    raise SystemExit(main(suite="parsing"))
