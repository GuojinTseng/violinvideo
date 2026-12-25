"""Exercise real HTTP request parsing/routing with an in-memory socket.

The managed workspace disallows binding a new loopback TCP port; these tests
do not claim live browser or network acceptance.
"""
from io import BytesIO
import unittest
from unittest.mock import patch
import server


class MemorySocket:
    def __init__(self, raw):
        self.input = BytesIO(raw)
        self.output = BytesIO()

    def makefile(self, mode, *args):
        return self.input if "r" in mode else self.output

    def sendall(self, raw):
        self.output.write(raw)


class PreviewRoutes(unittest.TestCase):
    def request(self, path, enabled):
        raw = f"GET {path} HTTP/1.1\r\nHost: {server.host}\r\nConnection: close\r\n\r\n".encode()
        request = MemorySocket(raw)
        with patch.object(server, "SCORE_V3_PREVIEW", enabled):
            server.Handler(request, ("127.0.0.1", 1234), None)
        head, body = request.output.getvalue().split(b"\r\n\r\n", 1)
        status, *lines = head.decode("latin1").split("\r\n")
        headers = dict(line.split(": ", 1) for line in lines)
        return int(status.split()[1]), headers, body

    def test_default_off_old_entry_available(self):
        self.assertEqual(self.request("/", False)[0], 200)
        for path in server.SCORE_V3_STATIC:
            self.assertEqual(self.request(path, False)[0], 404)

    def test_enabled_explicit_list_and_cache(self):
        for path in server.SCORE_V3_STATIC:
            status, headers, body = self.request(path, True)
            self.assertEqual(status, 200)
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
            self.assertTrue(body)
            if path.endswith(".js"):
                self.assertTrue(headers["Content-Type"].startswith("text/javascript"))
        for path in ["/score-v3/../score.js", "/score-v3/missing.js", "/data/study.json", "/docs/score-v3/fixtures/old-v2.json"]:
            self.assertEqual(self.request(path, True)[0], 404)
        self.assertEqual(self.request("/", True)[0], 200)


if __name__ == "__main__":
    unittest.main()
