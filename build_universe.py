"""Compile the curated graph and a complete time index, locally and reproducibly."""

import json
import re
from collections import defaultdict
from pathlib import Path

import course_brain as brain
import universe as u


def lines(name):
    for raw in Path("knowledge/" + name + ".txt").read_text().splitlines():
        if raw and not raw.startswith("#"):
            yield raw.split("|")


def card(i, a, b, k, q, t):
    return {"i": i, "a": a, "b": min(b, u.DURATION[i - 1]), "k": k, "q": q, "t": t}


def node(name, group, about, needs):
    return {"name": name, "group": group, "about": about, "needs": needs, "cards": []}


RULES = [
    ("错误演示", r"这样.{0,6}错的|错误示范|示范.{0,3}错误|很多人是这样的|不要这样揉"),
    ("提醒", r"千万|务必|别忘|特别注意|当心|切记|一定要注意|be careful|don.t forget"),
    (
        "纠错",
        r"错误|不对的|错的|不能这样|千万不要|最容易|常见的|误区|不要把|不要用|问题出在|mistake|incorrect",
    ),
    (
        "比喻",
        r"打个比方|就好[像比]|就像|比喻|想象成|想象一下|imagine|think of it as",
    ),
    (
        "练习",
        r"练习的时候|自己练|练习方法|练一遍|分开练|跟我|跟着|一起来|练习一下|咱们来|试一下|来一遍|再来一次|一起开始|一组|practice|try it|your turn|let.s do|together",
    ),
    (
        "示范",
        r"我先示范|我给你们演奏|我这么给你演示|我来示范|我示范|给大家示范|给你们示范|我拉一遍|听我拉|听一下|看我的|watch me|listen to me",
    ),
    (
        "原则",
        r"关键|一定要|最重要|记住|原则|注意|目的|原因是|remember|important|make sure",
    ),
]


def classify(t):
    return next((k for k, p in RULES if re.search(p, t, re.IGNORECASE)), "讲解")


def index(i, cues, d):
    # Speech windows use actual cue edges. Uncaptioned intervals are candidates only.
    out = []

    def gap(a, b):
        if b - a >= 5:
            out.append(
                card(
                    i,
                    a,
                    b,
                    "待核实",
                    "无字幕片段 · 回看画面",
                    "这一段没有讲话字幕，可能包含拉奏、跟练或停顿。请回看后标记。",
                )
            )

    if not cues:
        return [
            card(
                i,
                0,
                d,
                "示范",
                "完整演奏示范",
                "依据课程标题归类。没有检测到讲话，建议跟随乐谱聆听。",
            )
        ]
    gap(0, cues[0][0])
    a = cues[0][0]
    buf = []
    for j, (_, b, t) in enumerate(cues):
        buf.append(t)
        nxt = cues[j + 1][0] if j + 1 < len(cues) else d
        if (
            j + 1 < len(cues)
            and nxt - b < 5
            and b - a < 48
            and not (b - a >= 25 and re.search(r"[。！？.!?]$", t))
        ):
            continue
        text = (" " if i >= 290 else "").join(buf)
        k = classify(text)
        phrases = re.split(r"(?<=[。！？.!?])\s*", text)
        best = max(
            phrases,
            key=lambda p: (
                classify(p) == k,
                bool(
                    re.search(
                        "弓|弦|音|手|奏|练|节拍|旋律|调|note|beat|rhythm|scale",
                        p,
                        re.IGNORECASE,
                    )
                ),
                min(len(p), 30),
            ),
        )
        out.append(card(i, a, b, k, best[:48] + ("…" if len(best) > 48 else ""), text))
        gap(b, nxt)
        buf = []
        a = nxt
    return out


