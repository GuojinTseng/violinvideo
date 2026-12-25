"""乐谱册：导入谱落盘，并汇总课程乐谱目录。"""
import json
import os
import re
import threading
import time
import uuid
from pathlib import Path

import course_score_api

_LOCK = threading.Lock()
_ID_RE = re.compile(r"^[0-9a-f]{32}$")
MAX_SCORE_BYTES = 32 * 1024 * 1024
MAX_TITLE = 200
PENDING_STATUSES = {"pending", "recognizing", "duplicate_suspect", "overlap_pending"}


def _root() -> Path:
    return Path(os.getenv("VIOLIN_BOOK_DIR", "data/score-book"))


def _valid_id(value: str) -> bool:
    return isinstance(value, str) and bool(_ID_RE.fullmatch(value))


def _path(score_id: str) -> Path:
    if not _valid_id(score_id):
        raise ValueError("乐谱编号无效")
    return _root() / f"{score_id}.json"


def _now() -> int:
    return int(time.time() * 1000)


def _clean_title(value, fallback="未命名乐谱") -> str:
    if isinstance(value, str):
        title = " ".join(value.split())
        if title:
            return title[:MAX_TITLE]
    return fallback


def _title_from_score(score: dict, fallback="未命名乐谱") -> str:
    source = score.get("source") if isinstance(score, dict) else None
    if isinstance(source, str) and source.strip():
        name = Path(source.strip()).name
        stem = name.rsplit(".", 1)[0] if "." in name else name
        return _clean_title(stem or name, fallback)
    return fallback


def _validate_score(score) -> dict:
    if not isinstance(score, dict):
        raise ValueError("乐谱格式无效")
    events = score.get("events")
    if not isinstance(events, list) or len(events) > 50000:
        raise ValueError("乐谱音符列表无效")
    headers = score.get("headers", [])
    if headers is None:
        headers = []
    if not isinstance(headers, list):
        raise ValueError("乐谱谱头无效")
    return score


def _measure_count(score) -> int:
    if not isinstance(score, dict):
        return 0
    measures = score.get("measures")
    if isinstance(measures, int) and measures > 0:
        return min(measures, 9999)
    events = score.get("events")
    if isinstance(events, list):
        found = [e.get("measure") for e in events if isinstance(e, dict) and isinstance(e.get("measure"), int)]
        if found:
            return max(1, min(max(found), 9999))
    return 0


def _reviewed_count(score) -> int:
    if not isinstance(score, dict):
        return 0
    reviewed = score.get("reviewedMeasures")
    if not isinstance(reviewed, list):
        return 0
    return len({n for n in reviewed if isinstance(n, int) and n >= 1})


def _read_imported_unlocked(score_id: str):
    path = _path(score_id)
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("id") != score_id:
        return None
    if not isinstance(data.get("score"), dict):
        return None
    if not isinstance(data.get("revision"), int) or data["revision"] < 0:
        data["revision"] = 0
    data["title"] = _clean_title(data.get("title"), _title_from_score(data["score"]))
    if not isinstance(data.get("measure"), int) or data["measure"] < 1:
        data["measure"] = 1
    return data


def _write_imported_unlocked(record: dict) -> None:
    encoded = json.dumps(record, ensure_ascii=False).encode("utf-8")
    if len(encoded) > MAX_SCORE_BYTES:
        raise ValueError("乐谱数据过大")
    folder = _root()
    folder.mkdir(parents=True, exist_ok=True)
    path = _path(record["id"])
    tmp = path.with_suffix(".tmp")
    tmp.write_bytes(encoded)
    tmp.replace(path)


def _imported_summary(record: dict) -> dict:
    score = record["score"]
    return {
        "id": record["id"],
        "kind": "imported",
        "title": record["title"],
        "source": score.get("source") if isinstance(score.get("source"), str) else "",
        "measures": _measure_count(score),
        "reviewed": _reviewed_count(score),
        "updatedAt": record.get("updatedAt"),
        "createdAt": record.get("createdAt"),
        "revision": record["revision"],
        "measure": record.get("measure") or 1,
        "ready": True,
    }


def _lesson_title(library, lesson_id: int) -> str:
    if not isinstance(library, list) or not 1 <= lesson_id <= len(library):
        return f"第 {lesson_id} 课"
    name = library[lesson_id - 1].get("name", "")
    stem = name[4:-4] if isinstance(name, str) and name.endswith(".mp4") else name
    if not isinstance(stem, str):
        return f"第 {lesson_id} 课"
    parts = stem.replace("_", " ").split("：")
    title = parts[1] if len(parts) > 1 else parts[0]
    return title or f"第 {lesson_id} 课"


