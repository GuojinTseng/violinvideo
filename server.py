import json
import universe
import reading_api
import qa
import score_api
import course_score_api
import score_book_api
import violin_samples
import re
import threading
import uuid
import os
import mimetypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs


library = json.loads(Path("data/library.json").read_text())
TRACK = "qwen3-asr-flash-filetrans"
SUBS = Path("data/bailian") / TRACK

port = int(os.getenv("VIOLIN_PORT", "18310"))
host = f"127.0.0.1:{port}"
# Opt-in preview: independent entry, never mounted by the V2 front end.
SCORE_V3_PREVIEW = os.getenv("VIOLIN_SCORE_V3_PREVIEW") == "1"
SCORE_V3_STATIC = {
    "/score-v3": "static/score-v3/preview.html",
    "/score-v3/preview.css": "static/score-v3/preview.css",
    "/score-v3/preview.js": "static/score-v3/preview.js",
    "/score-v3/preview-data.js": "static/score-v3/preview-data.js",
    "/score-v3/render-test": "static/score-v3/render-test.html",
    "/score-v3/render-test.js": "static/score-v3/render-test.js",
    "/score-v3/layout-test": "static/score-v3/layout-test.html",
    "/score-v3/layout-test.js": "static/score-v3/layout-test.js",
    "/score-v3/validation-test": "static/score-v3/validation-test.html",
    "/score-v3/validation-test.js": "static/score-v3/validation-test.js",
    "/score-v3/proof-test": "static/score-v3/proof-test.html",
    "/score-v3/proof-test.js": "static/score-v3/proof-test.js",
    "/score-v3/novice-sample.js": "static/score-v3/novice-sample.js",
    "/score-v3/ui/actions.js": "static/score-v3/ui/actions.js",
    "/score-v3/ui/course-source.js": "static/score-v3/ui/course-source.js",
    "/score-v3/layout/index.js": "static/score-v3/layout/index.js",
    "/score-v3/layout/scene.js": "static/score-v3/layout/scene.js",
    "/score-v3/layout/beams.js": "static/score-v3/layout/beams.js",
    "/score-v3/layout/hit.js": "static/score-v3/layout/hit.js",
    "/score-v3/layout/metrics.js": "static/score-v3/layout/metrics.js",
    "/score-v3/layout/context.js": "static/score-v3/layout/context.js",
    "/score-v3/layout/support.js": "static/score-v3/layout/support.js",
    "/score-v3/layout/svg.js": "static/score-v3/layout/svg.js",
    "/score-v3/layout/scale.js": "static/score-v3/layout/scale.js",
    "/score-v3/adapters/render-comparison.js": "static/score-v3/adapters/render-comparison.js",
    "/score-v3/storage-test": "static/score-v3/storage/storage-test.html",
    "/score-v3/schema.json": "docs/score-v3/document.schema.json",
    # This one fixed fixture contains only the authorized benchmark and
    # synthetic test notes. No user drafts or arbitrary files are exposed.
    "/score-v3/full-test-fixture.json": "omr/benchmark/bach-bwv1006-menuet1.result.json",
    "/score-v3/test-fixture.json": "docs/score-v3/fixtures/old-autosave.json",
    "/score-v3/fraction.js": "static/score-v3/fraction.js",
    "/score-v3/domain/document.js": "static/score-v3/domain/document.js",
    "/score-v3/domain/shape.js": "static/score-v3/domain/shape.js",
    "/score-v3/domain/references.js": "static/score-v3/domain/references.js",
    "/score-v3/domain/capabilities.js": "static/score-v3/domain/capabilities.js",
    "/score-v3/indexes/measure-inspection.js": "static/score-v3/indexes/measure-inspection.js",
    "/score-v3/validation/inspect.js": "static/score-v3/validation/inspect.js",
    "/score-v3/indexes/read-index.js": "static/score-v3/indexes/read-index.js",
    "/score-v3/adapters/import-inspection.js": "static/score-v3/adapters/import-inspection.js",
    "/score-v3/adapters/legacy-fields.js": "static/score-v3/adapters/legacy-fields.js",
    "/score-v3/adapters/legacy-relations.js": "static/score-v3/adapters/legacy-relations.js",
    "/score-v3/adapters/legacy-migration.js": "static/score-v3/adapters/legacy-migration.js",
    "/score-v3/adapters/project-package.js": "static/score-v3/adapters/project-package.js",
    "/score-v3/storage/indexed-db.js": "static/score-v3/storage/indexed-db.js",
    "/score-v3/storage/repository.js": "static/score-v3/storage/repository.js",
    "/score-v3/storage/storage-test.js": "static/score-v3/storage/storage-test.js",
    # Explicit test-only edit modules; default-off with the preview flag.
    "/score-v3/commands/session.js": "static/score-v3/commands/session.js",
    "/score-v3/commands/heads.js": "static/score-v3/commands/heads.js",
    "/score-v3/commands/rhythm.js": "static/score-v3/commands/rhythm.js",
    "/score-v3/commands/removal.js": "static/score-v3/commands/removal.js",
    "/score-v3/commands/events.js": "static/score-v3/commands/events.js",
    "/score-v3/commands/relations.js": "static/score-v3/commands/relations.js",
    "/score-v3/commands/timing.js": "static/score-v3/commands/timing.js",
    "/score-v3/commands/notation.js": "static/score-v3/commands/notation.js",
    "/score-v3/commands/voices.js": "static/score-v3/commands/voices.js",
    "/score-v3/commands/headers.js": "static/score-v3/commands/headers.js",
    "/score-v3/commands/measures.js": "static/score-v3/commands/measures.js",
    "/score-v3/commands/structure.js": "static/score-v3/commands/structure.js",
    "/score-v3/commands/review.js": "static/score-v3/commands/review.js",
    "/score-v3/validation/export-report.js": "static/score-v3/validation/export-report.js",
}
save = Path(os.getenv("VIOLIN_STATE", "data/study.json"))
state = (
    json.loads(save.read_text())
    if save.exists()
    else {"rows": {}, "days": {}, "prefs": {}, "last": 1}
)
lock = threading.Lock()
latest = {}


