"""统一评测入口；默认运行合成样例的关键词基线，不再使用关键词代理作为金标准。"""

import sys
from pathlib import Path

# 兼容在项目根目录执行 python evaluation/run_eval.py。
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from evaluation.cli import main


if __name__ == "__main__":
    raise SystemExit(main())
