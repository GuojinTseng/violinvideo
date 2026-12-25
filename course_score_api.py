"""Per-lesson persistent course score storage (raw screenshots, capture records, merged & edited scores)."""
import hashlib
import json
import os
import re
import threading
import time
from pathlib import Path

import score_api

_LOCK = threading.Lock()
_HASH_RE = re.compile(r"^[0-9a-f]{64}$")
_PNG_SIG = b"\x89PNG\r\n\x1a\n"
_JPEG_SIG = b"\xff\xd8\xff"
MAX_META_BYTES = 32 * 1024 * 1024


def _root() -> Path:
    return Path(os.getenv("VIOLIN_SCORE_DIR", "data/course-scores"))


def _lesson_dir(lesson_id: int) -> Path:
    if type(lesson_id) is not int or lesson_id < 1 or lesson_id > 99999:
        raise ValueError("课号无效")
    return _root() / str(lesson_id)


def _valid_hash(value: str) -> bool:
    return isinstance(value, str) and bool(_HASH_RE.fullmatch(value))


def _default_meta(lesson_id: int) -> dict:
    return {
        "lesson": lesson_id,
        "updatedAt": None,
        "captures": [],
        "mergedScore": None,
        "editedScore": None,
        "editedAt": None,
        "revision": 0,
    }


def list_saved_lesson_ids() -> list[int]:
    root = _root()
    if not root.is_dir():
        return []
    ids = []
    try:
        entries = list(root.iterdir())
    except OSError:
        return []
    for folder in entries:
        if not folder.is_dir() or not folder.name.isdigit():
            continue
        lesson_id = int(folder.name)
        if lesson_id < 1 or lesson_id > 99999:
            continue
        if (folder / "meta.json").is_file():
            ids.append(lesson_id)
    ids.sort()
    return ids


def get_lesson(lesson_id: int) -> dict:
    folder = _lesson_dir(lesson_id)
    meta_path = folder / "meta.json"
    with _LOCK:
        if not meta_path.is_file():
            return _default_meta(lesson_id)
        try:
            data = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return _default_meta(lesson_id)
        if not isinstance(data, dict):
            return _default_meta(lesson_id)
        out = _default_meta(lesson_id)
        out.update(data)
        out["lesson"] = lesson_id
        if not isinstance(out.get("captures"), list):
            out["captures"] = []
        if not isinstance(out.get("revision"), int) or out["revision"] < 0:
            out["revision"] = 0
        return out


def save_image(lesson_id: int, raw: bytes) -> dict:
    folder = _lesson_dir(lesson_id)
    if not raw or len(raw) > score_api.MAX_BYTES:
        raise ValueError("截图文件大小无效")
    if not (raw.startswith(_PNG_SIG) or raw.startswith(_JPEG_SIG)):
        raise ValueError("仅支持 PNG 或 JPEG 截图")
    digest = hashlib.sha256(raw).hexdigest()
    images_dir = folder / "images"
    target = images_dir / f"{digest}.png"
    with _LOCK:
        images_dir.mkdir(parents=True, exist_ok=True)
        if not target.is_file():
            tmp = target.with_suffix(".tmp")
            tmp.write_bytes(raw)
            tmp.replace(target)
    return {
        "imageHash": digest,
        "imageUrl": f"/course-score/{lesson_id}/image/{digest}.png",
        "bytes": len(raw),
    }


def get_image_path(lesson_id: int, image_hash: str):
    if not _valid_hash(image_hash):
        return None
    folder = _lesson_dir(lesson_id)
    path = folder / "images" / f"{image_hash}.png"
    return path if path.is_file() else None


def recognize_image(lesson_id: int, image_hash: str) -> dict:
    path = get_image_path(lesson_id, image_hash)
    if path is None:
        return {"error": "未找到对应的原始截图。"}
    try:
        raw = path.read_bytes()
    except OSError:
        return {"error": "无法读取原始截图。"}
    result = score_api.recognize(raw, 1)
    if isinstance(result, dict) and not result.get("error"):
        # The exact PNG is already persisted and served via /course-score/<id>/image/<hash>.png.
        result = {k: v for k, v in result.items() if k not in ("preview", "kern", "originalKern")}
    return result


def _read_meta_unlocked(lesson_id: int) -> dict:
    folder = _lesson_dir(lesson_id)
    meta_path = folder / "meta.json"
    if not meta_path.is_file():
        return _default_meta(lesson_id)
    try:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return _default_meta(lesson_id)
    if not isinstance(data, dict):
        return _default_meta(lesson_id)
    out = _default_meta(lesson_id)
    out.update(data)
    out["lesson"] = lesson_id
    if not isinstance(out.get("captures"), list):
        out["captures"] = []
    if not isinstance(out.get("revision"), int) or out["revision"] < 0:
        out["revision"] = 0
    return out


def save_lesson(lesson_id: int, payload: dict) -> dict:
    folder = _lesson_dir(lesson_id)
    if not isinstance(payload, dict):
        raise ValueError("数据格式无效")
    captures = payload.get("captures")
    if not isinstance(captures, list) or len(captures) > 500:
        raise ValueError("采集记录数量或格式无效")
    now = int(time.time() * 1000)
    with _LOCK:
        current = _read_meta_unlocked(lesson_id)
        current_rev = int(current.get("revision") or 0)
        expected = payload.get("revision")
        if expected is not None:
            try:
                expected = int(expected)
            except (TypeError, ValueError):
                raise ValueError("版本号无效")
            if expected != current_rev:
                return {
                    "error": "课程乐谱已被更新，请刷新后重试",
                    "conflict": True,
                    "revision": current_rev,
                }
        data = {
            "lesson": lesson_id,
            "updatedAt": now,
            "revision": current_rev + 1,
            "captures": captures,
            "mergedScore": payload.get("mergedScore"),
            "editedScore": payload.get("editedScore"),
            "editedAt": payload.get("editedAt"),
        }
        encoded = json.dumps(data, ensure_ascii=False).encode("utf-8")
        if len(encoded) > MAX_META_BYTES:
            raise ValueError("课程乐谱数据过大")
        folder.mkdir(parents=True, exist_ok=True)
        meta_path = folder / "meta.json"
        tmp = meta_path.with_suffix(".tmp")
        tmp.write_bytes(encoded)
        tmp.replace(meta_path)
    return {"ok": True, "updatedAt": now, "revision": current_rev + 1}
