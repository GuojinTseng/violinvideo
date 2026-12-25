"""Unit tests for score_book_api and server.py /score-book endpoints."""
from io import BytesIO
import json
import os
import tempfile
import unittest
from unittest.mock import patch

import course_score_api
import score_book_api
import server

SCORE = {
    "format": "xianjian-score-v2",
    "source": "bach-menuet.pdf",
    "measures": 2,
    "headers": [],
    "events": [
        {"measure": 1, "staff": 1, "voice": "1", "midi": 69, "onset": 0, "duration": 1},
        {"measure": 2, "staff": 1, "voice": "1", "midi": 71, "onset": 0, "duration": 1},
    ],
    "reviewedMeasures": [1],
}


class MemorySocket:
    def __init__(self, raw):
        self.input = BytesIO(raw)
        self.output = BytesIO()

    def makefile(self, mode, *args):
        return self.input if "r" in mode else self.output

    def sendall(self, raw):
        self.output.write(raw)


class ScoreBookAPITest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.book = tempfile.TemporaryDirectory()
        self.env = patch.dict(
            os.environ,
            {"VIOLIN_SCORE_DIR": self.tmp.name, "VIOLIN_BOOK_DIR": self.book.name},
        )
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()
        self.book.cleanup()

    def request(self, method, path, body=b"", content_type="application/json"):
        headers = [f"{method} {path} HTTP/1.1", f"Host: {server.host}", "Connection: close"]
        if method == "POST":
            headers.append(f"Origin: http://{server.host}")
            headers.append(f"Content-Type: {content_type}")
            headers.append(f"Content-Length: {len(body)}")
        raw = ("\r\n".join(headers) + "\r\n\r\n").encode("latin1") + body
        sock = MemorySocket(raw)
        server.Handler(sock, ("127.0.0.1", 1234), None)
        head, resp_body = sock.output.getvalue().split(b"\r\n\r\n", 1)
        status, *lines = head.decode("latin1").split("\r\n")
        resp_headers = dict(line.split(": ", 1) for line in lines)
        return int(status.split()[1]), resp_headers, resp_body

    def test_empty_catalog_and_static_module(self):
        status, _, body = self.request("GET", "/score-book")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["items"], [])
        status, _, body = self.request("GET", "/score-book.js")
        self.assertEqual(status, 200)
        self.assertIn(b"listScoreBook", body)

    def test_imported_roundtrip_conflict_and_delete(self):
        status, _, body = self.request(
            "POST",
            "/score-book/imported",
            json.dumps({"score": SCORE, "measure": 2}).encode(),
        )
        self.assertEqual(status, 200)
        created = json.loads(body)
        self.assertTrue(created["ok"])
        score_id = created["id"]
        self.assertEqual(created["title"], "bach-menuet")

        status, _, body = self.request("GET", f"/score-book/imported/{score_id}")
        loaded = json.loads(body)
        self.assertEqual(loaded["score"]["measures"], 2)
        self.assertEqual(loaded["measure"], 2)

        status, _, body = self.request("GET", "/score-book")
        items = json.loads(body)["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["kind"], "imported")
        self.assertEqual(items[0]["measures"], 2)
        self.assertEqual(items[0]["reviewed"], 1)

        payload = {"revision": 1, "score": {**SCORE, "reviewedMeasures": [1, 2]}, "measure": 1}
        status, _, body = self.request(
            "POST", f"/score-book/imported/{score_id}", json.dumps(payload).encode()
        )
        saved = json.loads(body)
        self.assertEqual(saved["revision"], 2)

        status, _, body = self.request(
            "POST", f"/score-book/imported/{score_id}", json.dumps(payload).encode()
        )
        conflict = json.loads(body)
        self.assertTrue(conflict.get("conflict"))
        self.assertEqual(conflict["revision"], 2)

        status, _, body = self.request("POST", f"/score-book/imported/{score_id}/delete", b"{}")
        self.assertTrue(json.loads(body)["ok"])
        status, _, _ = self.request("GET", f"/score-book/imported/{score_id}")
        self.assertEqual(status, 404)

    def test_catalog_includes_course_scores(self):
        course_score_api.save_lesson(
            3,
            {
                "revision": 0,
                "captures": [{"id": "c1", "status": "merged"}],
                "mergedScore": {"measures": 4, "events": [], "headers": []},
                "editedScore": None,
            },
        )
        items = score_book_api.list_catalog(server.library)["items"]
        course = [item for item in items if item["kind"] == "course"]
        self.assertEqual(len(course), 1)
        self.assertEqual(course[0]["lessonId"], 3)
        self.assertEqual(course[0]["measures"], 4)
        self.assertTrue(course[0]["ready"])
        self.assertIn("基本功", course[0]["title"])

    def test_rejects_bad_imported_payload(self):
        status, _, body = self.request(
            "POST", "/score-book/imported", json.dumps({"score": {"events": "nope"}}).encode()
        )
        self.assertIn("error", json.loads(body))
        status, _, _ = self.request("GET", "/score-book/imported/" + ("a" * 32))
        self.assertEqual(status, 404)


if __name__ == "__main__":
    unittest.main()
