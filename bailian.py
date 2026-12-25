"""Beijing DashScope file transcription. API credentials stay in macOS Keychain."""

import json
import os
import re
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit
import requests
from keyring.backends.macOS import Keyring
from transcribe import library, write, zh

BASE = "https://dashscope.aliyuncs.com/api/v1"
MODELS = {
    "paraformer-v2": 0.00008,
    "fun-asr": 0.00022,
    "qwen3-asr-flash-filetrans": 0.00022,
}
QWEN = "qwen3-asr-flash-filetrans"
SAMPLES = (1, 5, 86)
ROOT = Path(os.environ.get("VIOLIN_CLOUD", "data/bailian"))
SERVICE = "local.violin.xianjian.dashscope"
ACCOUNT = "cn-beijing"
active = {}
guard = threading.Lock()


class CloudError(Exception):
    pass


def key():
    try:
        return Keyring().get_password(SERVICE, ACCOUNT) or os.environ.get(
            "DASHSCOPE_API_KEY", ""
        )
    except Exception:
        raise CloudError("无法读取登录钥匙串，请检查 macOS 授权") from None


def configure(token):
    token = token.strip()
    if not re.fullmatch(r"sk-[a-zA-Z0-9_.-]{10,512}", token):
        raise CloudError("请粘贴北京地域完整的百炼 API Key")
    policy(token, "paraformer-v2")
    try:
        Keyring().set_password(SERVICE, ACCOUNT, token)
    except Exception:
        raise CloudError("验证通过，但未能写入 macOS 登录钥匙串") from None


def request(method, url, phase, **kwargs):
    try:
        r = requests.request(
            method,
            url,
            timeout=(180 if phase == "上传" else 12, 120),
            allow_redirects=False,
            **kwargs,
        )
        if not 200 <= r.status_code < 300:
            reason = {
                401: "密钥无效或地域不符",
                403: "请检查模型权限、服务开通及余额",
                429: "调用限流或额度不足",
            }.get(r.status_code, "请求失败")
            try:
                code = r.json().get("code", "")
            except ValueError:
                code = ""
            code = code if re.fullmatch(r"[\w.-]{1,64}", str(code)) else ""
            raise CloudError(f"{phase} · HTTP {r.status_code} {reason} {code}")
        return r.json() if phase != "上传" else None
    except (requests.RequestException, ValueError):
        raise CloudError(
            phase + "失败，请检查网络。提交超时时请先核对百炼调用记录。"
        ) from None


def policy(token, model):
    return request(
        "GET",
        BASE + "/uploads",
        "获取上传凭证",
        headers={"Authorization": "Bearer " + token},
        params={"action": "getPolicy", "model": model},
    )["data"]


def oss(url):
    url = re.sub("^http://", "https://", url)
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not (parsed.hostname or "").endswith(
        ".aliyuncs.com"
    ):
        raise CloudError("百炼返回的文件地址不受支持")
    return url


def extract(i, path):
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-loglevel",
            "error",
            "-i",
            "videos/" + library[i - 1]["name"],
            "-map",
            "0:a:0",
            "-vn",
            "-map_metadata",
            "-1",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "flac",
            str(path),
        ],
        check=True,
        timeout=300,
    )


def upload(token, model, path):
    p = policy(token, model)
    name = uuid.uuid4().hex + ".flac"
    obj = p["upload_dir"] + "/" + name
    data = {
        "OSSAccessKeyId": p["oss_access_key_id"],
        "Signature": p["signature"],
        "policy": p["policy"],
        "x-oss-object-acl": p["x_oss_object_acl"],
        "x-oss-forbid-overwrite": p["x_oss_forbid_overwrite"],
        "key": obj,
        "success_action_status": "200",
    }
    with path.open("rb") as f:
        request(
            "POST",
            oss(p["upload_host"]),
            "上传",
            data=data,
            files={"file": (name, f, "audio/flac")},
        )
    return "oss://" + obj


def payload(model, url):
    params = {"channel_id": [0]}
    if model == "paraformer-v2":
        params.update(timestamp_alignment_enabled=True, language_hints=["zh"])
    if model == QWEN:
        params["enable_words"] = True
    source = (
        {"file_url": url}
        if model == "qwen3-asr-flash-filetrans"
        else {"file_urls": [url]}
    )
    return {"model": model, "input": source, "parameters": params}


def parse(data, duration):
    cues = []
    for track in data["transcripts"]:
        if track.get("text", "").strip() and not track.get("sentences"):
            raise CloudError("结果缺少句级时间戳")
        for sentence in track.get("sentences", []):
            a = max(0, float(sentence["begin_time"]) / 1000)
            b = min(duration, float(sentence["end_time"]) / 1000)
            text = zh.convert(sentence["text"].strip())
            if text and a < b:
                cues.append([a, b, text])
    return dict(cues=sorted(cues), done=True, end=duration)


