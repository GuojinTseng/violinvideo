import io
import json
import unittest
from unittest.mock import patch

import qa


class QuestionAnswerTests(unittest.TestCase):
    def test_current_lesson_and_note_opt_in(self):
        state = {"rows": {"223": {"notes": [{"a": 20, "text": "二指揉弦时先放松拇指"}]}}}
        without = qa.evidence("二指揉弦拇指", 223, "lesson", False, state)
        with_notes = qa.evidence("二指揉弦拇指", 223, "lesson", True, state)
        self.assertTrue(without)
        self.assertTrue(all(x["lesson"] == 223 for x in without))
        self.assertFalse(any(x["kind"] == "我的笔记" for x in without))
        self.assertTrue(any(x["kind"] == "我的笔记" for x in with_notes))

    def test_model_answer_keeps_local_sources(self):
        decisions = [{"action":"search", "source":"graph", "query":"揉弦"}, {"action":"search", "source":"subtitles", "query":"二指"},
                     {"action":"answer", "answer":"先放松手部。[1]"}]
        requests = []
        def reply(request, timeout):
            requests.append(json.loads(request.data))
            message = {"content": json.dumps(decisions.pop(0))}
            return io.BytesIO(json.dumps({"choices":[{"message":message}]}).encode())
        with patch.object(qa, "credential", return_value="test-token"), patch.object(qa, "urlopen", side_effect=reply) as call:
            result = qa.ask("二指揉弦受阻怎么办", 223, "lesson", False, {})
        self.assertEqual([t["tool"] for t in result["trace"]], ["search", "search"])
        self.assertIn("[1]", result["answer"])
        self.assertEqual(result["sources"][0]["lesson"], 223)
        self.assertEqual(call.call_args.args[0].full_url, qa.ENDPOINT)

    def test_skill_edge_finds_note_without_skill_word_and_quotes_its_time(self):
        note = {"a": 890, "text": "二指一动拇指就僵", "aiSkills": {"s23": "揉弦"}}
        state = {"rows": {"223": {"notes": [note]}}}
        question = "练揉弦时遇到过什么问题"
        with patch.object(qa, "credential", return_value=""):
            result = qa.ask(question, 1, "all", True, state)
        source = result["sources"][0]
        self.assertEqual((source["kind"], source["lesson"], source["start"]), ("我的笔记", 223, 890))
        self.assertIn(note["text"], source["text"])
        self.assertIn("从这个指尖往后滚", source["text"])
        for scope, opt_in in [("lesson", True), ("all", False)]:
            sources = qa.evidence(question, 1, scope, opt_in, state)
            self.assertFalse(any(s["kind"] == "我的笔记" for s in sources))

    def test_explicit_chapter_and_timestamp_use_actual_lesson(self):
        with patch.object(qa, "credential", return_value=""):
            result = qa.ask("第238章 14:50 讲了什么", 1, "lesson", False, {})
        self.assertTrue(result["sources"])
        self.assertEqual({(s["lesson"], s["chapter"]) for s in result["sources"]}, {(223, "第238章")})
        self.assertTrue(any(s["start"] <= 890 <= s["end"] for s in result["sources"]))
        self.assertEqual(qa.locate_question("第2章", qa.lesson_catalog())[0], [1])

    def test_title_range_and_chapter_follow_up(self):
        catalog = qa.lesson_catalog()
        question = "《揉弦常见错误及详细拆解》14分30秒到15分20秒讲什么"
        self.assertEqual(qa.locate_question(question, catalog), ([223], 870))
        self.assertEqual(qa.question_times(question), [870, 920])
        self.assertEqual(qa.locate_question("对比第237章和第238章", catalog)[0], [222, 223])
        self.assertEqual(qa.referenced_lessons("这章后面呢", [{"question": question}], catalog), [223])
        self.assertTrue(all(clip["start"] <= 920 and clip["end"] >= 870
                            for clip in qa.subtitles_near(223, 870, {}, 920)))

    def test_read_uses_note_id_and_respects_current_permissions(self):
        catalog = qa.lesson_catalog()
        state = {"rows": {"223": {"notes": [{"id": "kept", "a": 890, "text": "另一条笔记"},
                                            {"id": "active", "a": 890, "text": "修改后的原文"}]}}}
        call = {"action": "read", "lesson": 223, "noteId": "active"}
        self.assertEqual(qa.run_tool(call, catalog, [223], state, True)[1][0]["text"], "修改后的原文")
        self.assertEqual(qa.run_tool(call, catalog, [223], state, False)[1], [])
        self.assertEqual(qa.run_tool(call, catalog, [222], state, True)[1], [])
        state["rows"]["223"]["notes"].pop()
        self.assertEqual(qa.run_tool(call, catalog, [223], state, True)[1], [])

    def test_current_note_recheck_uses_same_id_after_edit_or_delete(self):
        history = [{"question": "揉弦问题", "answer": "原回答[1]", "citations": [
            {"noteId": "one", "kind": "我的笔记", "lesson": 223, "start": 890}]}]
        state = {"rows": {"223": {"notes": [{"id": "one", "a": 890, "text": "已修改"},
                                            {"id": "two", "a": 890, "text": "另一条"}]}}}
        result = qa.ask("我这条笔记现在写的是什么", 223, "lesson", True, state, history=history)
        self.assertEqual(result["sources"][0]["text"], "已修改")
        state["rows"]["223"]["notes"].pop(0)
        result = qa.ask("我这条笔记现在写的是什么", 223, "lesson", True, state, history=history)
        self.assertEqual(result["sources"], [])
        self.assertIn("查不到原文", result["answer"])

    def test_subtitles_retrieve_explanation_spanning_cues(self):
        rows = qa.agent_search("subtitles", "手指往后滚 弹回来", 1, "all", {}, None)
        hit = rows[0]
        self.assertEqual(hit["lesson"], 223)
        self.assertIn("往后滚", hit["text"])
        self.assertIn("弹回来", hit["text"])

    def test_invalid_question_rejected(self):
        with self.assertRaises(ValueError):
            qa.ask("", 223, "lesson", False, {})


if __name__ == "__main__":
    unittest.main()
