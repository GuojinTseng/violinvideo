import json
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import score_api


class ScoreAPITest(unittest.TestCase):
    def test_bad_input_does_not_spawn(self):
        with patch.object(score_api.subprocess, "run") as launch:
            self.assertIn("error", score_api.recognize(b"", 1))
            self.assertIn("error", score_api.recognize(b"file", 0))
            launch.assert_not_called()

    def test_busy_request(self):
        with patch.object(Path, "is_file", return_value=True):
            score_api._busy.acquire()
            try:
                self.assertIn("另一页", score_api.recognize(b"file", 1)["error"])
            finally:
                score_api._busy.release()

    def test_worker_passes_page_and_uses_temp_input(self):
        def run(args, **kwargs):
            self.assertEqual(Path(args[2]).read_bytes(), b"image")
            self.assertEqual(args[3:], ["--page", "2"])
            self.assertEqual(kwargs["env"]["HF_HUB_OFFLINE"], "1")
            self.assertEqual(kwargs["timeout"], 900)
            return SimpleNamespace(returncode=0, stdout=json.dumps({"events": [1]}))
        with patch.object(Path, "is_file", return_value=True), patch.object(score_api.subprocess, "run", side_effect=run):
            self.assertEqual(score_api.recognize(b"image", 2), {"events": [1]})

    def test_bad_worker_output_releases_lock(self):
        with patch.object(Path, "is_file", return_value=True), patch.object(
            score_api.subprocess, "run", return_value=SimpleNamespace(returncode=1, stdout="bad"),
        ):
            self.assertIn("error", score_api.recognize(b"file", 1))
            self.assertFalse(score_api._busy.locked())


if __name__ == "__main__":
    unittest.main()
