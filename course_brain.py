"""Offline lesson synthesis and a queryable evidence index. Times are MP4 seconds."""

import re
import sqlite3
from pathlib import Path

DATABASE = Path("data/course-brain.sqlite3")
# Hand-aligned teaching excerpts take precedence over lexical matches.
ANCHORS = {
    39: (192.2, 248.48),
    40: (103.44, 148.18),
    44: (74.42, 97.26),
    290: (55, 75),
    291: (196, 228),
    292: (207, 250),
    293: (65, 148),
    294: (184, 212),
    295: (51, 80),
    296: (570, 604),
    297: (190, 220),
    298: (106, 145),
    299: (183, 224),
    301: (471, 501),
    302: (55, 103),
    303: (160, 185),
    304: (42, 69),
    305: (64, 130),
    306: (12, 31),
    307: (24, 54),
    308: (191, 224),
    309: (334, 388),
    310: (108, 140),
    3: (23, 38),
    13: (401, 431),
    18: (290, 310),
    19: (243, 284),
    36: (10, 23),
    112: (424, 439),
    121: (35, 57),
    128: (20, 62),
    132: (548, 581),
    153: (9, 32),
    208: (82, 103),
    216: (206, 235),
    219: (29, 58),
    222: (160, 205),
    223: (905, 925),
    226: (122, 166),
    233: (190, 211),
    252: (5, 28),
    257: (398, 418),
    258: (389, 404),
    271: (503, 516),
    279: (18, 33),
    281: (197, 219),
    287: (74, 114),
    300: (90, 128),
}

SCHEMA = """
PRAGMA foreign_keys=ON;
CREATE TABLE node(id TEXT PRIMARY KEY, name TEXT, category TEXT, description TEXT);
CREATE TABLE lesson(id INTEGER PRIMARY KEY, node TEXT REFERENCES node, filename TEXT,
 duration REAL, goal TEXT, task TEXT, question TEXT, answer TEXT, start REAL, end REAL, basis TEXT);
CREATE TABLE cue(lesson INTEGER REFERENCES lesson, ordinal INTEGER, start REAL, end REAL,
 original TEXT, text TEXT, PRIMARY KEY(lesson,ordinal));
CREATE TABLE relation(node TEXT REFERENCES node, target TEXT REFERENCES node, type TEXT,
 lesson INTEGER REFERENCES lesson, start REAL, end REAL, basis TEXT, PRIMARY KEY(node,target,type));
CREATE TABLE segment(lesson INTEGER REFERENCES lesson, start REAL, end REAL, kind TEXT,
 basis TEXT, text TEXT, PRIMARY KEY(lesson,start));
CREATE TABLE card(node TEXT REFERENCES node, lesson INTEGER REFERENCES lesson,
 start REAL, end REAL, kind TEXT, question TEXT, answer TEXT);
CREATE INDEX card_source ON card(lesson,kind);
CREATE TABLE correction(lesson INTEGER REFERENCES lesson,start REAL,end REAL,problem TEXT,
 possible_cause TEXT, action TEXT);
CREATE TABLE observation(lesson INTEGER REFERENCES lesson,start REAL,end REAL,
 frame REAL,kind TEXT,description TEXT);
CREATE VIEW review AS SELECT * FROM card WHERE kind='自测';
"""


def rows(name):
    for line in Path(f"knowledge/{name}.txt").read_text().splitlines():
        if line and not line.startswith("#"):
            yield line


def locate(i, cues, term, qa):
    if i in ANCHORS:
        return (*ANCHORS[i], "指定片段")

    def tokens(s):
        return set(re.findall(r"(?=([一-鿿]{2}|[a-z]{3,}))", s.lower()))

    wanted = tokens(qa)
    options = []
    for j, (x, y, t) in enumerate(cues):
        if term.lower() not in t.lower():
            continue
        left = right = j
        while (
            left and x - cues[left - 1][0] < 9 and cues[left][0] - cues[left - 1][1] < 5
        ):
            left -= 1
        while (
            right + 1 < len(cues)
            and cues[right + 1][1] - y < 14
            and cues[right + 1][0] - cues[right][1] < 5
        ):
            right += 1
        context = "".join(c[2] for c in cues[left : right + 1])
        score = len(wanted & tokens(context)) + 2 * len(wanted & tokens(t))
        options.append((score, -j, cues[left][0], cues[right][1]))
    if not options:
        raise ValueError(f"第{i}课定位词需复查 {term}")
    return (*max(options)[2:], "字幕定位")


