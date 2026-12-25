"""Regression checks for the generated snapshot and its player projection."""

import json
import sqlite3
import unittest
from pathlib import Path

import universe
from course_brain import DATABASE


class BrainTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = sqlite3.connect(DATABASE.resolve().as_uri() + "?mode=ro", uri=True)
        cls.addClassCleanup(cls.db.close)
        cls.graph = universe.read(universe.BASE)

    def test_sources(self):
        self.assertFalse(self.db.execute("pragma foreign_key_check").fetchall())
        self.assertEqual(
            self.db.execute("select count(*) from cue").fetchone()[0], 40828
        )
        for i in range(1, 311):
            original = json.loads(
                Path(f"data/bailian/qwen3-asr-flash-filetrans/{i}.json").read_text()
            )["cues"]
            saved = self.db.execute(
                "select start,end,original from cue where lesson=? order by ordinal",
                (i,),
            )
            self.assertEqual(original, list(map(list, saved)))

    def test_timeline(self):
        for i, duration in enumerate(universe.DURATION, 1):
            last = 0
            for x, y in self.db.execute(
                "select start,end from segment where lesson=? order by start", (i,)
            ):
                self.assertEqual(last, x, i)
                self.assertLess(x, y)
                last = y
            self.assertEqual(last, duration, i)
        for table in ["correction", "observation", "relation", "card"]:
            self.assertFalse(
                self.db.execute(
                    f"SELECT * from {table} t join lesson l on l.id=t.lesson where t.start<0 or t.end>l.duration or t.end<=t.start"
                ).fetchall()
            )
        self.assertFalse(
            self.db.execute(
                "select * from observation where frame not between start and end"
            ).fetchall()
        )

    def test_lesson_cards(self):
        universe.validate(self.graph)
        lessons = self.db.execute(
            "select id,goal,task,question,answer,start,end from lesson"
        ).fetchall()
        self.assertEqual(len(lessons), 310)
        for i, goal, task, q, a, x, y in lessons:
            n = self.graph["l" + str(i)]
            self.assertIn(goal, n["about"])
            self.assertTrue(
                any(
                    c["k"] == "自测"
                    and c["q"] == q
                    and a in c["t"]
                    and c["a"] == x
                    and c["b"] == y
                    for c in n["cards"]
                ),
                i,
            )
            self.assertTrue(
                any(c["k"] == "任务" and c["t"] == task for c in n["cards"]), i
            )
            if n["group"] != "演奏示范":
                self.assertTrue(
                    self.db.execute(
                        "select 1 from cue where lesson=? and start<? and end>?",
                        (i, y, x),
                    ).fetchone(),
                    i,
                )

    def test_repertoire(self):
        self.assertEqual(
            self.db.execute(
                "select count(distinct node) from relation where type='曲目技术'"
            ).fetchone()[0],
            43,
        )
        self.assertIn("s23", self.graph["s37"]["needs"])
        self.assertIn("s37", self.graph["p258"]["needs"])
        self.assertTrue(
            any(
                c["k"] == "错误演示" and c["a"] <= 270 < c["b"]
                for c in self.graph["l19"]["cards"]
            )
        )
        self.assertEqual(
            len(self.db.execute("select * from correction").fetchall()), 14
        )