def _course_summary(library, lesson_id: int) -> dict | None:
    data = course_score_api.get_lesson(lesson_id)
    captures = data.get("captures") if isinstance(data.get("captures"), list) else []
    merged = data.get("mergedScore") if isinstance(data.get("mergedScore"), dict) else None
    edited = data.get("editedScore") if isinstance(data.get("editedScore"), dict) else None
    if not captures and not merged and not edited:
        return None
    active = edited or merged
    pending = sum(1 for c in captures if isinstance(c, dict) and c.get("status") in PENDING_STATUSES)
    return {
        "id": f"course:{lesson_id}",
        "kind": "course",
        "lessonId": lesson_id,
        "title": _lesson_title(library, lesson_id),
        "measures": _measure_count(active) if active else 0,
        "reviewed": _reviewed_count(active) if active else 0,
        "updatedAt": data.get("editedAt") or data.get("updatedAt"),
        "captureCount": len(captures),
        "pending": pending,
        "hasEdited": bool(edited),
        "ready": bool(active) and pending == 0,
        "revision": data.get("revision") or 0,
    }


def list_catalog(library=None) -> dict:
    items = []
    with _LOCK:
        folder = _root()
        files = []
        if folder.is_dir():
            try:
                files = list(folder.glob("*.json"))
            except OSError:
                files = []
        for path in files:
            score_id = path.stem
            if not _valid_id(score_id):
                continue
            record = _read_imported_unlocked(score_id)
            if record:
                items.append(_imported_summary(record))
    max_lesson = len(library) if isinstance(library, list) else 99999
    for lesson_id in course_score_api.list_saved_lesson_ids():
        if lesson_id > max_lesson:
            continue
        summary = _course_summary(library, lesson_id)
        if summary:
            items.append(summary)
    items.sort(key=lambda item: (-(item.get("updatedAt") or 0), item.get("kind") != "imported", item.get("title") or ""))
    return {"items": items}


def get_imported(score_id: str) -> dict:
    with _LOCK:
        record = _read_imported_unlocked(score_id)
    if record is None:
        raise FileNotFoundError("未找到该乐谱")
    return record


def create_imported(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("数据格式无效")
    score = _validate_score(payload.get("score"))
    title = _clean_title(payload.get("title"), _title_from_score(score))
    measure = payload.get("measure")
    if not isinstance(measure, int) or measure < 1:
        measure = 1
    now = _now()
    record = {
        "id": uuid.uuid4().hex,
        "kind": "imported",
        "title": title,
        "createdAt": now,
        "updatedAt": now,
        "revision": 1,
        "measure": measure,
        "score": score,
    }
    with _LOCK:
        _write_imported_unlocked(record)
    return {"ok": True, "id": record["id"], "revision": 1, "updatedAt": now, "title": title}


def save_imported(score_id: str, payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("数据格式无效")
    score = _validate_score(payload.get("score"))
    with _LOCK:
        current = _read_imported_unlocked(score_id)
        if current is None:
            raise FileNotFoundError("未找到该乐谱")
        expected = payload.get("revision")
        if expected is not None:
            try:
                expected = int(expected)
            except (TypeError, ValueError):
                raise ValueError("版本号无效")
            if expected != current["revision"]:
                return {
                    "error": "乐谱已被更新，请从乐谱册重新打开",
                    "conflict": True,
                    "revision": current["revision"],
                }
        title = _clean_title(payload.get("title"), current["title"] or _title_from_score(score))
        measure = payload.get("measure")
        if not isinstance(measure, int) or measure < 1:
            measure = current.get("measure") or 1
        now = _now()
        record = {
            "id": score_id,
            "kind": "imported",
            "title": title,
            "createdAt": current.get("createdAt") or now,
            "updatedAt": now,
            "revision": current["revision"] + 1,
            "measure": measure,
            "score": score,
        }
        _write_imported_unlocked(record)
    return {"ok": True, "id": score_id, "revision": record["revision"], "updatedAt": now, "title": title}


def delete_imported(score_id: str) -> dict:
    with _LOCK:
        path = _path(score_id)
        if not path.is_file():
            raise FileNotFoundError("未找到该乐谱")
        path.unlink()
    return {"ok": True, "id": score_id}
