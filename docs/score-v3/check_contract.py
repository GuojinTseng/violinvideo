"""Design checks only. Run with Python 3 and jsonschema 4.x."""
from fractions import Fraction
from pathlib import Path
import json
import unittest
from jsonschema import Draft202012Validator

schema = json.loads(Path(__file__).with_name("document.schema.json").read_text())
validator = Draft202012Validator(schema)


def fraction(n, d=1):
    f = Fraction(n, d)
    return {"num": str(f.numerator), "den": str(f.denominator)}


def draft():
    score = dict(parts={"p": {"name": "Violin"}},
                 staves={"s": dict(part="p", order=1)},
                 voices={"v": dict(part="p", label="1")},
                 measures={"m": dict(label="1", mode="pickup", length=fraction(1))},
                 measureOrder=["m"], heads={}, events={}, marks={}, relations={})
    return dict(schemaVersion=3, id="document", revision=0, score=score,
                identity=dict(nextId=1, retiredIds=[]), assets={}, extensions={},
                evidence=dict(pages={}, runs={}, regions={}, links=[]),
                provenance={}, pending={}, review=dict(issues={}, confirmations=[]),
                practice=dict(annotations={}, sessions=[]))


def rest():
    return dict(kind="rest", staff="s", voice="v",
                position=dict(kind="time", measure="m", offset=fraction(0), side="after"),
                duration=dict(kind="exact", value=fraction(1)))


def structural_errors(doc):
    """Representative cross-object rules beyond JSON Schema, not a production validator."""
    score = doc["score"]
    if set(score["measureOrder"]) != set(score["measures"]):
        yield "measure-order"
    seen = set()
    for category in ("measures", "parts", "voices", "staves", "events", "heads", "marks", "relations"):
        for key in score[category]:
            if key in seen:
                yield "duplicate-id"
            seen.add(key)
    for head in score["heads"].values():
        if head["event"] not in score["events"]:
            yield "missing-event"
    for key, event in score["events"].items():
        has_heads = any(h["event"] == key for h in score["heads"].values())
        if has_heads != (event["kind"] == "noteGroup"):
            yield "head-count"
        pos = event["position"]
        if pos["kind"] == "time" and pos["measure"] not in score["measures"]:
            yield "missing-measure"
        voice = score["voices"].get(event["voice"])
        staff = score["staves"].get(event["staff"])
        if not voice or not staff or voice["part"] != staff["part"]:
            yield "part"
    for rel in score["relations"].values():
        if rel["kind"] == "tie" and any(rel[k]["id"] not in score["heads"] for k in ("start", "end")):
            yield "tie-endpoint"
        if rel["kind"] == "beam":
            if len(rel["levels"]) != len(rel["members"]) - 1:
                yield "beam-edges"
            if not set(rel["members"]) <= score["events"].keys():
                yield "beam-member"


class DesignChecks(unittest.TestCase):
    def setUp(self):
        self.doc = draft()
        self.score = self.doc["score"]

    def valid(self):
        validator.validate(self.doc)
        self.assertEqual(list(structural_errors(self.doc)), [])
        self.assertEqual(json.loads(json.dumps(self.doc)), self.doc)

    def test_schema(self):
        Draft202012Validator.check_schema(schema)

    def test_empty_and_rest(self):
        self.valid()
        self.score["events"]["e"] = rest()
        self.valid()
        self.assertFalse(self.score["heads"])

    def test_rest_cannot_own_head(self):
        self.score["events"]["e"] = rest()
        self.score["heads"]["h"] = {"event": "e"}
        self.assertIn("head-count", structural_errors(self.doc))

    def test_exact_fraction(self):
        self.score["events"]["e"] = rest()
        self.score["events"]["e"]["duration"]["value"] = fraction(1, 3)
        self.valid()
        self.score["events"]["e"]["duration"]["value"]["den"] = "0"
        self.assertFalse(validator.is_valid(self.doc))

    def test_missing_endpoint(self):
        rel = dict(kind="tie", start=dict(kind="head", id="h1"), end=dict(kind="head", id="h2"))
        self.score["relations"]["r"] = rel
        self.assertIn("tie-endpoint", structural_errors(self.doc))
        rel["start"]["kind"] = "event"
        self.assertFalse(validator.is_valid(self.doc))
        self.doc["pending"]["r"] = dict(reason="缺少端点", formerTargets=["h1","h2"],
                                         raw=self.score["relations"].pop("r"))
        self.valid()

    def test_invalid_beam(self):
        self.score["relations"]["r"] = dict(kind="beam", members=["e1","e2","e3"],
                                              levels=[1], hooks=[], fan="none", mixed=False)
        self.assertCountEqual(structural_errors(self.doc), ["beam-edges", "beam-member"])

    def test_unknown_location_and_confidence(self):
        evidence = self.doc["evidence"]
        self.doc["assets"]["scan"] = dict(kind="original", mediaType="image/png", bytes=None, sha256=None, availability="unknown")
        evidence["pages"]["page"] = dict(asset="scan", number=1)
        evidence["regions"]["region"] = dict(page="page", box=None, token=None, confidence=None)
        self.valid()
        evidence["regions"]["region"]["confidence"] = 1.1
        self.assertFalse(validator.is_valid(self.doc))

    def test_measure_identity(self):
        self.score["measures"]["m2"] = dict(label="1", mode="unknown", length=None)
        self.assertIn("measure-order", structural_errors(self.doc))
        self.score["measureOrder"].insert(0,"m2")
        self.valid()
        self.score["measureOrder"].append("m2")
        self.assertFalse(validator.is_valid(self.doc))


if __name__ == "__main__":
    unittest.main()