def enrich(graph, library, tracks, card):
    lessons = {}
    prerequisites = {}
    corrections, observations = [], []
    goals = {}
    for line in rows("goals"):
        first, *items = line.split()
        for offset, item in enumerate(items):
            if item != "-":
                goals[int(first) + offset] = item
    qa = {}
    for line in rows("lessons"):
        num, term, q, a = line.split(maxsplit=3)
        qa[int(num)] = (term, q, a)
    for line in rows("corrections"):
        i, x, y, p, c, r = line.split("|")
        i, x, y = int(i), float(x), float(y)
        corrections.append((i, x, y, p, c, r))
        graph[f"l{i}"]["cards"].append(
            card(i, x, y, "纠错", p, f"可能原因 · {c}。\n纠正练习 · {r}")
        )
    for line in rows("visual"):
        i, x, y, f, k, note = line.split("|")
        i, x, y, f = int(i), float(x), float(y), float(f)
        observations.append((i, x, y, f, k, note))
        graph[f"l{i}"]["cards"].append(
            card(i, x, y, k, f"抽帧观察 · {int(f // 60):02}:{int(f % 60):02}", note)
        )
    for lesson in library:
        i = lesson["id"]
        n = graph[f"l{i}"]
        skills = [k for k in n["needs"] if k.startswith("s")]
        pieces = [k for k in n["needs"] if k.startswith("p")]
        if pieces:
            skills = list(dict.fromkeys(skills + graph[pieces[0]]["needs"]))
        demo = n["group"] == "演奏示范"
        pre = list(
            dict.fromkeys(
                p for s in skills for p in graph[s]["needs"] if p not in skills
            )
        )
        pre = [
            p for p in pre if any(c["i"] < i and c["i"] != 3 for c in graph[p]["cards"])
        ]
        if i <= 3:
            pre = []
        if i >= 290:
            # The theory series is self-contained.
            pre = [p for p in pre if any(290 <= c["i"] < i for c in graph[p]["cards"])]
        if i == 102:
            pre = []
        if i in (233, 258):
            pre = ["s15", "s22", "s23", "s33"]
        if i in (121, 132):
            pre = ["s40"]
        if i == 287:
            pre = ["s2"]
        if i == 19:
            pre = ["s8"]
        if demo:
            pre = ["l" + pieces[0][1:]]
            work = graph[pieces[0]]["name"]
            if 165 <= i <= 168:
                work += (
                    " · "
                    + ("前奏曲", "吉格舞曲", "萨拉班德舞曲", "库朗特舞曲")[i - 165]
                )
            topics = "、".join(graph[s]["name"] for s in skills)
            q = f"《{work}》可以对照讲解课检查哪些技术？"
            answer = f"重点听辨{topics}。对照第{pre[0][1:]}课，记下最清楚的一次变化及其位置。"
            task = f"完整听一遍《{work}》，再围绕{topics}各找一处例子，回看对应讲解。"
            x, y, basis = 0, lesson["d"], "示范课标题与曲目关联"
        else:
            term, q, answer = qa.pop(i)
            x, y, basis = locate(i, tracks[i][1], term, q + answer)
            goal = goals.pop(i)
            task = graph[(pieces or skills)[0]]["about"]
            if i >= 290:
                task = f"先独立{goal}，再用本课谱例或英文讲解核对。"
            elif i in (
                1,
                2,
                3,
                35,
                37,
                39,
                40,
                41,
                56,
                57,
                58,
                71,
                92,
                102,
                114,
                128,
                132,
                161,
                202,
                216,
                222,
                238,
                248,
                252,
                266,
                271,
                281,
                284,
                287,
                288,
            ):
                task = f"用本课的一处例子回答「{q}」，再换一个例子验证。"
            task = {
                10: "先在弓上指出自己理解的中点，再对照老师的两种划分。",
                36: "在四根弦上各走全弓，记录哪一次换向打乱了呼吸。",
                13: "先空手做一次持弓准备，再拿弓，检查五指的位置有没有变化。",
                19: "从正面观察下半弓，暂停在手腕最弯的位置，与错误演示对照。",
                42: "不加揉弦，逐指落弦，再对照第223课比较食指根的活动空间。",
                121: "把最高音拉两遍，一次改音量，一次改弓量，比较哪次更有空间感。",
                132: "拍出六个等长的小拍，用两种重音分组，听辨拍号。",
                223: "慢做二指揉弦，比较食指根接触琴颈和留有间隙时的活动范围。",
                226: "选同一处八分音符，分别用慢速和原速演奏，标出你会加揉弦的位置。",
                233: "把开头录两遍，一遍只检查音准，一遍加入揉弦，比较音高与呼吸。",
                257: "只抬四指，观察三指方向，再把动作放回原来的音组。",
                258: "对照06:38和11:21两处，先写下自己的揉弦选择，再听老师怎么处理。",
                287: "录一遍，只选一个问题修改，复录同一段并比较差异。",
            }.get(i, task)
        prerequisites[i] = pre
        if demo:
            goal = f"听辨《{work}》中的{topics}"
        label = "、".join(graph[k]["name"] for k in pre) or "可直接开始"
        extra = {
            102: "标题标为重弓，字幕主要谈亨德尔作品，调性按字幕整理。",
            252: "文件名标为第二乐章，开场讲解为终乐章。",
            253: "按相邻讲解课归入终乐章，文件名标为第二乐章。",
        }.get(i, "")
        description = task
        if not demo and i < 290:
            task = goal + "。" + task
        n["about"] = f"本课目标　{goal}\n建议先学　{label}\n练习任务　{description}" + (
            "\n" + extra if extra else ""
        )
        n["cards"].extend(
            [
                card(i, x, y, "自测", q, answer + "\n整理依据 · " + basis),
                card(i, x, y, "任务", "本课练习 · " + basis, task),
            ]
        )
        # Keep question cards reachable from the related work and skill.
        for key in n["needs"]:
            dest = graph[key]["cards"]
            if not demo and not any(c["i"] == i and c["k"] == "自测" for c in dest):
                dest.append(n["cards"][-2].copy())
        lessons[i] = (
            i,
            "l" + str(i),
            lesson["name"],
            lesson["d"],
            goal,
            task,
            q,
            answer,
            x,
            y,
            basis,
        )
    if qa or goals:
        raise ValueError((qa.keys(), goals.keys()))
    return lessons, prerequisites, corrections, observations


