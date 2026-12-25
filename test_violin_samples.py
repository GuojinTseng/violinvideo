import base64
import unittest
from violin_samples import BANK, violin_samples


class ViolinSampleTests(unittest.TestCase):
    @unittest.skipUnless(BANK.exists(), "macOS sample bank not installed")
    def test_local_violin_loops(self):
        result = violin_samples()
        self.assertEqual(result["source"], "macOS GM Violin")
        for midi in (55, 62, 69, 76):
            region = next(r for r in result["regions"] if r["low"] <= midi <= r["high"])
            frames = len(base64.b64decode(region["pcm"])) // (region["bits"] // 8)
            self.assertLessEqual(region["loopStart"] + region["loopLength"], frames)
            self.assertAlmostEqual(region["loopHz"] * region["loopLength"] / region["sampleRate"],
                                   round(region["loopHz"] * region["loopLength"] / region["sampleRate"]))
