// Pure course sheet-music capture algorithms: crop geometry, ordering,
// three-tier deduplication, and multi-capture score splicing.

const clone = (x) => JSON.parse(JSON.stringify(x));
const MIN_CROP = 0.02;

export function normalizeCrop(raw) {
  if (!raw || typeof raw !== "object") return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const w = Number(raw.w);
  const h = Number(raw.h);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  const cx = Math.max(0, Math.min(1 - MIN_CROP, x));
  const cy = Math.max(0, Math.min(1 - MIN_CROP, y));
  const cw = Math.max(MIN_CROP, Math.min(1 - cx, w));
  const ch = Math.max(MIN_CROP, Math.min(1 - cy, h));
  return {
    x: Number(cx.toFixed(6)),
    y: Number(cy.toFixed(6)),
    w: Number(cw.toFixed(6)),
    h: Number(ch.toFixed(6)),
  };
}

export function videoContentRect(videoWidth, videoHeight, boxWidth, boxHeight) {
  if (
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    videoWidth <= 0 ||
    videoHeight <= 0 ||
    boxWidth <= 0 ||
    boxHeight <= 0
  ) {
    return { left: 0, top: 0, width: Math.max(0, boxWidth || 0), height: Math.max(0, boxHeight || 0) };
  }
  const videoRatio = videoWidth / videoHeight;
  const boxRatio = boxWidth / boxHeight;
  if (videoRatio > boxRatio) {
    const height = boxWidth / videoRatio;
    return { left: 0, top: (boxHeight - height) / 2, width: boxWidth, height };
  }
  const width = boxHeight * videoRatio;
  return { left: (boxWidth - width) / 2, top: 0, width, height: boxHeight };
}

export function cropToVideoPixels(crop, videoWidth, videoHeight) {
  const norm = normalizeCrop(crop);
  if (!norm || !videoWidth || !videoHeight) return null;
  const sx = Math.max(0, Math.min(videoWidth - 1, Math.round(norm.x * videoWidth)));
  const sy = Math.max(0, Math.min(videoHeight - 1, Math.round(norm.y * videoHeight)));
  const sw = Math.max(1, Math.min(videoWidth - sx, Math.round(norm.w * videoWidth)));
  const sh = Math.max(1, Math.min(videoHeight - sy, Math.round(norm.h * videoHeight)));
  return { sx, sy, sw, sh };
}

export function sortCaptures(captures) {
  return [...(captures || [])].sort(
    (a, b) =>
      (a.videoTime ?? 0) - (b.videoTime ?? 0) ||
      (a.createdAt ?? 0) - (b.createdAt ?? 0) ||
      String(a.id || "").localeCompare(String(b.id || "")),
  );
}

function captureMeasureCount(omr) {
  if (!omr || !Array.isArray(omr.events)) return 0;
  return Math.max(
    Number.isInteger(omr.measures) ? omr.measures : 0,
    ...omr.events.map((e) => (Number.isInteger(e.measure) ? e.measure : 0)),
  );
}

function keptRange(capture) {
  const total = captureMeasureCount(capture?.omr);
  if (!total) return null;
  const trimStart = Math.max(0, Number.isInteger(capture.trimStart) ? capture.trimStart : 0);
  const trimEnd = Math.max(0, Number.isInteger(capture.trimEnd) ? capture.trimEnd : 0);
  const start = 1 + trimStart;
  const end = total - trimEnd;
  if (start > end) return null;
  return { total, start, end };
}

export function measureSignatures(omr) {
  const total = captureMeasureCount(omr);
  if (!total) return { signatures: [], nonEmpty: [] };
  const buckets = Array.from({ length: total }, () => []);
  for (const e of omr.events || []) {
    if (!Number.isInteger(e.measure) || e.measure < 1 || e.measure > total) continue;
    const onsetTick = Math.round((Number(e.onset) || 0) * 48);
    const durTick = Math.round((Number(e.duration) || 0) * 48);
    buckets[e.measure - 1].push(
      `${e.staff ?? 1}|${String(e.voice ?? "1")}|${onsetTick}|${durTick}|${e.midi}|${e.grace ? 1 : 0}`,
    );
  }
  const signatures = buckets.map((list) => list.sort().join(";"));
  const nonEmpty = buckets.map((list) => list.length > 0);
  return { signatures, nonEmpty };
}

function keptSignatures(capture) {
  const range = keptRange(capture);
  if (!range) return { signatures: [], nonEmpty: [], range: null };
  const { signatures, nonEmpty } = measureSignatures(capture.omr);
  return {
    signatures: signatures.slice(range.start - 1, range.end),
    nonEmpty: nonEmpty.slice(range.start - 1, range.end),
    range,
  };
}

// Tier 1: exact same screenshot hash.
export function findExactImageDuplicate(captures, imageHash) {
  if (!imageHash) return null;
  return (
    (captures || []).find(
      (c) => c.imageHash === imageHash && c.status !== "error" && c.status !== "discarded",
    ) || null
  );
}

