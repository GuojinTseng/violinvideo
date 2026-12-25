"""Run with python3 -m unittest test_studio using a temporary study file."""

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import URLError

URL = "http://127.0.0.1:18319"


class StudioTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.server = subprocess.Popen(
            [sys.executable, "server.py"],
            env=dict(
                os.environ, VIOLIN_STATE=tmp.name + "/state.json", VIOLIN_PORT="18319"
            ),
        )
        cls.addClassCleanup(cls.server.wait)
        cls.addClassCleanup(cls.server.terminate)
        for _ in range(50):
            try:
                with urlopen(URL + "/init") as r:
                    cls.data = json.load(r)
                return
            except URLError:
                time.sleep(0.1)
        raise TimeoutError("test server startup")

    def test_library_and_ranges(self):
        self.assertEqual(len(self.data["library"]), 310)
        for i, lesson in enumerate(self.data["library"], 1):
            self.assertEqual(i, lesson["id"])
            path = Path("videos") / lesson["name"]
            meta = json.loads(path.with_suffix(".manifest.json").read_text())
            self.assertEqual(path.stat().st_size, meta["merged_mp4"]["bytes"])
            req = Request(URL + f"/video/{i}", headers={"Range": "bytes=256-287"})
            with urlopen(req) as resp, path.open("rb") as video:
                video.seek(256)
                self.assertEqual(resp.status, 206)
                self.assertEqual(resp.read(), video.read(32))
            self.assertGreater(Path(f"data/thumbs/{i}.jpg").stat().st_size, 0)

    def test_out_of_order_save(self):
        for stamp in [2, 1]:
            body = dict(
                stamp=stamp,
                id=1,
                row=dict(pos=stamp, notes=[]),
                prefs={},
                day="2026-12-16",
                seconds=5,
            )
            with urlopen(
                Request(
                    URL + "/save", json.dumps(body).encode(), headers={"Origin": URL}
                )
            ) as r:
                self.assertTrue(json.load(r))
        with urlopen(URL + "/init") as r:
            state = json.load(r)["state"]
        self.assertEqual(state["rows"]["1"]["pos"], 2)
        self.assertEqual(state["days"]["2026-12-16"], 10)

    def test_captions(self):
        with urlopen(URL + "/sub/1") as r:
            sub = json.load(r)
        self.assertTrue(sub["done"])
        self.assertGreater(len(sub["cues"]), 10)
        for a, b, _ in sub["cues"]:
            self.assertLess(a, b)
            self.assertLessEqual(b, self.data["library"][0]["d"])
