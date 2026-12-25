"""Unit tests for course_score_api and server.py /course-score/* endpoints."""
from io import BytesIO
import json
import os
import tempfile
import unittest
from unittest.mock import patch

import course_score_api
import server

PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


class MemorySocket:
    def __init__(self, raw):
        self.input = BytesIO(raw)
        self.output = BytesIO()

    def makefile(self, mode, *args):
        return self.input if "r" in mode else self.output

    def sendall(self, raw):
        self.output.write(raw)


class CourseScoreAPITest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = patch.dict(os.environ, {"VIOLIN_SCORE_DIR": self.tmp.name})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()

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

    def test_empty_lesson_and_image_dedup(self):
        status, _, body = self.request("GET", "/course-score/1")
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertEqual(data["lesson"], 1)
        self.assertEqual(data["captures"], [])

        s1, _, b1 = self.request("POST", "/course-score/1/image", PNG_BYTES, "image/png")
        s2, _, b2 = self.request("POST", "/course-score/1/image", PNG_BYTES, "image/png")
        self.assertEqual(s1, 200)
        self.assertEqual(s2, 200)
        r1, r2 = json.loads(b1), json.loads(b2)
        self.assertEqual(r1["imageHash"], r2["imageHash"])

        si, hi, bi = self.request("GET", r1["imageUrl"])
        self.assertEqual(si, 200)
        self.assertEqual(hi["Content-Type"], "image/png")
        self.assertEqual(bi, PNG_BYTES)

    def test_rejects_bad_image_and_invalid_lesson(self):
        status, _, body = self.request("POST", "/course-score/1/image", b"not-an-image", "image/png")
        self.assertEqual(status, 200)
        self.assertIn("error", json.loads(body))

        status, _, _ = self.request("GET", "/course-score/99999")
        self.assertEqual(status, 404)

    def test_recognize_strips_preview_and_state_roundtrip(self):
        saved = course_score_api.save_image(2, PNG_BYTES)
        fake_omr = {
            "events": [{"measure": 1, "staff": 1, "voice": "1", "midi": 69, "onset": 0, "duration": 1}],
            "measures": 1,
            "staves": 1,
            "headers": [],
            "preview": "data:image/png;base64,AAAA",
            "kern": "**kern\n4c\n*-",
        }
        with patch.object(course_score_api.score_api, "recognize", return_value=fake_omr):
            status, _, body = self.request(
                "POST",
                "/course-score/2/recognize",
                json.dumps({"imageHash": saved["imageHash"]}).encode(),
            )
        self.assertEqual(status, 200)
        omr = json.loads(body)
        self.assertEqual(omr["measures"], 1)
        self.assertNotIn("preview", omr)
        self.assertNotIn("kern", omr)

        payload = {"revision": 0, "captures": [{"id": "c1", "videoTime": 84.5, "status": "merged"}], "mergedScore": {"measures": 1}}
        status, _, body = self.request("POST", "/course-score/2/state", json.dumps(payload).encode())
        self.assertEqual(status, 200)
        saved = json.loads(body)
        self.assertTrue(saved["ok"])
        self.assertEqual(saved["revision"], 1)

        status, _, body = self.request("POST", "/course-score/2/state", json.dumps(payload).encode())
        conflict = json.loads(body)
        self.assertTrue(conflict.get("conflict"))
        self.assertEqual(conflict["revision"], 1)

        status, _, body = self.request("GET", "/course-score/2")
        loaded = json.loads(body)
        self.assertEqual(loaded["captures"][0]["id"], "c1")
        self.assertEqual(loaded["mergedScore"]["measures"], 1)
        self.assertEqual(loaded["revision"], 1)

    def test_static_capture_modules_served(self):
        for path in ["/score-capture-core.js", "/score-capture.js"]:
            status, _, body = self.request("GET", path)
            self.assertEqual(status, 200)
            self.assertTrue(body)


if __name__ == "__main__":
    unittest.main()