// Tier 2: different screenshot, identical full score signature.
export function findScoreDuplicate(newCapture, existingCaptures) {
  const curr = measureSignatures(newCapture?.omr);
  if (!curr.signatures.length || !curr.nonEmpty.some(Boolean)) return null;
  const currKey = curr.signatures.join("||");
  for (const other of sortCaptures(existingCaptures)) {
    if (!other || other.id === newCapture.id || !other.omr || other.status === "error" || other.status === "discarded") {
      continue;
    }
    const sig = measureSignatures(other.omr);
    if (sig.signatures.length === curr.signatures.length && sig.signatures.join("||") === currKey) {
      return other;
    }
  }
  return null;
}

function suffixPrefixOverlap(left, right) {
  const maxK = Math.min(left.signatures.length, right.signatures.length) - 1;
  for (let k = maxK; k >= 1; k--) {
    let match = true;
    let hasNotes = false;
    for (let i = 0; i < k; i++) {
      const li = left.signatures.length - k + i;
      if (left.signatures[li] !== right.signatures[i]) {
        match = false;
        break;
      }
      if (left.nonEmpty[li] && right.nonEmpty[i]) hasNotes = true;
    }
    if (match && hasNotes) return k;
  }
  return 0;
}

// Tier 3: partial measure overlap with adjacent active captures in video-time order.
export function findBoundaryOverlap(newCapture, existingCaptures) {
  const curr = measureSignatures(newCapture?.omr);
  if (curr.signatures.length < 2) return null;
  const active = sortCaptures(
    (existingCaptures || []).filter(
      (c) => c && c.id !== newCapture.id && c.status === "merged" && c.omr,
    ),
  );
  if (!active.length) return null;

  const combined = sortCaptures([...active, newCapture]);
  const idx = combined.findIndex((c) => c.id === newCapture.id);
  const prev = idx > 0 ? combined[idx - 1] : null;
  const next = idx < combined.length - 1 ? combined[idx + 1] : null;

  let prevOverlap = null;
  if (prev) {
    const prevKept = keptSignatures(prev);
    const k = suffixPrefixOverlap(prevKept, curr);
    if (k > 0) {
      prevOverlap = {
        direction: "prev",
        otherId: prev.id,
        otherTime: prev.videoTime,
        count: k,
        currRange: [1, k],
        otherRange: [prevKept.range.end - k + 1, prevKept.range.end],
      };
    }
  }

  let nextOverlap = null;
  if (next) {
    const nextKept = keptSignatures(next);
    const k = suffixPrefixOverlap(curr, nextKept);
    if (k > 0) {
      nextOverlap = {
        direction: "next",
        otherId: next.id,
        otherTime: next.videoTime,
        count: k,
        currRange: [curr.signatures.length - k + 1, curr.signatures.length],
        otherRange: [nextKept.range.start, nextKept.range.start + k - 1],
      };
    }
  }

  if (prevOverlap && nextOverlap) {
    return prevOverlap.count >= nextOverlap.count ? prevOverlap : nextOverlap;
  }
  return prevOverlap || nextOverlap;
}

export function classifyCapture(newCapture, existingCaptures) {
  const dup = findScoreDuplicate(newCapture, existingCaptures);
  if (dup) {
    return {
      status: "duplicate_suspect",
      duplicateOf: dup.id,
      duplicateTime: dup.videoTime,
      overlapInfo: null,
    };
  }
  const overlap = findBoundaryOverlap(newCapture, existingCaptures);
  if (overlap) {
    return {
      status: "overlap_pending",
      duplicateOf: null,
      duplicateTime: null,
      overlapInfo: overlap,
    };
  }
  return {
    status: "merged",
    duplicateOf: null,
    duplicateTime: null,
    overlapInfo: null,
  };
}

function effectiveHeadersAt(headers, targetMeasure) {
  const latest = new Map();
  for (const h of headers || []) {
    if (!Number.isInteger(h.measure) || h.measure > targetMeasure) continue;
    const key = `${h.staff}/${h.type}`;
    const prev = latest.get(key);
    if (!prev || h.measure >= prev.measure) latest.set(key, h);
  }
  return [...latest.values()];
}

