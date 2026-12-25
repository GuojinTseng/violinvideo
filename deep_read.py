"""Compile explicit reading notes. No linguistic inference is performed here."""

import argparse
import hashlib
import json
import sqlite3
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
NOTES = ROOT / "knowledge/reading"
TARGET = ROOT / "data/deep-reading.sqlite3"
TYPES = dict(
    x.split(":")
    for x in [
        "技:技能",
        "微:微技能",
        "部:身体部位",
        "动:动作",
        "声:声音特征",
        "错:错误现象",
        "因:可能原因",
        "法:练习与纠正",
        "理:教学原则",
        "喻:教学比喻",
        "材:训练材料",
        "曲:音乐作品",
        "器:器材",
        "位:空间位置",
        "念:概念",
        "史:时期与风格",
        "记:记谱与术语",
        "阶:学习阶段",
        "条:适用情境",
        "果:结果",
        "人:人物",
    ]
)
SCHEMA = """
pragma foreign_keys=ON;
create table course(lesson integer primary key,title text,total integer,reviewed integer,sha256 text);
create table passage(id text primary key,lesson integer references course,first_cue integer,last_cue integer,
 start real,end real,kind text,note text);
create table cue(lesson integer references course,num integer,start real,end real,original text,
 passage text references passage,primary key(lesson,num));
create table entity(id text primary key,category text,name text);
create table edge(passage text references passage,subject text references entity,predicate text,
 object text references entity,scope text,primary key(passage,subject,predicate,object,scope));
create index outgoing on edge(subject);
create index incoming on edge(object);
create index by_lesson on passage(lesson,first_cue);
create view evidence as select lesson,first_cue,last_cue,start,end,kind,note,subject,predicate,object,scope,passage
 from passage p join edge e on p.id=e.passage;
create table comparison(id integer primary key,title text unique,summary text);
create table citation(comparison integer references comparison,passage text references passage,
 seq integer,primary key(comparison,passage));
create view progress as select sum(reviewed) reviewed,sum(total) total,sum(total=reviewed and total>0) complete,
 sum(total=0) no_speech from course;
"""


def source(i):
    return json.loads(
        (ROOT / f"data/bailian/qwen3-asr-flash-filetrans/{i}.json").read_text()
    )["cues"]


def digest(cues):
    return hashlib.sha256(
        json.dumps(cues, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


def show(i, lo, hi):
    cues = source(i)
    print(f"【{i:03} · {len(cues)}条】")
    for n, (_, _, t) in enumerate(cues, 1):
        if lo <= n <= hi:
            print(f"{n} {t}")


def entity(db, key):
    if len(key) < 2 or key[0] not in TYPES or key.strip() != key:
        raise ValueError(f"无效实体 {key!r}")
    db.execute(
        "insert or ignore into entity values (?,?,?)", (key, TYPES[key[0]], key[1:])
    )


def passage(db, i, cues, line, seen):
    head, *links = line.split("|")
    span, kind, note = head.split(" ", 2)
    a, b = map(int, span.split("-"))
    if a != seen + 1 or not a <= b <= len(cues) or not note.strip():
        raise ValueError(f"范围或笔记无效，应从 {seen + 1} 开始")
    if kind not in (
        "讲",
        "例",
        "练",
        "误",
        "喻",
        "观点",
        "背景",
        "过渡",
        "待核",
        "示范",
        "问答",
        "口令",
        "复习",
    ):
        raise ValueError(kind)
    key = f"{i:03}.{a}-{b}"
    db.execute(
        "insert into passage values(?,?,?,?,?,?,?,?)",
        (key, i, a, b, cues[a - 1][0], cues[b - 1][1], kind, note),
    )
    for link in links:
        triple, _, scope = link.partition("@")
        s, p, o = triple.split(">")
        if not p or s == o:
            raise ValueError(link)
        entity(db, s)
        entity(db, o)
        db.execute("insert into edge values (?,?,?,?,?)", (key, s, p, o, scope))
    db.executemany(
        "insert into cue values(?,?,?,?,?,?)",
        ((i, j, *cues[j - 1], key) for j in range(a, b + 1)),
    )
    return b


def compile_db(tmp):
    db = sqlite3.connect(tmp)
    try:
        db.executescript(SCHEMA)
        lib = json.loads((ROOT / "data/library.json").read_text())
        previous = {}
        if TARGET.exists():
            with sqlite3.connect(f"file:{TARGET}?mode=ro", uri=True) as old:
                previous = {
                    i: (n, h)
                    for i, n, h in old.execute(
                        "select lesson,reviewed,sha256 from course where reviewed>0"
                    )
                }
            old.close()
        todo = []
        for lesson in lib:
            i = lesson["id"]
            cues = source(i)
            sha = digest(cues)
            db.execute(
                "insert into course values(?,?,?,?,?)",
                (i, lesson["name"], len(cues), 0, sha),
            )
            path = NOTES / f"{i:03}.txt"
            seen = 0
            if path.exists():
                for k, line in enumerate(path.read_text().splitlines(), 1):
                    if line and not line.startswith("#"):
                        try:
                            seen = passage(db, i, cues, line, seen)
                        except Exception as exc:
                            raise ValueError(f"{path.name}:{k} {line} {exc}") from exc
            if i in previous and (seen < previous[i][0] or sha != previous[i][1]):
                raise ValueError(f"{i} 原字幕变化或覆盖范围回退，请先复核并备份旧库")
            db.execute("update course set reviewed=? where lesson=?", (seen, i))
            if seen < len(cues):
                todo.append((i, seen + 1))
        for j, line in enumerate((NOTES / "links.txt").read_text().splitlines(), 1):
            if line and not line.startswith("#"):
                title, summary, refs = line.split("|")
                for ref in refs.split():
                    if not db.execute("select 1 from passage where id=?", (ref,)).fetchone():
                        raise ValueError(f"links.txt:{j} {title} 未找到来源 {ref}")
                if len({x.split(".")[0] for x in refs.split()}) < 2:
                    raise ValueError(title)
                db.execute("insert into comparison values(?,?,?)", (j, title, summary))
                db.executemany(
                    "insert into citation values(?,?,?)",
                    ((j, ref, k) for k, ref in enumerate(refs.split())),
                )
        stats = db.execute("select * from progress").fetchone()
        if (
            len(lib) != 310
            or stats[1] != 40828
            or stats[0] != db.execute("select count(*) from cue").fetchone()[0]
        ):
            raise ValueError(stats)
        if db.execute("pragma integrity_check").fetchone() != ("ok",):
            raise ValueError("完整性检查失败")
        db.commit()
        print("已读/总条数/读完有声课/无字幕课", stats, "下一条", todo[:1])
        print(
            {
                t: db.execute("select count(*) from " + t).fetchone()[0]
                for t in ["passage", "entity", "edge", "comparison"]
            }
        )
    finally:
        db.close()


def build():
    with tempfile.TemporaryDirectory(dir=TARGET.parent) as d:
        tmp = Path(d) / "reading.db"
        compile_db(tmp)
        tmp.replace(TARGET)


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("lessons", nargs="*", type=int)
    args.add_argument("--lo", type=int, default=1)
    args.add_argument("--hi", type=int, default=100000)
    opt = args.parse_args()
    if opt.lessons:
        for lesson in opt.lessons:
            show(lesson, opt.lo, opt.hi)
    else:
        build()
