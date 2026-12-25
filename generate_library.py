"""One pass over this fixed library, with resumable jobs and no automatic resubmission."""

from concurrent.futures import ThreadPoolExecutor
import time
import threading
import fcntl
import sys
import bailian as b
from captions import VERSION


def finished(i):
    track = b.read_cloud(i, b.QWEN)
    return track and track.get("segmentation") == VERSION


def main():
    b.ROOT.mkdir(exist_ok=True, parents=True)
    with (b.ROOT / "batch.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        ids = [x["id"] for x in b.library if not finished(x["id"])]
        token = b.key()
        if not token:
            sys.exit("需要百炼密钥")
        print("pending", len(ids), flush=True)
        stop = threading.Event()

        def process(i):
            if stop.is_set() or (b.ROOT / "pause").exists():
                return
            try:
                for n in range(4):
                    try:
                        b.job(i, b.QWEN, token)
                        break
                    except b.CloudError as e:
                        reason = str(e)
                        if (
                            "Arrearage" in reason
                            or "HTTP 401" in reason
                            or "HTTP 403" in reason
                            or "HTTP 402" in reason
                        ):
                            stop.set()
                            raise
                        if n == 3 or not (
                            reason.startswith(("查询", "下载", "获取上传凭证", "上传"))
                            or "HTTP 429" in reason
                        ):
                            raise
                        time.sleep(3 * 2**n)
                print(f"{time.strftime('%T')} {i} ok", flush=True)
            except Exception as e:
                print(
                    time.strftime("%T"),
                    i,
                    "error",
                    str(e)
                    if isinstance(e, (b.CloudError, ValueError))
                    else type(e).__name__,
                    flush=True,
                )

        # One initial request detects billing failures before parallel uploads.
        if ids:
            process(ids[0])
        with ThreadPoolExecutor(max_workers=10) as pool:
            list(pool.map(process, ids[1:]))
        remaining = [i for i in ids if not finished(i)]
        print("remaining", remaining, flush=True)
        if remaining:
            sys.exit(1)


if __name__ == "__main__":
    main()