export function mergeCapturesToScore(captures, { lessonId = null, lessonTitle = "" } = {}) {
  const active = sortCaptures(
    (captures || []).filter((c) => c && c.status === "merged" && c.omr && Array.isArray(c.omr.events)),
  );
  const events = [];
  const headers = [];
  const notationSlurs = [];
  const beamLinks = [];
  const warnings = [];
  const segments = [];
  const measureMap = {};
  const lastHeaderByKey = new Map();

  let measureOffset = 0;
  let nextNote = 0;
  let nextChord = 0;
  let maxStaff = 1;
  let truncated = false;
  let model = "";

  for (const cap of active) {
    const range = keptRange(cap);
    if (!range) continue;
    const omr = cap.omr;
    if (omr.truncated) truncated = true;
    if (omr.model && !model) model = omr.model;
    if (Array.isArray(omr.warnings)) {
      for (const w of omr.warnings) {
        if (w && !warnings.includes(w)) warnings.push(w);
      }
    }

    const startMeasure = measureOffset + 1;
    const keptCount = range.end - range.start + 1;
    const endMeasure = measureOffset + keptCount;
    const imageUrl =
      cap.imageUrl ||
      (lessonId != null && cap.imageHash ? `/course-score/${lessonId}/image/${cap.imageHash}.png` : null);

    segments.push({
      captureId: cap.id,
      videoTime: cap.videoTime,
      startMeasure,
      endMeasure,
      originalStartMeasure: range.start,
      originalEndMeasure: range.end,
      imageHash: cap.imageHash || null,
      imageUrl,
    });

    for (let m = range.start; m <= range.end; m++) {
      const mapped = measureOffset + (m - range.start) + 1;
      measureMap[mapped] = {
        captureId: cap.id,
        videoTime: cap.videoTime,
        originalMeasure: m,
        imageHash: cap.imageHash || null,
        imageUrl,
      };
    }

    // Carry forward effective clef/key/meter onto the first kept measure if trimmed or changed.
    const capHeaders = Array.isArray(omr.headers) ? omr.headers : [];
    const boundaryHeaders = effectiveHeadersAt(capHeaders, range.start);
    const emittedAtStart = new Set();
    for (const h of boundaryHeaders) {
      const key = `${h.staff}/${h.type}`;
      emittedAtStart.add(key);
      if (lastHeaderByKey.get(key) !== h.value) {
        headers.push({ measure: startMeasure, staff: h.staff, type: h.type, value: h.value });
        lastHeaderByKey.set(key, h.value);
      }
      if (Number.isInteger(h.staff)) maxStaff = Math.max(maxStaff, h.staff);
    }
    for (const h of capHeaders) {
      if (!Number.isInteger(h.measure) || h.measure <= range.start || h.measure > range.end) continue;
      const mappedMeasure = measureOffset + (h.measure - range.start) + 1;
      const key = `${h.staff}/${h.type}`;
      if (lastHeaderByKey.get(key) !== h.value) {
        headers.push({ measure: mappedMeasure, staff: h.staff, type: h.type, value: h.value });
        lastHeaderByKey.set(key, h.value);
      }
      if (Number.isInteger(h.staff)) maxStaff = Math.max(maxStaff, h.staff);
    }

    const idMap = new Map();
    const chordMap = new Map();
    for (let i = 0; i < omr.events.length; i++) {
      const ev = omr.events[i];
      if (!Number.isInteger(ev.measure) || ev.measure < range.start || ev.measure > range.end) continue;
      const copy = clone(ev);
      const oldId = typeof copy.noteId === "string" ? copy.noteId : `idx_${i}`;
      const newId = `n${nextNote++}`;
      idMap.set(oldId, newId);
      copy.noteId = newId;
      copy.measure = measureOffset + (copy.measure - range.start) + 1;
      if (typeof copy.chordId === "string" && /^c\d{1,9}$/.test(copy.chordId)) {
        if (!chordMap.has(copy.chordId)) chordMap.set(copy.chordId, `c${nextChord++}`);
        copy.chordId = chordMap.get(copy.chordId);
      }
      if (Number.isInteger(copy.staff)) maxStaff = Math.max(maxStaff, copy.staff);
      events.push(copy);
    }

    if (Array.isArray(omr.notationSlurs)) {
      for (const r of omr.notationSlurs) {
        const s = idMap.get(r?.start);
        const e = idMap.get(r?.end);
        if (s && e) notationSlurs.push({ start: s, end: e });
      }
    }
    if (Array.isArray(omr.beamLinks)) {
      for (const r of omr.beamLinks) {
        const s = idMap.get(r?.start);
        const e = idMap.get(r?.end);
        if (s && e) beamLinks.push({ ...clone(r), start: s, end: e });
      }
    }

    measureOffset = endMeasure;
  }

  if (!measureOffset || !events.length) return null;

  const sourceLabel = lessonId != null
    ? `第 ${String(lessonId).padStart(3, "0")} 课${lessonTitle ? " · " + lessonTitle : ""}（${segments.length} 段采集）`
    : `课程乐谱（${segments.length} 段采集）`;

  const result = {
    format: "xianjian-score-v2",
    source: sourceLabel,
    model,
    truncated,
    warnings,
    measures: measureOffset,
    staves: maxStaff,
    headers,
    events,
    nextNoteId: nextNote,
    preview: segments[0]?.imageUrl || null,
    captureSources: {
      lessonId,
      segments,
      measureMap,
    },
  };
  if (notationSlurs.length) result.notationSlurs = notationSlurs;
  if (beamLinks.length) result.beamLinks = beamLinks;
  return result;
}
