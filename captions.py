"""Make short reading units without interpolating across demonstrations."""

from transcribe import zh
from reviewed_cues import apply_review

VERSION = 1
STRONG = "。？！!?.；;"
WEAK = "，,、：:"
BREAKS = (
    "但是",
    "然后",
    "所以",
    "因为",
    "那么",
    "如果",
    "而且",
    "就是",
    "比如",
    "其实",
    "也就是说",
    "这个时候",
    "我们",
    "你可以",
    "你要",
    "这样",
    "而是",
    "也不能",
    "而不是",
    "才能",
    "应该",
    "它就",
    "就会",
    "去做",
    "非常",
    "还是",
)
PROTECT = (
    "小提琴",
    "大提琴",
    "练习曲",
    "帕格尼尼",
    "调音器",
    "基本功",
    "揉弦",
    "运弓",
    "弓毛",
    "弓子",
    "调琴",
    "松香",
    "八度",
    "五度",
    "指板",
    "弓杆",
    "把位",
    "音阶",
    "练琴",
    "弦轴",
    "左手",
    "右手",
    "第一",
    "第二",
    "第三",
    "第四",
    "第五",
    "第六",
    "第七",
    "第八",
    "一个",
    "时候",
    "我们",
    "你们",
    "他们",
    "因为",
    "就是",
    "如果",
    "但是",
    "所以",
    "非常",
    "然后",
    "A弦",
    "D弦",
    "G弦",
    "E弦",
)


def boundary(tokens, k):
    if k == len(tokens):
        return 0
    prev = tokens[k - 1]
    gap = tokens[k][0] - prev[1]
    a = prev[2].rstrip()[-1:]
    if a in STRONG:
        return -5
    if a in WEAK:
        return -4
    left = "".join(t[2] for t in tokens[max(0, k - 5) : k]).replace(" ", "")
    right = "".join(t[2] for t in tokens[k : k + 5]).replace(" ", "")
    cost = 6 - min(max(gap, 0), 400) / 70
    if right.startswith(BREAKS):
        cost -= 4
    if a in "的和把被而跟第在是从对让很最给将用比有到就那这每没":
        cost += 5
    if right.startswith(tuple("的了呢吧吗啊着过嘛儿")):
        cost += 6
    if any(
        left.endswith(w[:n]) and right.startswith(w[n:])
        for w in PROTECT
        for n in range(1, len(w))
    ):
        cost += 14
    if (
        left
        and right
        and left[-1] in "一二三四五六七八九十零两"
        and right[0] in "一二三四五六七八九十零个根把次分钟年月"
    ):
        cost += 9
    return cost


def split(tokens, english=False):
    n = len(tokens)
    if not n:
        return []
    dp = [float("inf")] * (n + 1)
    dp[0] = 0
    start = [0] * (n + 1)
    for k in range(1, n + 1):
        cost = boundary(tokens, k)
        size = 0
        gaps = 0
        for j in range(k - 1, -1, -1):
            size += len(tokens[j][2]) * (0.56 if english else 1)
            duration = (tokens[k - 1][1] - tokens[j][0]) / 1000
            if j < k - 1:
                pause = tokens[j + 1][0] - tokens[j][1]
                if pause >= 950 or duration > 5.8 or size > 25:
                    break
                gaps += max(0, pause - 290) / 95
                if tokens[j][2].rstrip().endswith(tuple(STRONG)):
                    gaps += 3
            score = (
                dp[j]
                + 5
                + cost
                + gaps
                + ((size - 17) / 6) ** 2
                + max(0, 1.15 - duration) * 11
                + max(0, duration - 4) ** 2
            )
            if score < dp[k]:
                dp[k] = score
                start[k] = j
    result = []
    while n:
        j = start[n]
        result.append(
            (tokens[j][0], tokens[n - 1][1], "".join(x[2] for x in tokens[j:n]).strip())
        )
        n = j
    return result[::-1]


def segment(data, duration, lesson=None):
    limit = int(duration * 1000)
    tokens = []
    for track in data["transcripts"]:
        if track.get("text", "").strip() and not track.get("sentences"):
            raise ValueError("missing sentences")
        for s in track.get("sentences", []):
            words = s.get("words", [])
            if not words and s["text"].strip():
                if len(s["text"]) > 26 or s["end_time"] - s["begin_time"] > 5800:
                    raise ValueError("missing word times")
                words = [s]
            for w in words:
                text = w["text"] + (w.get("punctuation") or "")
                if not text:
                    continue
                a = max(0, int(w["begin_time"]))
                b = max(a, int(w["end_time"]))
                tokens.append((a, b, text))
    # In lesson 1 the insert ends with the instructor resuming at 06:52.94.
    if lesson == 1:
        for k, (a, b, w) in enumerate(tokens):
            if a == 410940 and "".join(t[2] for t in tokens[k : k + 4]) == "为什么唯":
                for j in range(3):
                    tokens[k + j] = (
                        412940 + 100 * j,
                        413040 + 100 * j,
                        tokens[k + j][2],
                    )
    # The last 21 courses use English narration.
    english = lesson is not None and 290 <= lesson <= 310
    chunks = split(tokens, english)
    cues = []
    for i, (a, b, text) in enumerate(chunks):
        if not text:
            continue
        nxt = chunks[i + 1][0] if i + 1 < len(chunks) else limit
        a = max(a - 40, round(cues[-1][1] * 1000) if cues else 0)
        b = min(limit, nxt, b + 650, max(a + 850, b + 240))
        if b <= a:
            if cues:
                cues[-1][2] += (" " if english else "") + zh.convert(text)
            else:
                raise ValueError("invalid first cue")
            continue
        cues.append([a / 1000, b / 1000, zh.convert(text)])
    return dict(
        cues=apply_review(cues, lesson),
        noSpeech=not cues,
        done=True,
        end=duration,
        elapsed=data.get("elapsed", 0),
        segmentation=VERSION,
    )
