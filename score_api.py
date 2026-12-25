"""Bounded local Page-OMR subprocess, isolated from the study server."""
import json
import os
import subprocess
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OMR = ROOT / "omr"
MAX_BYTES = 30 * 1024 * 1024
_busy = threading.Lock()


def recognize(data: bytes, page: int):
    if not data or len(data) > MAX_BYTES or not 1 <= page <= 9999:
        return {"error": "文件大小或页码无效。"}
    python = OMR / ".venv" / "bin" / "python"
    if not python.is_file():
        return {"error": "本地识别环境未安装，请先运行 Page-OMR 安装脚本。"}
    if not _busy.acquire(blocking=False):
        return {"error": "另一页乐谱正在识别，请稍后再试。"}
    try:
        with tempfile.TemporaryDirectory(prefix="xianjian-omr-") as folder:
            source = Path(folder) / "input"
            source.write_bytes(data)
            try:
                process = subprocess.run(
                    [str(python), str(OMR / "recognize_score.py"), str(source), "--page", str(page)],
                    cwd=ROOT, capture_output=True, text=True, timeout=900,
                    env={**os.environ, "HF_HUB_OFFLINE": "1", "PYTHONUNBUFFERED": "1"},
                )
            except subprocess.TimeoutExpired:
                return {"error": "识别超过 15 分钟，请尝试清晰的单页图片。"}
            try:
                result = json.loads(process.stdout)
            except (ValueError, UnicodeError):
                return {"error": "本地识别进程异常退出，请检查模型环境。"}
            if not isinstance(result, dict):
                return {"error": "识别结果格式无效。"}
            if process.returncode and not result.get("error"):
                return {"error": "识别进程异常退出。"}
            return result
    except OSError:
        return {"error": "本地识别服务无法启动。"}
    finally:
        _busy.release()
