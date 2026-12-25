#!/bin/bash
# Install the official Page-OMR model into the project-local Python environment.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
# Apple Silicon 的 Homebrew 在 /opt/homebrew/bin，Intel 在 /usr/local/bin
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
export PIP_CACHE_DIR="$ROOT/.cache/pip"
export HF_HOME="$ROOT/.cache/huggingface"
export PIP_DISABLE_PIP_VERSION_CHECK=1
export PIP_REQUIRE_VIRTUALENV=true
export CUDA_VISIBLE_DEVICES=""

if [[ ! -x .venv/bin/python ]]; then
    if ! command -v python3.11 >/dev/null; then
        echo "需要 Python 3.11。Apple Silicon 可用 brew install python@3.11 安装后重试。" >&2
        exit 1
    fi
    python3.11 -m venv --system-site-packages .venv
fi
PY="$ROOT/.venv/bin/python"
"$PY" - <<'PY'
import platform, sys
assert sys.prefix != sys.base_prefix, "Expected a local venv"
assert sys.version_info[:2] == (3, 11), "Python 3.11 required"
print(f"Environment: {platform.machine()} / Python {platform.python_version()}", flush=True)
PY

require_network() {
    local host="$1"
    if ! curl --silent --show-error --head --location --connect-timeout 8 --max-time 20 "https://$host/" >/dev/null; then
        echo "Cannot reach $host. Retry with a working network." >&2
        exit 1
    fi
}

if [[ ! -e upstream/page-omr ]]; then
    require_network github.com
    mkdir -p upstream
    git clone --depth 1 https://github.com/tobiashornbogen/page-omr.git upstream/page-omr
fi
if [[ ! -f upstream/page-omr/pyproject.toml ]]; then
    echo 'Upstream checkout incomplete; inspect upstream/page-omr before retrying.' >&2
    exit 1
fi
git -C upstream/page-omr rev-parse HEAD

# Check Page-OMR itself, not unrelated pre-existing packages exposed by the venv.
# Reuse an already successful install instead of requiring PyPI again.
if ! "$PY" "$ROOT/check_dependencies.py"; then
    require_network pypi.org
    "$PY" -m pip install --prefer-binary -c "$ROOT/constraints.txt" -e "$ROOT/upstream/page-omr"
    "$PY" "$ROOT/check_dependencies.py"
fi

# Download only the public official checkpoint and its encoder, not training data.
# Reuse the cache when running offline.
echo 'Checking model and encoder cache; missing files will be downloaded from Hugging Face.'
"$PY" - <<'PY'
from huggingface_hub import snapshot_download
from pathlib import Path
from huggingface_hub.errors import LocalEntryNotFoundError

def ensure(repo, patterns, required):
    try:
        path = Path(snapshot_download(repo_id=repo, local_files_only=True, allow_patterns=patterns))
        if all((path / file).is_file() for file in required):
            print(f"Cached: {repo}: {path}", flush=True)
            return
    except LocalEntryNotFoundError:
        pass
    print(f"Downloading: {repo}", flush=True)
    path = Path(snapshot_download(repo_id=repo, allow_patterns=patterns))
    if not all((path / file).is_file() for file in required):
        raise RuntimeError(f"Incomplete checkpoint: {repo}")
    print(path, flush=True)

ensure("tobiashornbogen/page-omr-a1-kern", ["config.yaml", "omr_model.pt", "*.json", "README.md"], ["config.yaml", "omr_model.pt", "tokenizer_kern_bpe_a1.json"])
ensure("facebook/dinov2-base", ["config.json", "model.safetensors"], ["config.json", "model.safetensors"])
PY

if [[ "${1:-}" == "--sample" ]]; then
    mkdir -p "$ROOT/results"
    result="$ROOT/results/sample-$(date +%Y%m%d-%H%M%S).krn"
    echo 'Running official example page in CPU FP32; this may take some time.'
    "$PY" "$ROOT/run_page_omr.py" "$ROOT/upstream/page-omr/examples/sample_pages/sample.png" --output "$result"
    "$PY" -m mcr.cli score "$result" "$ROOT/upstream/page-omr/examples/sample_pages/sample.krn" --json --diagnostics | tee "$result.metrics.json"
    echo "Example result: $result"
else
    "$PY" "$ROOT/run_page_omr.py" --check-model
    echo 'Model loaded on CPU; an actual image transcription test is still required.'
fi