def persist():
    tmp = save.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False))
    tmp.replace(save)


def migrate_note_ids():
    seen = set()
    changed = False
    for row in state["rows"].values():
        for note in row.get("notes", []):
            key = note.get("id")
            if not isinstance(key, str) or not key or key in seen:
                note["id"] = str(uuid.uuid4())
                changed = True
            seen.add(note["id"])
    if changed:
        persist()


def selected(i):
    # Keep the original correction keys so existing study files still work.
    edits = state["rows"].get(str(i), {}).get("cloudEdits", {}).get(TRACK, {})
    try:
        data = json.loads((SUBS / f"{i}.json").read_text())
    except (OSError, ValueError):
        data = {"done": False, "cues": [], "error": True}
    return data, edits


def answer_request(args, playback, emit=None):
    result = qa.ask(*args, emit=emit, playback=playback)
    if args[3] is True:
        snapshot = args[4]
        refs = [(s["lesson"], s.get("noteId")) for s in result.get("sources", [])
                if s["kind"] == "我的笔记"]
        with lock:
            changed = any(qa.read_note(snapshot, lesson, key) != qa.read_note(state, lesson, key)
                          for lesson, key in refs)
        if changed:
            return {"error": "回答期间笔记已修改或删除，请重新提问。"}
    return result


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def stream_answer(self, args, playback):
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

        def emit(kind, data):
            raw = json.dumps({"type": kind, "data": data}) + "\n"
            self.wfile.write(raw.encode())
            self.wfile.flush()

        try:
            emit("progress", {"message": "正在查资料…"})
            try:
                result = answer_request(args, playback, emit)
            except (ValueError, TypeError, RecursionError) as exc:
                result = {"error": str(exc)[:160]}
            emit("result", result)
        except (BrokenPipeError, ConnectionResetError):
            return

    def do_POST(self):
        if (
            self.headers.get("Host") != host
            or self.headers.get("Origin") != "http://" + host
        ):
            return self.send_error(403)
        if self.path.split("?")[0] == "/recognize-score":
            try:
                size = int(self.headers.get("Content-Length", "0"))
                page = int(parse_qs(self.path.partition("?")[2]).get("page", ["1"])[0])
                if not 0 < size <= score_api.MAX_BYTES:
                    return self.send_error(413)
                if not 1 <= page <= 9999:
                    return self.send_error(400)
                return self.respond(score_api.recognize(self.rfile.read(size), page))
            except (ValueError, TypeError):
                return self.send_error(400)
        cm = re.fullmatch(r"/course-score/(\d+)/(image|recognize|state)", self.path.split("?")[0])
        if cm:
            lesson_id = int(cm[1])
            if not 1 <= lesson_id <= len(library):
                return self.send_error(400)
            action = cm[2]
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if action == "image":
                    if not 0 < size <= score_api.MAX_BYTES:
                        return self.send_error(413)
                    return self.respond(course_score_api.save_image(lesson_id, self.rfile.read(size)))
                limit = course_score_api.MAX_META_BYTES if action == "state" else 4096
                if not 0 < size <= limit:
                    return self.send_error(413)
                payload = json.loads(self.rfile.read(size))
                if action == "recognize":
                    if not isinstance(payload, dict):
                        raise ValueError("参数无效")
                    return self.respond(course_score_api.recognize_image(lesson_id, payload.get("imageHash", "")))
                return self.respond(course_score_api.save_lesson(lesson_id, payload))
            except (ValueError, TypeError) as e:
                return self.respond({"error": str(e)[:160]})
        book_path = self.path.split("?")[0]
        if book_path == "/score-book/imported" or book_path.startswith("/score-book/imported/"):
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if book_path.endswith("/delete"):
                    if size < 0 or size > 4096:
                        return self.send_error(413)
                    if size:
                        self.rfile.read(size)
                    match = re.fullmatch(r"/score-book/imported/([0-9a-f]{32})/delete", book_path)
                    if not match:
                        return self.send_error(400)
                    return self.respond(score_book_api.delete_imported(match[1]))
                if not 0 < size <= score_book_api.MAX_SCORE_BYTES:
                    return self.send_error(413)
                payload = json.loads(self.rfile.read(size))
                if book_path == "/score-book/imported":
                    return self.respond(score_book_api.create_imported(payload))
                match = re.fullmatch(r"/score-book/imported/([0-9a-f]{32})", book_path)
                if not match:
                    return self.send_error(400)
                return self.respond(score_book_api.save_imported(match[1], payload))
            except FileNotFoundError as e:
                return self.respond({"error": str(e)[:160]})
            except (ValueError, TypeError) as e:
                return self.respond({"error": str(e)[:160]})
        if self.path in ("/ask", "/note-skills"):
            try:
                size = int(self.headers.get("Content-Length", 0))
                if not 0 < size <= (32000 if self.path == "/note-skills" else 96000):
                    return self.send_error(413)
                payload = json.loads(self.rfile.read(size))
                if not isinstance(payload, dict):
                    raise ValueError("提问格式不正确")
                if self.path == "/note-skills":
                    i, at = payload.get("lesson"), payload.get("at")
                    if type(i) is not int or not 1 <= i <= len(library):
                        raise ValueError("课号无效")
                    if type(at) not in (int, float) or not 0 <= at <= library[i-1]["d"]:
                        raise ValueError("笔记时间无效")
                    track, edits = selected(i)
                    cues = [(a, b, edits.get(str(k), t)) for k, (a, b, t) in enumerate(track["cues"])]
                    graph = universe.view()
                    skills = {k: node["name"] for k, node in (graph["base"] | graph["changes"]).items()
                              if node and re.fullmatch(r"s[0-9]+", k)}
                    return self.respond(qa.note_skills(payload.get("text"), at, cues, skills, payload.get("token", "")))
                with lock:
                    snapshot = {"rows": json.loads(json.dumps(state.get("rows", {})))} if payload.get("include_notes") else {}
                args = (payload.get("question"), payload.get("lesson"),
                    payload.get("scope"), payload.get("include_notes", False), snapshot,
                    payload.get("token", ""), payload.get("history", []))
                if payload.get("stream") is True:
                    return self.stream_answer(args, payload.get("playback"))
                return self.respond(answer_request(args, payload.get("playback")))
            except (ValueError, TypeError, RecursionError) as e:
                return self.respond({"error": str(e)[:160]})
        if self.path == "/universe":
            try:
                size = int(self.headers.get("Content-Length", 0))
                if not 0 < size <= 24000000:
                    return self.send_error(413)
                payload = json.loads(self.rfile.read(size))
                if not isinstance(payload, dict):
                    raise ValueError("格式不正确")
                with lock:
                    revision = universe.commit(payload)
                return self.respond({"revision": revision})
            except (ValueError, TypeError, RecursionError) as e:
                return self.respond({"error": str(e)[:160]})
        if self.path != "/save":
            return self.send_error(404)
        n = int(self.headers.get("Content-Length", 0))
        if n > 4000000:
            return self.send_error(413)
        data = json.loads(self.rfile.read(n))
        i = int(data["id"])
        if not 1 <= i <= len(library):
            return self.send_error(400)
        with lock:
            stamp = data["stamp"]
            if stamp >= latest.get(i, 0):
                state["rows"][str(i)] = data["row"]
                latest[i] = stamp
            if not data.get("rowOnly") and stamp >= latest.get("prefs", 0):
                state["last"] = i
                state["prefs"] = data["prefs"]
                latest["prefs"] = stamp
            day = data["day"]
            state["days"][day] = state["days"].get(day, 0) + data["seconds"]
            persist()
        self.respond(True)

    def do_GET(self):
        if self.headers.get("Host") != host:
            return self.send_error(403)
        path = self.path.split("?")[0]
        if path == "/violin-samples":
            return self.respond(violin_samples.violin_samples())
        if path == "/reading":
            query = parse_qs(self.path.partition("?")[2])
            try:
                return self.respond(reading_api.reading(query.get("mode",["index"])[0],query.get("key",[""])[0]))
            except ValueError:
                return self.send_error(400)
        if path == "/universe":
            with lock:
                graph = universe.view()
            return self.respond(graph)
        if path == "/find":
            term = (
                parse_qs(self.path.partition("?")[2])
                .get("q", [""])[0]
                .strip()
                .casefold()
            )
            hits = []
            if term:
                for x in library:
                    j = x["id"]
                    track, edits = selected(j)
                    for k, (a, b, t) in enumerate(track["cues"]):
                        text = edits.get(str(k), t)
                        if term in text.casefold():
                            hits.append([j, a, text])
                            if len(hits) >= 200:
                                return self.respond(hits)
            return self.respond(hits)
        if path == "/init":
            with lock:
                return self.respond(dict(library=library, state=state))
        if path == "/score-book":
            return self.respond(score_book_api.list_catalog(library))
        imported = re.fullmatch(r"/score-book/imported/([0-9a-f]{32})", path)
        if imported:
            try:
                return self.respond(score_book_api.get_imported(imported[1]))
            except FileNotFoundError:
                return self.send_error(404)
            except ValueError:
                return self.send_error(400)
        cs = re.fullmatch(r"/course-score/(\d+)", path)
        if cs and 1 <= int(cs[1]) <= len(library):
            return self.respond(course_score_api.get_lesson(int(cs[1])))
        csi = re.fullmatch(r"/course-score/(\d+)/image/([0-9a-f]{64})\.png", path)
        if csi and 1 <= int(csi[1]) <= len(library):
            p = course_score_api.get_image_path(int(csi[1]), csi[2])
            if not p:
                return self.send_error(404)
            raw = p.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "max-age=86400")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.end_headers()
            self.wfile.write(raw)
            return
        m = re.fullmatch(r"/(video|thumb|sub)/(\d+)", path)
        if m and 1 <= int(m[2]) <= len(library):
            i = int(m[2])
            if m[1] == "sub":
                data, _ = selected(i)
                return self.respond(dict(data, source=TRACK))
            p = (
                Path("videos") / library[i - 1]["name"]
                if m[1] == "video"
                else Path(f"data/thumbs/{i}.jpg")
            )
        elif SCORE_V3_PREVIEW and path in SCORE_V3_STATIC:
            p = Path(SCORE_V3_STATIC[path])
        elif path in [
            "/",
            "/app.js",
            "/knowledge-points.json",
            "/tuner.js",
            "/score.js",
            "/score-capture-core.js",
            "/score-capture.js",
            "/score-book.js",
            "/score-editor.js",
            "/score-playback.js",
            "/score-practice.js",
            "/score.css",
            "/universe.js",
            "/reading.js",
            "/universe.css",
            "/style.css",
            "/lucide.js",
            "/cover.jpg",
            "/logo.svg",
        ]:
            p = Path("static") / ("index.html" if path == "/" else path[1:])
        else:
            return self.send_error(404)
        if not p.is_file():
            return self.send_error(404)
        size = p.stat().st_size
        start, end = 0, size - 1
        r = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
        if r:
            start = int(r[1])
            if r[2]:
                end = min(end, int(r[2]))
            if start > end:
                return self.send_error(416)
        self.send_response(206 if r else 200)
        if r:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header(
            "Content-Type",
            "text/javascript; charset=utf-8" if path in SCORE_V3_STATIC and p.suffix == ".js"
            else mimetypes.guess_type(p.name)[0] or "application/octet-stream",
        )
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header(
            "Cache-Control",
            "no-store" if path in SCORE_V3_STATIC
            else "max-age=86400" if p.suffix in [".jpg", ".mp4"] else "no-cache",
        )
        if path in SCORE_V3_STATIC:
            connect = "'self'" if path in ["/score-v3/storage-test", "/score-v3/render-test", "/score-v3/layout-test", "/score-v3/validation-test", "/score-v3/proof-test"] else "'none'"
            images = " img-src 'self' data: blob:;" if path in ["/score-v3/layout-test", "/score-v3/validation-test", "/score-v3/proof-test"] else ""
            media = " media-src 'self';" if path == "/score-v3/proof-test" else ""
            self.send_header("Content-Security-Policy", f"default-src 'none'; script-src 'self'; style-src 'self'; connect-src {connect};{images}{media} base-uri 'none'; form-action 'none'")
            self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        try:
            with p.open("rb") as f:
                f.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = f.read(min(262144, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (ConnectionError, BrokenPipeError):
            pass


if __name__ == "__main__":
    migrate_note_ids()
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
