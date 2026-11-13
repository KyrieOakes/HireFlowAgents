#!/bin/bash
# macOS 双击入口：定位项目、激活专用Conda环境，再交给Python按顺序启动服务。
set -u

# Finder启动时PATH通常不完整，补齐本机常见的Node、Docker和Conda安装目录。
export PATH="$HOME/.local/bin:$HOME/.lmstudio/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
PROJECT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
cd "$PROJECT_DIR" || exit 1

# 失败时保留终端提示，避免双击后窗口闪退而看不到原因。
fail() {
  printf '\n启动未完成：%s\n' "$1"
  if [ -t 0 ]; then read -r -p "按回车关闭此窗口…"; fi
  exit 1
}

# 只激活项目约定的环境，不修改用户的shell配置或其他Python环境。
CONDA_SETUP=""
CONDA_BIN="${CONDA_EXE:-/missing/bin/conda}"
for base in "${CONDA_BIN%/bin/conda}" "$HOME/miniconda3" "$HOME/anaconda3" "$HOME/miniforge3" "/opt/homebrew/Caskroom/miniforge/base" "/opt/anaconda3"; do
  if [ -f "$base/etc/profile.d/conda.sh" ]; then CONDA_SETUP="$base/etc/profile.d/conda.sh"; break; fi
done
[ -n "$CONDA_SETUP" ] || fail "没有找到Conda，请先安装Miniconda。"
# Conda脚本可能引用未定义变量，因此加载期间暂时关闭nounset。
set +u
source "$CONDA_SETUP"
if ! conda activate hireflowagents 2>/dev/null; then
  printf '首次准备：创建 hireflowagents Python 3.11 环境…\n'
  conda create -y -n hireflowagents python=3.11 || fail "Conda环境创建失败，请检查网络。"
  conda activate hireflowagents || fail "无法激活hireflowagents环境。"
fi
set -u

# Python负责就绪检查与进程回收；参数也可用于终端中的 --check / --detach。
python "$PROJECT_DIR/scripts/launch_local.py" "$@"
result=$?
if [ "$result" -ne 0 ]; then fail "详情见上方提示及 .hireflow-run/runtime/ 下的日志。"; fi
