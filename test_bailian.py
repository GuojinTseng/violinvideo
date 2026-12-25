import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import bailian as b


class CloudTests(unittest.TestCase):
    def test_nine_tracks(self):
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(b, "ROOT", Path(folder)),
            patch.object(b, "extract"),
            patch.object(b, "upload", return_value="oss://example"),
            patch.object(b, "request") as req,
        ):
            for i in b.SAMPLES:
                for model in b.MODELS:
                    result = {
                        "transcription_url": "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/example"
                    }
                    output = {"task_status": "SUCCEEDED"}
                    if model.startswith("qwen"):
                        output["result"] = result
                    else:
                        output["results"] = [result]
                    req.side_effect = [
                        {"output": {"task_id": "example"}},
                        {"output": output},
                        {
                            "transcripts": [
                                {
                                    "sentences": [
                                        {
                                            "begin_time": 300,
                                            "end_time": 2100,
                                            "text": "運弓",
                                        }
                                    ]
                                }
                            ]
                        },
                    ]
                    b.job(i, model, "fake")
                    if model == b.QWEN:
                        self.assertTrue(
                            req.call_args_list[-3].kwargs["json"]["parameters"][
                                "enable_words"
                            ]
                        )
                        self.assertEqual(
                            b.read_cloud(i, model)["cues"], [[0.26, 2.34, "运弓"]]
                        )
                        previous = req.call_count
                        b.job(i, model, "fake")
                        self.assertEqual(req.call_count, previous)
                    else:
                        self.assertEqual(
                            b.read_cloud(i, model)["cues"], [[0.3, 2.1, "运弓"]]
                        )
                    payload = req.call_args_list[-3].kwargs["json"]
                    self.assertEqual(
                        "file_url" in payload["input"], model.startswith("qwen")
                    )
                    self.assertNotIn("headers", req.call_args.kwargs)
            self.assertEqual(len(list(Path(folder).glob("*/*.json"))), 12)
            with patch.object(b, "key", return_value="fake"):
                self.assertEqual(b.enqueue(), 0)
            self.assertNotIn("fake", json.dumps(b.report(1)))

    def test_no_speech(self):
        self.assertEqual(
            b.parse({"transcripts": [{"text": "", "sentences": []}]}, 100)["cues"], []
        )

    def test_credential_required(self):
        with patch.object(b, "key", return_value=""), patch.object(b, "request") as req:
            with self.assertRaises(b.CloudError):
                b.enqueue()
            req.assert_not_called()


class SilenceTests(unittest.TestCase):
    def test_cache_no_speech(self):
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(b, "ROOT", Path(folder)),
            patch.object(b, "extract"),
            patch.object(b, "upload", return_value="oss://example"),
            patch.object(b, "request") as req,
        ):
            req.side_effect = [
                {"output": {"task_id": "example"}},
                {
                    "output": {
                        "task_status": "FAILED",
                        "code": "SUCCESS_WITH_NO_VALID_FRAGMENT",
                    }
                },
            ]
            for _ in range(2):
                b.job(126, b.QWEN, "fake")
            self.assertEqual(req.call_count, 2)
            self.assertTrue(b.read_cloud(126, b.QWEN)["noSpeech"])