def result_url(output):
    result = output.get("result") or (output.get("results") or [{}])[0]
    if result.get("subtask_status", "SUCCEEDED") != "SUCCEEDED" or not result.get(
        "transcription_url"
    ):
        raise CloudError("百炼未返回有效的转写文件，请查看控制台任务记录")
    return oss(result["transcription_url"])


def file(i, model):
    return ROOT / model / f"{i}.json"


def read_cloud(i, model):
    path = file(i, model)
    return json.loads(path.read_text()) if path.exists() else None


def raw_file(i):
    return ROOT / "words" / f"{i}.json"


def job(i, model, token):
    if model != QWEN:
        return fetch_job(i, model, token)
    from captions import segment
    import fcntl

    locks = ROOT / "locks"
    locks.mkdir(exist_ok=True, parents=True)
    with (locks / f"{i}.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not raw_file(i).exists():
            fetch_job(i, model, token)
        data = json.loads(raw_file(i).read_text())
        result = segment(data, library[i - 1]["d"], i)
        dest = file(i, model)
        dest.parent.mkdir(parents=True, exist_ok=True)
        write(dest, result)


def fetch_job(i, model, token):
    path = raw_file(i) if model == QWEN else file(i, model)
    path.parent.mkdir(exist_ok=True, parents=True)
    task = path.with_suffix(".task")
    headers = {"Authorization": "Bearer " + token}
    start = time.monotonic()
    if not task.exists():
        with tempfile.TemporaryDirectory() as folder:
            audio = Path(folder) / "sample.flac"
            extract(i, audio)
            url = upload(token, model, audio)
        reply = request(
            "POST",
            BASE + "/services/audio/asr/transcription",
            "提交",
            headers={
                **headers,
                "X-DashScope-Async": "enable",
                "X-DashScope-OssResourceResolve": "enable",
            },
            json=payload(model, url),
        )
        write(task, {"id": reply["output"]["task_id"]})
    task_id = json.loads(task.read_text())["id"]
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", task_id):
        raise CloudError("无效任务编号")
    for _ in range(600):
        output = request("GET", BASE + "/tasks/" + task_id, "查询", headers=headers)[
            "output"
        ]
        status = output["task_status"]
        if status == "SUCCEEDED":
            try:
                url = result_url(output)
            except CloudError:
                task.unlink()
                raise
            data = request("GET", url, "下载")
            if model == QWEN:
                result = {"transcripts": data["transcripts"]}
            else:
                result = parse(data, library[i - 1]["d"])
            result["elapsed"] = round(time.monotonic() - start, 1)
            write(path, result)
            task.unlink()
            return
        if status not in ("PENDING", "RUNNING", "QUEUED"):
            code = str(output.get("code", status))
            if model == QWEN and code == "SUCCESS_WITH_NO_VALID_FRAGMENT":
                write(
                    path,
                    {
                        "transcripts": [],
                        "code": code,
                        "elapsed": round(time.monotonic() - start, 1),
                    },
                )
                task.unlink()
                return
            task.unlink()
            raise CloudError(
                "转写失败 · "
                + (code if re.fullmatch(r"[\w.-]{1,64}", code) else "请在百炼查看详情")
            )
        time.sleep(3)
    raise CloudError("任务仍在运行，再次点击可继续查询")


def run(keys, token):
    for pair in keys:
        with guard:
            active[pair] = "处理中"
        try:
            job(*pair, token)
            message = ""
        except CloudError as e:
            message = str(e)
        except subprocess.SubprocessError:
            message = "音频提取失败"
        except Exception:
            message = "处理失败，请检查模型权限或返回格式"
        with guard:
            active[pair] = message


def enqueue(i=None, model=None):
    if i is not None and (model not in MODELS or not 1 <= i <= len(library)):
        raise CloudError("未知课程或模型")
    token = key()
    if not token:
        raise CloudError("请先保存百炼 API Key")
    pairs = [(i, model)] if i else [(n, m) for n in SAMPLES for m in MODELS]
    with guard:
        keys = [
            p
            for p in pairs
            if active.get(p) not in ("等待中", "处理中") and not file(*p).exists()
        ]
        if keys:
            for pair in keys:
                active[pair] = "等待中"
            threading.Thread(target=run, args=(keys, token), daemon=True).start()
    return len(keys)


def report(i):
    out = {}
    with guard:
        for n in set((*SAMPLES, i)):
            out[n] = {}
            for m in MODELS:
                s = read_cloud(n, m)
                detail = {
                    "status": active.get(
                        (n, m),
                        "可继续查询"
                        if file(n, m).with_suffix(".task").exists()
                        else "未生成",
                    )
                }
                if s:
                    detail.update(
                        status="完成",
                        count=len(s["cues"]),
                        elapsed=s["elapsed"],
                        chars=sum(len(c[2]) for c in s["cues"]),
                    )
                out[n][m] = detail
    return out
