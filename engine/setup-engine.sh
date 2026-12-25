#!/bin/zsh
# 恢复 engine/ 下被 .gitignore 排除的本地转写组件：
#   whisper-cli   whisper.cpp v1.8.2 本地编译的 CPU 版命令行
#   model.bin     Whisper small 多语言 q5_1 量化模型
#   deps/opencc   OpenCC Python 0.1.7（transcribe.py 繁简转换）
# 已有文件会跳过；删除对应文件可单独重建。
set -eu
cd "${0:A:h}"
# Apple Silicon 的 Homebrew 在 /opt/homebrew/bin，Intel 在 /usr/local/bin
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

WHISPER_VERSION="v1.8.2"
WHISPER_REPO="https://github.com/ggml-org/whisper.cpp.git"
MODEL_URL="https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin"
MODEL_SHA256="ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb"
OPENCC_VERSION="0.1.7"

require_network() {
  local host="$1"
  if ! curl --silent --show-error --head --location --connect-timeout 8 --max-time 20 "https://$host/" >/dev/null; then
    print -u2 "无法访问 $host，请检查网络后重试。"
    exit 1
  fi
}

if [[ ! -f model.bin ]]; then
  require_network huggingface.co
  print "下载 Whisper small q5_1 模型（约 181 MB）……"
  tmp="model.bin.part"
  curl --fail --location --retry 3 --output "$tmp" "$MODEL_URL"
  actual="$(shasum -a 256 "$tmp" | cut -d' ' -f1)"
  if [[ "$actual" != "$MODEL_SHA256" ]]; then
    rm -f "$tmp"
    print -u2 "模型校验失败：期望 $MODEL_SHA256，实际 $actual"
    exit 1
  fi
  mv "$tmp" model.bin
else
  print "已存在 model.bin，跳过下载。"
fi

if [[ ! -x whisper-cli ]]; then
  require_network github.com
  for tool in git cmake; do
    if ! command -v "$tool" >/dev/null; then
      print -u2 "缺少 $tool，请先安装（例如 brew install $tool）。"
      exit 1
    fi
  done
  print "编译 whisper.cpp $WHISPER_VERSION 的 whisper-cli……"
  src="$(mktemp -d)"
  trap 'rm -rf "$src"' EXIT
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$WHISPER_VERSION" "$WHISPER_REPO" "$src/whisper"
  # BUILD_SHARED_LIBS=OFF 生成不依赖构建目录的单文件可执行程序；
  # GGML_METAL=OFF 与 README 一致只做 CPU 推理（Metal 在部分 Intel 显卡上结果异常）
  cmake -S "$src/whisper" -B "$src/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_METAL=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF >/dev/null
  cmake --build "$src/build" --target whisper-cli -j >/dev/null
  install -m 755 "$src/build/bin/whisper-cli" whisper-cli
  rm -rf "$src"
  trap - EXIT
else
  print "已存在 whisper-cli，跳过编译。"
fi

if [[ ! -d deps/opencc ]]; then
  require_network pypi.org
  if ! command -v python3 >/dev/null; then
    print -u2 "缺少 python3，请先安装 Python 3（建议 3.11 及以上）。"
    exit 1
  fi
  print "安装 OpenCC Python $OPENCC_VERSION 到 deps/……"
  mkdir -p deps
  # 用临时 venv 中的 pip 安装，避免 Homebrew Python 的 externally-managed 限制
  venv="$(mktemp -d)"
  python3 -m venv "$venv"
  "$venv/bin/python" -m pip install --quiet --disable-pip-version-check --no-deps --target deps "opencc-python-reimplemented==$OPENCC_VERSION"
  rm -rf "$venv"
else
  print "已存在 deps/opencc，跳过安装。"
fi

print "engine/ 已就绪：whisper-cli、model.bin、deps/opencc"
