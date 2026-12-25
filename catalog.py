import subprocess as sp
import json
import pathlib
import concurrent.futures

P = pathlib.Path


def probe(p):
    i = int(p.name[:3])
    meta = json.loads(
        sp.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "stream=codec_name,width,height:format=duration",
                "-of",
                "json",
                str(p),
            ]
        )
    )
    d = float(meta["format"]["duration"])
    return dict(id=i, name=p.name, d=d, streams=meta["streams"])


def thumb(r):
    out = P(f"data/thumbs/{r['id']}.jpg")
    if not out.exists():
        sp.run(
            [
                "ffmpeg",
                "-loglevel",
                "error",
                "-ss",
                str(min(25, r["d"] * 0.32)),
                "-threads",
                "2",
                "-i",
                "videos/" + r["name"],
                "-frames:v",
                "1",
                "-vf",
                "scale=320:-2",
                "-q:v",
                "4",
                str(out),
            ]
        )


with concurrent.futures.ThreadPoolExecutor(4) as pool:
    rows = list(pool.map(probe, sorted(P("videos").glob("*.mp4"))))
    P("data/library.json").write_text(json.dumps(rows, ensure_ascii=False))
    list(pool.map(thumb, rows))
