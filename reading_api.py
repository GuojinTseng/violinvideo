"""Read-only routes for the reviewed layer. One consistent snapshot per request."""

import sqlite3
from contextlib import closing

from deep_read import TARGET


def reading(mode, key):
    with closing(
        sqlite3.connect(TARGET.resolve().as_uri() + "?mode=ro", uri=True)
    ) as db:
        if mode == "index":
            return {
                "progress": db.execute("select * from progress").fetchone(),
                "lessons": db.execute(
                    "select lesson,reviewed,total from course order by lesson"
                ).fetchall(),
                "topics": db.execute(
                    "select id,title,summary from comparison order by id desc"
                ).fetchall(),
                "entities": db.execute(
                    "select id,category,name from entity order by name"
                ).fetchall(),
                "count": db.execute("select count(*) from edge").fetchone()[0],
            }
        filters = {
            "lesson": (
                "select id from passage where lesson=? order by first_cue",
                (int(key),) if mode == "lesson" else (),
            ),
            "topic": (
                "select passage from citation where comparison=? order by seq",
                (key,),
            ),
            "entity": (
                """select id from passage where id in
                (select passage from edge where subject=? or object=?) order by lesson,first_cue""",
                (key, key),
            ),
        }
        if mode not in filters:
            raise ValueError(mode)
        result = []
        for (ref,) in db.execute(*filters[mode]):
            i, a, b, x, y, k, note = db.execute(
                "select lesson,first_cue,last_cue,start,end,kind,note from passage where id=?",
                (ref,),
            ).fetchone()
            edges = db.execute(
                "select subject,predicate,object,scope from edge where passage=?",
                (ref,),
            ).fetchall()
            cues = db.execute(
                "select num,start,original from cue where lesson=? and num between ? and ? order by num",
                (i, a, b),
            ).fetchall()
            result.append(
                {
                    "i": i,
                    "a": x,
                    "b": y,
                    "kind": k,
                    "note": note,
                    "edges": edges,
                    "cues": cues,
                    "ref": ref,
                }
            )
        return result
