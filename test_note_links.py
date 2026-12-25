import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import qa
import server


class NoteLinksTests(unittest.TestCase):
    def test_migration_is_durable_and_idempotent(self):
        state = {"rows": {"223": {"notes": [{"text": "原文"}, {"id": "existing"}]}}}
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "study.json"
            with patch.object(server, "state", state), patch.object(server, "save", target):
                server.migrate_note_ids()
                saved = target.read_bytes()
                with patch.object(server, "state", json.loads(saved)):
                    server.migrate_note_ids()
                self.assertEqual(saved, target.read_bytes())
                notes = json.loads(saved)["rows"]["223"]["notes"]
                self.assertTrue(notes[0]["id"])
                self.assertEqual(notes[1]["id"], "existing")

    def test_model_can_only_cite_supplied_cues(self):
        cues = [(1, 3, "其他内容"), (101, 104, "拇指参与揉弦")]
        for number in (2, 1):
            content = json.dumps({"skills": [{"id": "s23", "reason": "拇指参与揉弦", "cues": [number]}]})
            response = io.BytesIO(json.dumps({"choices": [{"message": {"content": content}}]}).encode())
            with patch.object(qa, "urlopen", return_value=response):
                if number == 1:
                    with self.assertRaises(ValueError):
                        qa.note_skills("拇指僵", 102, cues, {"s23": "揉弦"}, "test")
                else:
                    evidence = qa.note_skills("拇指僵", 102, cues, {"s23": "揉弦"}, "test")["evidence"]
                    self.assertEqual(evidence["s23"]["cues"], [
                        {"num": 2, "start": 101, "end": 104, "text": "拇指参与揉弦"}])

    def test_context_only_adds_one_implicit_skill(self):
        skills = {"s23": "揉弦", "s5": "持琴与放松", "s13": "左手手型"}
        links = [{"id": key, "reason": name, "cues": [1]} for key, name in skills.items()]
        content = json.dumps({"skills": links})
        response = io.BytesIO(json.dumps({"choices": [{"message": {"content": content}}]}).encode())
        with patch.object(qa, "urlopen", return_value=response):
            result = qa.note_skills("二指一动拇指就僵", 890, [(885, 890, "二指揉的时候")], skills, "test")
        self.assertEqual(result["skills"], {"s23": "揉弦"})

    def test_override_wins_over_both_model_and_text(self):
        note = {"text": "揉弦", "a": 890, "aiSkills": {"s23": "揉弦"},
                "skillOverrides": {"s23": {"include": False}}}
        state = {"rows": {"223": {"notes": [note]}}}
        result = qa.evidence("揉弦", 223, "lesson", True, state)
        self.assertFalse(any(x["kind"] == "我的笔记" for x in result))
        note.update(text="拇指僵", aiSkills={}, skillOverrides={"s23": {"include": True}})
        self.assertEqual(qa.evidence("揉弦", 223, "lesson", True, state)[0]["kind"], "我的笔记")