def build():
    graph = {}
    links = defaultdict(list)
    ids = {}
    req = {}
    works = {}
    for fields in lines("skills"):
        if len(fields) == 1:
            group = fields[0][1:-1]
            continue
        name, needs, lessons, about = fields
        key = "s" + str(len(ids) + 1)
        ids[name] = key
        graph[key] = node(name, group, about, [])
        req[key] = needs.split()
        for i in lessons.split():
            links[int(i)].append(key)
    for key, names in req.items():
        graph[key]["needs"] = [ids[n] for n in names]
    for nums, name, skills in lines("pieces"):
        course = list(map(int, nums.split()))
        key = "p" + str(course[0])
        graph[key] = node(
            name,
            "曲目",
            "先听整体，再选一处比较"
            + "、".join(skills.split())
            + "。把听到的变化定位到具体乐句。",
            [ids[n] for n in skills.split()],
        )
        for i in course:
            links[i].append(key)
            works[i] = name
    excerpts = defaultdict(list)
    for name, i, a, b, k, q, t in lines("highlights"):
        excerpts[int(i)].append(card(int(i), float(a), float(b), k, q, t))
        graph[ids[name]]["cards"].append(card(int(i), float(a), float(b), k, q, t))
    lib = u.read(Path("data/library.json"))
    track = "qwen3-asr-flash-filetrans"
    study = (
        u.read(Path("data/study.json"))
        if Path("data/study.json").exists()
        else {"rows": {}}
    )
    tracks = {}
    for lesson in lib:
        i = lesson["id"]
        d = lesson["d"]
        cues = u.read(Path(f"data/bailian/{track}/{i}.json"))["cues"]
        if not cues and "演奏示范" not in lesson["name"]:
            raise ValueError(f"第{i}课缺失字幕")
        tracks[i] = ([c.copy() for c in cues], cues)
        edits = study["rows"].get(str(i), {}).get("cloudEdits", {}).get(track, {})
        for j, c in enumerate(cues):
            c[2] = edits.get(str(j), c[2])
        title = (
            re.sub(r"^\d+\.第[^：]+?(?:章__|：)", "", lesson["name"][:-4])
            .replace("_", " ")
            .strip()
        )
        title = re.sub(r"^\d+\.Lesson (\d+)：", r"Lesson \1 · ", title)
        key = "l" + str(i)
        assert links[i], i
        name = f"{i:03} · {title}"
        section = (
            "演奏示范" if "演奏示范" in title else "乐理课" if i >= 290 else "小提琴课"
        )
        n = graph[key] = node(name, section, "", links[i])
        n["cards"] = index(i, cues, d)
        for c in n["cards"]:
            if cues and c["k"] != "待核实":
                c["q"] = "字幕初筛 · " + c["q"]
        if i in works and section == "演奏示范" and cues:
            n["cards"].insert(
                0,
                card(
                    i,
                    0,
                    d,
                    "示范",
                    "演奏示范 · 整课",
                    "按课程标题归类，含讲解或结束语。",
                ),
            )
        n["cards"].extend(excerpts[i])
        for skill in links[i]:
            dest = graph[skill]
            if any(c["i"] == i for c in dest["cards"]):
                continue
            choices = [c for c in n["cards"] if c["k"] != "待核实"]
            if not choices:
                continue
            best = max(
                choices,
                key=lambda c: (
                    dest["name"] in c["t"],
                    c["k"] == "示范" and section == "演奏示范",
                    c["k"] in ("原则", "纠错", "练习"),
                    len(c["t"]) > 55,
                ),
            )
            dest["cards"].append(
                card(
                    i,
                    best["a"],
                    best["b"],
                    best["k"],
                    ("字幕初筛 · " if best["q"].startswith("字幕初筛") else "")
                    + title[:48],
                    best["t"],
                )
            )
    analysis = brain.enrich(graph, lib, tracks, card)
    for n in graph.values():
        n["cards"].sort(key=lambda c: (c["i"], c["k"] not in ("自测", "任务"), c["a"]))
    u.validate(graph)
    if u.FILE.exists():
        merged = graph | u.read(u.FILE)["changes"]
        u.validate({k: v for k, v in merged.items() if v is not None})
    tmp = u.BASE.with_suffix(".tmp")
    tmp.write_text(json.dumps(graph, ensure_ascii=False))
    brain.save(graph, tracks, analysis, classify)
    tmp.replace(u.BASE)
    print(len(ids), len(set(works.values())), len(lib), len(graph))


if __name__ == "__main__":
    build()
