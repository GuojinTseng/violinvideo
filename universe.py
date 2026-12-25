"""Local knowledge graph. Changes are independent of generated nodes and study data."""

import json
import os
import re
from pathlib import Path
from datetime import datetime

BASE = Path("data/universe.json")
FILE = Path(os.environ.get("VIOLIN_STATE", "data/study.json")).with_name(
    "universe-edits.json"
)
DURATION = [lesson["d"] for lesson in json.loads(Path("data/library.json").read_text())]
TYPES = "自测 任务 纠错 错误演示 画面 提醒 原则 比喻 练习 示范 讲解 待核实 笔记".split()


def validate(nodes):
    def check(cond, msg):
        if not cond:
            raise ValueError(msg)

    def line(t, size):
        check(isinstance(t, str) and t.strip() and len(t) <= size, "文字为空或过长")

    check(isinstance(nodes, dict) and 0 < len(nodes) <= 5000, "知识库节点数量有误")
    for key, n in nodes.items():
        check(
            re.fullmatch("[a-z][a-zA-Z0-9_-]{1,63}", key)
            and key not in ("constructor", "prototype", "toString", "valueOf"),
            "节点编号无效",
        )
        check(
            isinstance(n, dict)
            and set(n) == {"name", "group", "about", "needs", "cards"},
            "节点格式错误",
        )
        line(n["name"], 200)
        line(n["about"], 5000)
        line(n["group"], 30)
        edges = n["needs"]
        check(
            isinstance(edges, list)
            and all(isinstance(x, str) and x in nodes for x in edges)
            and len(set(edges)) == len(edges),
            "关联无效或重复",
        )
        check(isinstance(n["cards"], list), "卡片格式错误")
        for c in n["cards"]:
            check(
                isinstance(c, dict) and set(c) == {"i", "a", "b", "k", "q", "t"},
                "卡片字段不完整",
            )
            check(c["k"] in TYPES, "未知卡片类型")
            line(c["q"], 300)
            line(c["t"], 5000)
            i, a, b = c["i"], c["a"], c["b"]
            check(
                type(i) is int
                and 1 <= i <= len(DURATION)
                and all(type(x) in (float, int) for x in (a, b))
                and 0 <= a < b <= DURATION[i - 1],
                "来源课号或片段时间有误",
            )
    done = set()
    todo = set(nodes)
    while todo:
        ready = {k for k in todo if done.issuperset(nodes[k]["needs"])}
        check(ready, "先修关系形成循环，请调整")
        done.update(ready)
        todo -= ready


def read(p):
    return json.loads(p.read_text())


def view():
    base = read(BASE)
    state = read(FILE) if FILE.exists() else {"revision": 0, "changes": {}}
    return dict(base=base, **state)


def commit(payload):
    current = view()
    if payload.get("revision") != current["revision"]:
        raise ValueError("版本已更新，请刷新后再修改")
    changes = payload.get("changes")
    if not isinstance(changes, dict):
        raise ValueError("修改格式错误")
    base = current["base"]
    if any(n is None and k not in base for k, n in changes.items()):
        raise ValueError("未知节点")
    validate({k: n for k, n in (base | changes).items() if n is not None})
    result = dict(revision=current["revision"] + 1, changes=changes)
    if FILE.exists():
        history = FILE.parent / "universe-history"
        history.mkdir(exist_ok=True)
        (history / (datetime.now().strftime("%Y%m%d-%H%M%S-%f") + ".json")).write_bytes(
            FILE.read_bytes()
        )
    tmp = FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(result, ensure_ascii=False))
    tmp.replace(FILE)
    return result["revision"]
