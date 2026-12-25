#!/bin/zsh
# 从仓库恢复可运行环境：编译 macOS 启动器、准备本地转写引擎、安装 Page-OMR、重建派生数据。
# 视频（videos/）不随仓库分发，需要自行放入；其余被 .gitignore 排除的内容都会在此恢复。
# 用法：./setup.sh [--skip-omr]
set -eu
cd "${0:A:h}"
# Apple Silicon 的 Homebrew 在 /opt/homebrew/bin，Intel 在 /usr/local/bin
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if [[ "$(uname -s)" != Darwin ]]; then
  print -u2 "弦间仅支持 macOS。"
  exit 1
fi
for tool in python3 git curl cmake; do
  if ! command -v "$tool" >/dev/null; then
    print -u2 "缺少 $tool，请先安装（可用 brew install $tool）。"
    exit 1
  fi
done
if ! command -v xcrun >/dev/null; then
  print -u2 "缺少 Xcode 命令行工具，请先运行 xcode-select --install。"
  exit 1
fi

skip_omr=false
for arg in "$@"; do
  case "$arg" in
    --skip-omr) skip_omr=true ;;
    -h|--help)
      print "用法：./setup.sh [--skip-omr]"
      print "  --skip-omr  跳过 Page-OMR 安装（之后可运行 bash omr/setup-page-omr.sh --sample）"
      exit 0 ;;
    *)
      print -u2 "未知参数：$arg"
      exit 2 ;;
  esac
done

mkdir -p data

print "==> 1/4 编译 macOS 启动器（macos/build.sh）"
zsh macos/build.sh

print "==> 2/4 准备本地转写引擎（engine/setup-engine.sh）"
zsh engine/setup-engine.sh

if [[ "$skip_omr" == true ]]; then
  print "==> 3/4 已跳过 Page-OMR；需要时运行：bash omr/setup-page-omr.sh --sample"
else
  print "==> 3/4 安装 Page-OMR（omr/setup-page-omr.sh）"
  bash omr/setup-page-omr.sh
fi

print "==> 4/4 重建派生数据（restore-data.sh）"
if [[ -d videos ]] && ls videos | grep -q '\.mp4$'; then
  zsh restore-data.sh
else
  print "未找到 videos/*.mp4，跳过派生数据重建。放入视频后运行：zsh restore-data.sh"
fi

print "完成。双击 弦间.app 或 启动弦间.command 即可运行。"
