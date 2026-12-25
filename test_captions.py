import unittest
from captions import segment


def passage(text, starts):
    return {
        "transcripts": [
            {
                "sentences": [
                    {
                        "text": text,
                        "words": [
                            {"text": char, "begin_time": t, "end_time": t + 100}
                            for char, t in zip(text, starts)
                        ],
                    }
                ]
            }
        ]
    }


class SubtitleTests(unittest.TestCase):
    def test_demonstration_gap(self):
        raw = passage(
            "听我示范换弦练习", [300, 450, 600, 750, 20000, 20200, 20400, 20600]
        )
        a, b = segment(raw, 21)["cues"]
        self.assertLess(a[1], 1.6)
        self.assertGreater(b[0], 19.9)
        self.assertLessEqual(b[1], 21)
        self.assertEqual(a[2] + b[2], "听我示范换弦练习")

    def test_long_sentence(self):
        text = "我们需要注意换弦的动作，然后再观察右手运弓的方式。" * 8
        c = segment(passage(text, [i * 120 for i in range(len(text))]), 30)["cues"]
        self.assertEqual("".join(x[2] for x in c), text)
        self.assertTrue(all(0 <= a < b <= 30 and len(t) <= 25 for a, b, t in c))
        self.assertTrue(all(x[1] <= y[0] for x, y in zip(c, c[1:])))
        self.assertFalse(any(x[2].endswith("换") for x in c))

    def test_music_only(self):
        self.assertEqual(segment({"transcripts": []}, 45)["cues"], [])

    def test_no_estimated_timing_across_music(self):
        with self.assertRaises(ValueError):
            segment(
                {
                    "transcripts": [
                        {
                            "sentences": [
                                {"text": "弹奏", "begin_time": 0, "end_time": 60000}
                            ]
                        }
                    ]
                },
                64,
            )
