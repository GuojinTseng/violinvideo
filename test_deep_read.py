import sqlite3
import unittest

from deep_read import TARGET, digest, source
from reading_api import reading


class ReadingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = sqlite3.connect(TARGET.resolve().as_uri() + "?mode=ro", uri=True)
        cls.addClassCleanup(cls.db.close)

    def test_coverage(self):
        n, total, lessons, silent = self.db.execute("select * from progress").fetchone()
        self.assertEqual((total, silent), (40828, 11))
        self.assertEqual(n, self.db.execute("select count(*) from cue").fetchone()[0])
        self.assertEqual((n, lessons), (40828, 299))
        self.assertEqual([], self.db.execute("pragma foreign_key_check").fetchall())
        for i, m, k, h in self.db.execute(
            "select lesson,total,reviewed,sha256 from course"
        ):
            cues = source(i)
            self.assertEqual((len(cues), digest(cues)), (m, h))
            saved = self.db.execute(
                "select num,start,end,original from cue where lesson=? order by num",
                (i,),
            ).fetchall()
            self.assertEqual(saved, [(j, *row) for j, row in enumerate(cues[:k], 1)])
            expect = 1
            for a, b, x, y, ref in self.db.execute(
                "select first_cue,last_cue,start,end,id from passage where lesson=? order by first_cue",
                (i,),
            ):
                self.assertEqual(a, expect)
                self.assertEqual((x, y), (cues[a - 1][0], cues[b - 1][1]))
                self.assertEqual(ref, f"{i:03}.{a}-{b}")
                expect = b + 1
            self.assertEqual(expect, k + 1)

    def test_links(self):
        summary = reading("index", "")
        for num, title, _ in summary["topics"]:
            rows = reading("topic", str(num))
            self.assertGreaterEqual(len({x["i"] for x in rows}), 2, title)
            self.assertTrue(all(c["cues"] for c in rows))
        self.assertEqual([], reading("entity", "不存在的实体"))
        self.assertEqual([], reading("lesson", "126"))
        self.assertTrue(
            {13, 19} <= {c["i"] for c in reading("entity", "法弓尾延长线对照")}
        )

    def test_context(self):
        self.assertTrue(
            any(
                s == "技高把位揉弦" and o == "技换把" and context
                for c in reading("lesson", "1")
                for s, _, o, context in c["edges"]
            )
        )
        self.assertTrue(
            any(
                s == "记Son Filé" and "11:37" in scope
                for c in reading("lesson", "69")
                for s, _, _, scope in c["edges"]
            )
        )
        self.assertFalse(
            any(
                s == "记Sforzando"
                for c in reading("lesson", "69")
                for s, _, _, scope in c["edges"]
            )
        )
        self.assertTrue(
            any(
                "不揉弦" in scope
                for c in reading("lesson", "42")
                for s, _, o, scope in c["edges"]
                if s == "部左食指根" and o == "器琴颈"
            )
        )
