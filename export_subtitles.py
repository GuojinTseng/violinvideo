"""Offline Qwen3 QC and SRT export. Never submit new API requests."""

import csv
import json
from pathlib import Path
from statistics import median
from zipfile import ZIP_DEFLATED, ZipFile
from transcribe import library

MODEL = "qwen3-asr-flash-filetrans"
DIR = Path("data/bailian") / MODEL
OUT = Path("data/SRT")


def stamp(t):
    sec, ms = divmod(round(t * 1000), 1000)
    minutes, sec = divmod(sec, 60)
    hour, minutes = divmod(minutes, 60)
    return f"{hour:02}:{minutes:02}:{sec:02},{ms:03}"


def render(cues, duration, edits):
    previous = 0
    blocks = []
    for j, (a, b, text) in enumerate(cues):
        text = edits.get(str(j), text).strip()
        if not (
            previous <= round(a * 1000) < round(b * 1000) <= round(duration * 1000)
            and text
        ):
            raise ValueError(f"字幕 {j + 1} 内容为空或时间有误")
        previous = round(b * 1000)
        blocks.append(f"{j + 1}\n{stamp(a)} --> {stamp(b)}\n{text}\n")
    return "\n".join(blocks)


def export():
    state = Path("data/study.json")
    rows = json.loads(state.read_text())["rows"] if state.exists() else {}
    OUT.mkdir(exist_ok=True)
    files = []
    report = []
    pending = []
    for lesson in library:
        i = lesson["id"]
        src = DIR / f"{i}.json"
        data = json.loads(src.read_text()) if src.exists() else {}
        if not data.get("done") or not data.get("segmentation"):
            pending.append(i)
            report.append(
                [lesson["name"][:-4], round(lesson["d"], 2), "", "", "", "", "待处理"]
            )
            continue
        c = data["cues"]
        edits = rows.get(str(i), {}).get("cloudEdits", {}).get(MODEL, {})
        try:
            content = render(c, lesson["d"], edits)
        except ValueError as e:
            raise ValueError(f"课程 {i:03}: {e}") from e
        path = OUT / (lesson["name"][:-4] + ".srt")
        if c:
            path.write_text(content, encoding="utf-8-sig")
            files.append(path)
        times = [b - a for a, b, t in c]
        report.append(
            [
                lesson["name"][:-4],
                round(lesson["d"], 2),
                len(c),
                round(median(times), 2) if times else 0,
                round(max(times, default=0), 2),
                max((len(t) for a, b, t in c), default=0),
                "已识别" if c else "未检测到语音",
            ]
        )
    print(
        f"已验证 {len(report) - len(pending)} 课，共 {sum(x[2] or 0 for x in report)} 条。无台词轨 {len(report) - len(files) - len(pending)}，待处理 {len(pending)}"
    )
    report_path = OUT.parent / "字幕检查.csv"
    with report_path.open("w", encoding="utf-8-sig", newline="") as out:
        writer = csv.writer(out)
        writer.writerow(
            [
                "课程",
                "视频时长（秒）",
                "字幕数",
                "中位时长（秒）",
                "最长时长（秒）",
                "单条最大字符数",
                "结果",
            ]
        )
        writer.writerows(report)
    archive = OUT.parent / (
        "弦间-Qwen3字幕-已完成.zip" if pending else "弦间-Qwen3字幕.zip"
    )
    with ZipFile(archive, "w", compression=ZIP_DEFLATED) as bundle:
        for path in files:
            bundle.write(path, path.name)
        bundle.write(report_path, report_path.name)
    with ZipFile(archive) as bundle:
        if bundle.testzip():
            raise ValueError("ZIP 校验失败")


if __name__ == "__main__":
    export()
