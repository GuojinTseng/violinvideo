import json
from difflib import SequenceMatcher
import sys
import subprocess
import tempfile
from pathlib import Path

sys.path.insert(0, "engine/deps")
from opencc import OpenCC

zh = OpenCC("t2s")
library = json.loads(Path("data/library.json").read_text())


def write(path, obj):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False))
    tmp.replace(path)


def read(i):
    path = Path(f"data/sub/{i}.json")
    return (
        json.loads(path.read_text())
        if path.exists()
        else dict(end=0, cues=[], done=False)
    )


def reduce_repetition(cues):
    # Whisper sometimes invents runs of almost identical speech over music.
    result = []
    for cue in cues:
        text = cue[2]
        if (
            len(text) >= 5
            and sum(
                SequenceMatcher(None, text, previous[2]).ratio() >= 0.79
                for previous in result[-10:]
                if 0 <= cue[0] - previous[0] <= 40
            )
            >= 3
        ):
            continue
        if (
            len(result) >= 2
            and result[-1][2] == result[-2][2] == text
            and cue[0] - result[-2][0] < 12
        ):
            continue
        result.append(cue)
    return result


def step(i):
    row = library[i - 1]
    s = read(i)
    start = s["end"]
    if s["done"]:
        return
    with tempfile.TemporaryDirectory() as tmp:
        wav = tmp + "/voice.wav"
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-ss",
                str(start),
                "-i",
                "videos/" + row["name"],
                "-t",
                "90",
                "-ar",
                "16000",
                "-ac",
                "1",
                wav,
            ],
            check=True,
        )
        subprocess.run(
            [
                "nice",
                "-n",
                "10",
                "engine/whisper-cli",
                "-m",
                "engine/model.bin",
                "-l",
                "zh",
                "-t",
                "5",
                *(
                    []
                    if "演奏示范" in row["name"]
                    else [
                        "--prompt",
                        "小提琴教学，持琴、握弓、运弓、换弦、弓段、音准、练琴、指法、揉弦、换把、音阶、节拍、练习曲。",
                    ]
                ),
                "-bs",
                "2",
                "-nf",
                "-oj",
                "-f",
                wav,
            ],
            check=True,
        )
        for item in json.loads(Path(wav + ".json").read_text(errors="replace"))[
            "transcription"
        ]:
            t = zh.convert(item["text"].strip())
            a, b = [start + item["offsets"][k] / 1000 for k in ("from", "to")]
            if t and a < min(b, row["d"]):
                s["cues"].append([a, min(b, row["d"]), t])
    s["cues"] = reduce_repetition(s["cues"])
    s["end"] = min(row["d"], start + 90)
    s["done"] = s["end"] >= row["d"] - 0.15
    write(Path(f"data/sub/{i}.json"), s)


if __name__ == "__main__":
    while not read(1)["done"]:
        step(1)