def timeline(cues, d, demo, classify):
    cursor = 0
    for a, b, t in cues:
        if not cursor <= a < b <= d:
            raise ValueError((cursor, a, b, d))
        if cursor < a:
            yield cursor, a, ("待核实" if a - cursor >= 5 else "间隔"), "无字幕", ""
        yield a, b, classify(t), "字幕规则", t
        cursor = b
    if cursor < d:
        if not cues and demo:
            yield 0, d, "示范", "课程标题", ""
        else:
            yield cursor, d, ("待核实" if d - cursor >= 5 else "间隔"), "无字幕", ""


def save(graph, tracks, analysis, classify):
    lessons, pre, corrections, observations = analysis
    tmp = DATABASE.with_suffix(".building")
    tmp.unlink(missing_ok=True)
    db = sqlite3.connect(tmp)
    try:
        db.executescript(SCHEMA)
        db.executemany(
            "INSERT INTO node VALUES(?,?,?,?)",
            ((k, n["name"], n["group"], n["about"]) for k, n in graph.items()),
        )
        db.executemany(
            "INSERT INTO lesson VALUES(?,?,?,?,?,?,?,?,?,?,?)", lessons.values()
        )
        db.executemany("INSERT INTO correction VALUES(?,?,?,?,?,?)", corrections)
        db.executemany("INSERT INTO observation VALUES(?,?,?,?,?,?)", observations)
        for i, (raw, cues) in tracks.items():
            db.executemany(
                "INSERT INTO cue VALUES(?,?,?,?,?,?)",
                ((i, j, a, b, raw[j][2], t) for j, (a, b, t) in enumerate(cues)),
            )
            demo = graph[f"l{i}"]["group"] == "演奏示范"
            db.executemany(
                "INSERT INTO segment VALUES(?,?,?,?,?,?)",
                ((i, *r) for r in timeline(cues, lessons[i][3], demo, classify)),
            )
        for k, n in graph.items():
            db.executemany(
                "INSERT INTO card VALUES(?,?,?,?,?,?,?)",
                (
                    (k, c["i"], c["a"], c["b"], c["k"], c["q"], c["t"])
                    for c in n["cards"]
                ),
            )
            source = min(n["cards"], key=lambda c: (c["i"], c["a"]))
            if k.startswith("l"):
                i = int(k[1:])
                x, y = lessons[i][8:10]
                kind = "课程主题"
            else:
                i, x, y = source["i"], source["a"], source["b"]
                kind = "曲目技术" if k.startswith("p") else "技能先修"
            for target in n["needs"]:
                db.execute(
                    "INSERT INTO relation VALUES(?,?,?,?,?,?,?)",
                    (k, target, kind, i, x, y, "编辑关联，时间为关联课例"),
                )
            if k.startswith("l"):
                for target in pre[i]:
                    db.execute(
                        "INSERT INTO relation VALUES(?,?,?,?,?,?,?)",
                        (k, target, "建议先学", i, x, y, "教学顺序建议"),
                    )
        db.commit()
        if db.execute("PRAGMA integrity_check").fetchone() != ("ok",):
            raise ValueError("数据库校验失败")
    finally:
        db.close()
    tmp.replace(DATABASE)
