"""Compare the local OMR candidate against the independent Mutopia LilyPond source.

A deliberately narrow parser for this exact score, not a general LilyPond reader:
relative diatonic octave rules, Dutch accidentals, inherited durations, rests/spacers,
one appoggiatura, one chord, volta repeats written once. Assert every voice has
34 bars and every bar totals three quarter-note beats.
"""
from collections import Counter
from fractions import Fraction as F
from pathlib import Path
import json
import re

ROOT = Path(__file__).parent
BASE = "bach-bwv1006-menuet1"
LETTERS = "cdefgab"
NATURAL = [0, 2, 4, 5, 7, 9, 11]
PITCH = re.compile(r"([a-g])((?:is|es)*)([',]*)")
NOTE = re.compile(r"(?P<pitch>[a-grs](?:is|es)*[',]*)(?P<dur>\d+)?(?P<dots>\.*)(?:\*(?P<mult>\d+))?")
CHORD = re.compile(r"<(?P<notes>[^>]+)>\s*(?P<dur>\d+)?(?P<dots>\.*)")
TOKEN = re.compile(r"\\appoggiatura|<[^>]+>\s*\d*\.*|[a-grs](?:is|es)*[',]*\d*\.*(?:\*\d+)?")


def pitch(token, prev):
    letter, alt, octaves = PITCH.fullmatch(token).groups()
    index = LETTERS.index(letter)
    # Relative octave defined by nearest diatonic step (distance <= a fourth).
    target = prev + (index - prev % 7 + 3) % 7 - 3
    target += 7 * (octaves.count("'") - octaves.count(","))
    midi = 12 * (target // 7 + 1) + NATURAL[index] + alt.count("is") - alt.count("es")
    return target, midi


def duration(number, dots, previous):
    if number is None:
        assert not dots
        return previous
    base = F(4, int(number))
    return sum((base / 2**i for i in range(len(dots)+1)), F(0))


def ground_truth(source):
    events = []
    for voice in ("One", "Two", "Three"):
        m = re.search(r"melody" + voice + r"\s*=\s*\\relative\s+([a-g][',]*)\s*\{(.*?)\n\}", source, re.S)
        start, body = m.groups()
        p = PITCH.fullmatch(start)
        prev = 7 * (3 + p[3].count("'") - p[3].count(",")) + LETTERS.index(p[1])
        dur = F(1)
        bar = 1
        for line in body.splitlines():
            # Only literal bar lines, and use source comment as an independent bar number check.
            line_match = re.search(r"(.*?)\|\s*%\s*(\d+)\s*$", line)
            if not line_match:
                continue
            text, last_bar = line_match.groups()
            grace = False
            onset = F(0)
            # Check every token was understood; ignore LilyPond slur/beam markings only.
            leftovers = TOKEN.sub("", text)
            assert not re.sub(r"[\s\[\]()]", "", leftovers), (voice, bar, leftovers)
            for token in TOKEN.findall(text):
                if token == r"\appoggiatura":
                    grace = True
                    continue
                chord = CHORD.fullmatch(token)
                if chord:
                    dur = duration(chord["dur"], chord["dots"], dur)
                    notes = chord["notes"].split()
                    first, midi = pitch(notes[0], prev)
                    mids = [midi]
                    inner = first
                    for n in notes[1:]:
                        inner, midi = pitch(n, inner)
                        mids.append(midi)
                    prev = first
                    for midi in mids:
                        events.append((bar, onset, midi, dur, False))
                    onset += dur
                    continue
                note = NOTE.fullmatch(token)
                assert note, token
                dur = duration(note["dur"], note["dots"], dur)
                n = note["pitch"]
                mult = int(note["mult"] or "1")
                if n in ("r", "s"):
                    assert not grace
                    if mult > 1:
                        assert onset == 0 and dur == 3
                        bar += mult - 1
                    onset += dur
                    continue
                prev, midi = pitch(n, prev)
                assert mult == 1
                events.append((bar, onset, midi, F(0) if grace else dur, grace))
                if not grace:
                    onset += dur
                grace = False
            assert onset == 3, (voice,bar,onset)
            assert bar == int(last_bar), (voice,bar,last_bar)
            bar += 1
        assert bar == 35, (voice,bar)
    return events


def model_events(result):
    return [(e["measure"], F(e["onsetFraction"]), e["midi"], F(e["durationFraction"]), bool(e["grace"])) for e in result["events"]]


def metrics(ref, pred):
    # Multiset matching prevents duplicates from receiving extra credit;
    # do not force voice IDs to agree for simultaneous notes on the same staff.
    out = {}
    for name, project in [
        ("pitch_at_measure", lambda e: (e[0],e[2],e[4])),
        ("pitch_at_onset", lambda e: (e[0],e[1],e[2],e[4])),
        ("exact_pitch_onset_duration", lambda e: e),
    ]:
        a,b = Counter(map(project,ref)),Counter(map(project,pred))
        tp = sum((a & b).values())
        out[name] = dict(matched=tp, reference=len(ref), predicted=len(pred),
                         recall=tp/len(ref), precision=tp/len(pred), f1=2*tp/(len(ref)+len(pred)),
                         missed=len(ref)-tp, extra=len(pred)-tp)
    return out


def main():
    ref = ground_truth((ROOT/(BASE+".ly")).read_text())
    raw = json.loads((ROOT/(BASE+".result.json")).read_text())
    pred = model_events(raw)
    report = {"metrics":metrics(ref,pred),"inference_seconds":raw["seconds"],
              "truncated":raw["truncated"],"headers":raw["headers"],
              "per_measure":[]}
    for bar in range(1,35):
        a,b=[x for x in ref if x[0]==bar],[x for x in pred if x[0]==bar]
        m=metrics(a,b)
        if m["exact_pitch_onset_duration"]["missed"] or m["exact_pitch_onset_duration"]["extra"]:
            ar, br=Counter(a),Counter(b)
            report["per_measure"].append({"measure":bar,"metrics":m,
                "unmatched_reference":[[str(v) for v in e] for e in (ar-br).elements()],
                "unmatched_prediction":[[str(v) for v in e] for e in (br-ar).elements()]})
    (ROOT/(BASE+".evaluation.json")).write_text(json.dumps(report,indent=2,ensure_ascii=False))
    print(json.dumps(report,indent=2,ensure_ascii=False))

if __name__ == "__main__":
    main()
