"""Read the local macOS GM violin sample bank on demand (no bundled audio assets)."""
import base64
import math
import struct
from functools import lru_cache
from pathlib import Path

BANK = Path("/System/Library/Components/CoreAudio.component/Contents/Resources/gs_instruments.dls")


def chunks(data, start, end):
    while start + 8 <= end:
        kind, size = struct.unpack_from("<4sI", data, start)
        a, z = start + 8, start + 8 + size
        if z > end:
            raise ValueError("Invalid DLS chunk")
        yield kind, a, z
        start = z + (size & 1)


def fields(data, start, end):
    return {kind: data[a:z] for kind, a, z in chunks(data, start, end)}


@lru_cache(maxsize=1)
def violin_samples():
    try:
        data = BANK.read_bytes()
        if data[:4] != b"RIFF" or data[8:12] != b"DLS ":
            raise ValueError("Unsupported sample bank")
        top = list(chunks(data, 12, len(data)))
        lists = {data[a:a+4]: (a+4, z) for kind, a, z in top if kind == b"LIST"}
        table = next(data[a:z] for kind, a, z in top if kind == b"ptbl")
        header, count = struct.unpack_from("<II", table)
        regions = []
        for kind, a, z in chunks(data, *lists[b"lins"]):
            if kind != b"LIST" or data[a:a+4] != b"ins ":
                continue
            ins = fields(data, a+4, z)
            _, bank, program = struct.unpack_from("<III", ins[b"insh"])
            if bank != 0 or program != 40:
                continue
            for kind, r, q in chunks(data, a+4, z):
                if kind != b"LIST" or data[r:r+4] != b"lrgn":
                    continue
                for _, u, v in chunks(data, r+4, q):
                    region = fields(data, u+4, v)
                    low, high = struct.unpack_from("<HH", region[b"rgnh"])
                    ws = region[b"wsmp"]
                    ws_header, root, fine, _, _, loops = struct.unpack_from("<IHhiII", ws)
                    if not loops:
                        continue
                    _, _, loop_start, loop_len = struct.unpack_from("<IIII", ws, ws_header)
                    idx = struct.unpack_from("<I", region[b"wlnk"], 8)[0]
                    if idx >= count:
                        continue
                    offset = struct.unpack_from("<I", table, header+idx*4)[0]+lists[b"wvpl"][0]
                    kind, size = struct.unpack_from("<4sI", data, offset)
                    if kind != b"LIST" or data[offset+8:offset+12] != b"wave":
                        continue
                    wave = fields(data, offset+12, offset+8+size)
                    encoding, channels, rate, _, _, bits = struct.unpack_from("<HHIIHH", wave[b"fmt "])
                    pcm = wave[b"data"]
                    if encoding != 1 or channels != 1 or bits not in (8, 16):
                        continue
                    frames = len(pcm)//(bits//8)
                    if not 0 < loop_len or loop_start+loop_len > frames:
                        continue
                    # DLS loop contains an integer number of fundamental periods.
                    # Infer that integer from the region's nominal root; exact loop
                    # frequency is then fixed by sample rate / loop length.
                    nominal = 440*2**((root-69-fine/100)/12)
                    cycles = max(1, round(loop_len*nominal/rate))
                    regions.append(dict(low=low, high=high, root=root, sampleRate=rate, bits=bits,
                                        loopStart=loop_start, loopLength=loop_len,
                                        loopHz=cycles*rate/loop_len,
                                        pcm=base64.b64encode(pcm).decode("ascii")))
            break
        if not regions:
            raise ValueError("Violin instrument unavailable")
        return {"source": "macOS GM Violin", "regions": regions}
    except (OSError, ValueError, KeyError, StopIteration, struct.error, OverflowError):
        return {"source": None, "regions": []}
