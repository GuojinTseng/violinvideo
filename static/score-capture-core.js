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

export function cropForLesson(savedCrop, captures) {
  const direct = normalizeCrop(savedCrop);
  if (direct) return direct;
  const ordered = sortCaptures(captures || []);
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const hit = normalizeCrop(ordered[i]?.crop);
    if (hit) return hit;
  }
  return null;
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
  if (!total) return { signatures: [], tokens: [], nonEmpty: [] };
  const buckets = Array.from({ length: total }, () => []);
  for (const e of omr.events || []) {
    if (!Number.isInteger(e.measure) || e.measure < 1 || e.measure > total) continue;
    const onsetTick = Math.round((Number(e.onset) || 0) * 48);
    const durTick = Math.round((Number(e.duration) || 0) * 48);
    buckets[e.measure - 1].push(
      `${e.staff ?? 1}|${String(e.voice ?? "1")}|${onsetTick}|${durTick}|${e.midi}|${e.grace ? 1 : 0}`,
    );
  }
  const tokens = buckets.map((list) => list.sort());
  const signatures = tokens.map((list) => list.join(";"));
  const nonEmpty = tokens.map((list) => list.length > 0);
  return { signatures, tokens, nonEmpty };
}

const MEASURE_MATCH = 0.66;
const PAGE_MATCH = 0.75;

function tokenOverlap(a, b) {
  if (!a.length && !b.length) return 1;
  if (!a.length || !b.length) return 0;
  const right = new Map();
  for (const t of b) right.set(t, (right.get(t) || 0) + 1);
  let inter = 0;
  for (const t of a) {
    const n = right.get(t) || 0;
    if (n) {
      inter += 1;
      right.set(t, n - 1);
    }
  }
  return inter / Math.max(a.length, b.length);
}

export function measuresSimilar(left, right) {
  if (!left?.nonEmpty && !right?.nonEmpty) return true;
  if (!left?.nonEmpty || !right?.nonEmpty) return false;
  const a = left.tokens || [];
  const b = right.tokens || [];
  if (Math.max(a.length, b.length) <= 2) {
    return a.length === b.length && tokenOverlap(a, b) === 1;
  }
  return tokenOverlap(a, b) >= MEASURE_MATCH;
}

function pageSimilarity(left, right) {
  if (!left.signatures.length || left.signatures.length !== right.signatures.length) {
    return { similarRatio: 0, overall: 0 };
  }
  let similar = 0;
  const allLeft = [];
  const allRight = [];
  for (let i = 0; i < left.signatures.length; i++) {
    const a = { tokens: left.tokens[i], nonEmpty: left.nonEmpty[i] };
    const b = { tokens: right.tokens[i], nonEmpty: right.nonEmpty[i] };
    if (measuresSimilar(a, b)) similar += 1;
    allLeft.push(...left.tokens[i]);
    allRight.push(...right.tokens[i]);
  }
  return {
    similarRatio: similar / left.signatures.length,
    overall: tokenOverlap(allLeft, allRight),
  };
}

function comparableCapture(c) {
  return !!(
    c &&
    c.omr &&
    c.status !== "error" &&
    c.status !== "discarded" &&
    c.status !== "pending" &&
    c.status !== "recognizing"
  );
}

function keptSignatures(capture) {
  const range = keptRange(capture);
  if (!range) return { signatures: [], tokens: [], nonEmpty: [], range: null };
  const { signatures, tokens, nonEmpty } = measureSignatures(capture.omr);
  return {
    signatures: signatures.slice(range.start - 1, range.end),
    tokens: tokens.slice(range.start - 1, range.end),
    nonEmpty: nonEmpty.slice(range.start - 1, range.end),
    range,
  };
}

function measureAt(bundle, index) {
  return {
    tokens: bundle.tokens[index] || [],
    nonEmpty: !!bundle.nonEmpty[index],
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
  for (const other of sortCaptures(existingCaptures)) {
    if (!other || other.id === newCapture.id || !comparableCapture(other)) continue;
    const sig = measureSignatures(other.omr);
    const sim = pageSimilarity(curr, sig);
    if (sim.similarRatio >= MEASURE_MATCH && sim.overall >= PAGE_MATCH) return other;
  }
  return null;
}

function suffixPrefixOverlap(left, right) {
  const maxK = Math.min(left.signatures.length, right.signatures.length);
  for (let k = maxK; k >= 1; k--) {
    let match = true;
    let hasNotes = false;
    for (let i = 0; i < k; i++) {
      const li = left.signatures.length - k + i;
      if (!measuresSimilar(measureAt(left, li), measureAt(right, i))) {
        match = false;
        break;
      }
      if (left.nonEmpty[li] && right.nonEmpty[i]) hasNotes = true;
    }
    if (match && hasNotes) return k;
  }
  return 0;
}

function bundleFromSignatures(sig) {
  return {
    signatures: sig.signatures,
    tokens: sig.tokens,
    nonEmpty: sig.nonEmpty,
  };
}

function findContiguousMatch(haystack, needle) {
  if (!needle.signatures.length || needle.signatures.length > haystack.signatures.length) return -1;
  if (!needle.nonEmpty.some(Boolean)) return -1;
  const last = haystack.signatures.length - needle.signatures.length;
  for (let start = 0; start <= last; start++) {
    let match = true;
    let hasNotes = false;
    for (let i = 0; i < needle.signatures.length; i++) {
      if (!measuresSimilar(measureAt(haystack, start + i), measureAt(needle, i))) {
        match = false;
        break;
      }
      if (haystack.nonEmpty[start + i] && needle.nonEmpty[i]) hasNotes = true;
    }
    if (match && hasNotes) return start;
  }
  return -1;
}

export function findContainment(newCapture, existingCaptures) {
  const curr = bundleFromSignatures(measureSignatures(newCapture?.omr));
  if (!curr.signatures.length || !curr.nonEmpty.some(Boolean)) return null;
  for (const other of sortCaptures(existingCaptures)) {
    if (!other || other.id === newCapture.id || !comparableCapture(other)) continue;
    const kept = keptSignatures(other);
    if (!kept.range) continue;
    const otherBundle = bundleFromSignatures(kept);
    const insideOther = findContiguousMatch(otherBundle, curr);
    if (insideOther >= 0) {
      const otherStart = kept.range.start + insideOther;
      return {
        kind: "containment",
        direction: "contained",
        otherId: other.id,
        otherTime: other.videoTime,
        count: curr.signatures.length,
        currRange: [1, curr.signatures.length],
        otherRange: [otherStart, otherStart + curr.signatures.length - 1],
      };
    }
    const insideCurr = findContiguousMatch(curr, otherBundle);
    if (insideCurr >= 0 && otherBundle.signatures.length < curr.signatures.length) {
      return {
        kind: "containment",
        direction: "contains",
        otherId: other.id,
        otherTime: other.videoTime,
        count: otherBundle.signatures.length,
        currRange: [insideCurr + 1, insideCurr + otherBundle.signatures.length],
        otherRange: [kept.range.start, kept.range.end],
      };
    }
  }
  return null;
}

// Tier 3: partial measure overlap with adjacent active captures in video-time order.
export function findBoundaryOverlap(newCapture, existingCaptures) {
  const curr = measureSignatures(newCapture?.omr);
  if (!curr.signatures.length) return null;
  const active = sortCaptures(
    (existingCaptures || []).filter((c) => c && c.id !== newCapture.id && comparableCapture(c)),
  );
  if (!active.length) return null;

  const combined = sortCaptures([...active, newCapture]);
  const idx = combined.findIndex((c) => c.id === newCapture.id);
  const prev = idx > 0 ? combined[idx - 1] : null;
  const next = idx < combined.length - 1 ? combined[idx + 1] : null;

  let prevOverlap = null;
  if (prev) {
    const prevKept = keptSignatures(prev);
    const currBundle = {
      signatures: curr.signatures,
      tokens: curr.tokens,
      nonEmpty: curr.nonEmpty,
    };
    const k = suffixPrefixOverlap(prevKept, currBundle);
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
    const currBundle = {
      signatures: curr.signatures,
      tokens: curr.tokens,
      nonEmpty: curr.nonEmpty,
    };
    const k = suffixPrefixOverlap(currBundle, nextKept);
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

  if (!prevOverlap && !nextOverlap) return null;
  const primary =
    prevOverlap && nextOverlap
      ? prevOverlap.count >= nextOverlap.count
        ? prevOverlap
        : nextOverlap
      : prevOverlap || nextOverlap;
  return { ...primary, prev: prevOverlap, next: nextOverlap };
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
  const contained = findContainment(newCapture, existingCaptures);
  if (contained) {
    return {
      status: "overlap_pending",
      duplicateOf: null,
      duplicateTime: null,
      overlapInfo: contained,
    };
  }
  return {
    status: "merged",
    duplicateOf: null,
    duplicateTime: null,
    overlapInfo: null,
  };
}

export function reclassifyUnresolved(captures) {
  const list = captures || [];
  let guard = 0;
  let changed = true;
  while (changed && guard++ < list.length + 2) {
    changed = false;
    for (const cap of sortCaptures(list)) {
      if (!cap?.omr) continue;
      if (cap.status !== "duplicate_suspect" && cap.status !== "overlap_pending") continue;
      const verdict = classifyCapture(
        cap,
        list.filter((c) => c.id !== cap.id),
      );
      const sameOverlap = JSON.stringify(verdict.overlapInfo) === JSON.stringify(cap.overlapInfo);
      if (
        verdict.status === cap.status &&
        verdict.duplicateOf === cap.duplicateOf &&
        sameOverlap
      ) {
        continue;
      }
      cap.status = verdict.status;
      cap.duplicateOf = verdict.duplicateOf;
      cap.duplicateTime = verdict.duplicateTime;
      cap.overlapInfo = verdict.overlapInfo;
      changed = true;
    }
  }
  return list;
}

function measureKey(src) {
  if (!src?.captureId || !Number.isInteger(src.originalMeasure)) return null;
  return `${src.captureId}|${src.originalMeasure}`;
}

function maxSerial(ids, prefix) {
  let max = -1;
  for (const id of ids) {
    const m = new RegExp(`^${prefix}(\\d+)$`).exec(String(id || ""));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

export function reconcileEditedScore(edited, merged) {
  if (!edited) return null;
  if (!merged) return null;
  const oldMap = edited.captureSources?.measureMap;
  const newMap = merged.captureSources?.measureMap;
  if (!oldMap || !newMap) return edited;

  const oldByKey = new Map();
  for (const [measure, src] of Object.entries(oldMap)) {
    const key = measureKey(src);
    const n = Number(measure);
    if (key && Number.isInteger(n)) oldByKey.set(key, n);
  }

  const editedEventsByMeasure = new Map();
  for (const ev of edited.events || []) {
    if (!Number.isInteger(ev.measure)) continue;
    if (!editedEventsByMeasure.has(ev.measure)) editedEventsByMeasure.set(ev.measure, []);
    editedEventsByMeasure.get(ev.measure).push(ev);
  }
  const mergedEventsByMeasure = new Map();
  for (const ev of merged.events || []) {
    if (!Number.isInteger(ev.measure)) continue;
    if (!mergedEventsByMeasure.has(ev.measure)) mergedEventsByMeasure.set(ev.measure, []);
    mergedEventsByMeasure.get(ev.measure).push(ev);
  }

  const events = [];
  const fromEdited = [];
  for (let m = 1; m <= merged.measures; m++) {
    const src = newMap[m] || newMap[String(m)];
    const oldMeasure = oldByKey.get(measureKey(src));
    const sourceEvents =
      oldMeasure != null
        ? editedEventsByMeasure.get(oldMeasure) || []
        : mergedEventsByMeasure.get(m) || [];
    for (const ev of sourceEvents) {
      const copy = clone(ev);
      copy.measure = m;
      events.push(copy);
      fromEdited.push(oldMeasure != null);
    }
  }

  let nextNote = Math.max(Number(edited.nextNoteId) || 0, Number(merged.nextNoteId) || 0, 0);
  const usedIds = new Set();
  const idRemap = new Map();
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const oldId = typeof ev.noteId === "string" ? ev.noteId : null;
    const reusable =
      fromEdited[i] &&
      oldId &&
      /^n\d{1,9}$/.test(oldId) &&
      !usedIds.has(oldId);
    const nextId = reusable ? oldId : `n${nextNote++}`;
    if (oldId && !idRemap.has(oldId)) idRemap.set(oldId, nextId);
    ev.noteId = nextId;
    usedIds.add(nextId);
    nextNote = Math.max(nextNote, maxSerial([nextId], "n") + 1);
  }

  const headers = [];
  const lastHeader = new Map();
  const editedHeaders = Array.isArray(edited.headers) ? edited.headers : [];
  const mergedHeaders = Array.isArray(merged.headers) ? merged.headers : [];
  for (let m = 1; m <= merged.measures; m++) {
    const src = newMap[m] || newMap[String(m)];
    const oldMeasure = oldByKey.get(measureKey(src));
    const pool = oldMeasure != null ? editedHeaders : mergedHeaders;
    const at = oldMeasure != null ? oldMeasure : m;
    for (const h of pool) {
      if (h.measure !== at) continue;
      const key = `${h.staff}/${h.type}`;
      if (lastHeader.get(key) === h.value) continue;
      headers.push({ measure: m, staff: h.staff, type: h.type, value: h.value });
      lastHeader.set(key, h.value);
    }
  }

  const reviewedMeasures = [];
  const measureNotes = {};
  for (let m = 1; m <= merged.measures; m++) {
    const src = newMap[m] || newMap[String(m)];
    const oldMeasure = oldByKey.get(measureKey(src));
    if (oldMeasure == null) continue;
    if ((edited.reviewedMeasures || []).includes(oldMeasure)) reviewedMeasures.push(m);
    const note = edited.measureNotes?.[oldMeasure] ?? edited.measureNotes?.[String(oldMeasure)];
    if (typeof note === "string" && note.trim()) measureNotes[m] = note;
  }

  const measureShift = new Map();
  for (const [measure, src] of Object.entries(oldMap)) {
    const key = measureKey(src);
    const oldMeasure = Number(measure);
    if (!key || !Number.isInteger(oldMeasure)) continue;
    for (const [nextMeasure, nextSrc] of Object.entries(newMap)) {
      if (measureKey(nextSrc) === key) {
        measureShift.set(oldMeasure, Number(nextMeasure));
        break;
      }
    }
  }

  const liveIds = new Set(events.map((e) => e.noteId));
  const remapId = (id) => idRemap.get(id) || id;
  const performanceRanges = [];
  for (const range of edited.performanceRanges || []) {
    const start = remapId(range?.start);
    const end = remapId(range?.end);
    if (!liveIds.has(start) || !liveIds.has(end)) continue;
    performanceRanges.push({ ...clone(range), start, end });
  }
  const practiceSessions = [];
  for (const session of edited.practiceSessions || []) {
    const copy = clone(session);
    if (Array.isArray(copy.frames)) {
      copy.frames = copy.frames.map((f) => ({
        ...f,
        noteId: f?.noteId ? remapId(f.noteId) : f?.noteId,
        measure: Number.isInteger(f?.measure) ? measureShift.get(f.measure) ?? f.measure : f?.measure,
      }));
    }
    if (copy.summary && Array.isArray(copy.summary.notes)) {
      copy.summary.notes = copy.summary.notes.map((n) => ({
        ...n,
        noteId: n?.noteId ? remapId(n.noteId) : n?.noteId,
        measure: Number.isInteger(n?.measure) ? measureShift.get(n.measure) ?? n.measure : n?.measure,
      }));
    }
    practiceSessions.push(copy);
  }
  const keepLink = (r) => liveIds.has(remapId(r?.start)) && liveIds.has(remapId(r?.end));
  const notationSlurs = [];
  const seenSlur = new Set();
  for (const r of [...(edited.notationSlurs || []), ...(merged.notationSlurs || [])]) {
    if (!keepLink(r)) continue;
    const start = remapId(r.start);
    const end = remapId(r.end);
    const key = `${start}|${end}`;
    if (seenSlur.has(key)) continue;
    seenSlur.add(key);
    notationSlurs.push({ start, end });
  }
  const beamLinks = [];
  const seenBeam = new Set();
  for (const r of [...(edited.beamLinks || []), ...(merged.beamLinks || [])]) {
    if (!keepLink(r)) continue;
    const start = remapId(r.start);
    const end = remapId(r.end);
    const key = `${start}|${end}`;
    if (seenBeam.has(key)) continue;
    seenBeam.add(key);
    beamLinks.push({ ...clone(r), start, end });
  }

  const result = {
    ...clone(merged),
    events,
    headers,
    measures: merged.measures,
    nextNoteId: nextNote,
    reviewedMeasures,
    reviewed: reviewedMeasures.length === merged.measures,
    measureNotes,
    captureSources: clone(merged.captureSources),
    source: edited.source || merged.source,
  };
  if (notationSlurs.length) result.notationSlurs = notationSlurs;
  else delete result.notationSlurs;
  if (beamLinks.length) result.beamLinks = beamLinks;
  else delete result.beamLinks;
  if (performanceRanges.length) {
    result.performanceRanges = performanceRanges;
    result.nextRangeId = Math.max(
      Number(edited.nextRangeId) || 0,
      ...performanceRanges.map((r) => {
        const m = /^r(\d+)$/.exec(String(r.id || ""));
        return m ? Number(m[1]) + 1 : 0;
      }),
    );
  } else {
    delete result.performanceRanges;
  }
  if (practiceSessions.length) result.practiceSessions = practiceSessions;
  else delete result.practiceSessions;
  return result;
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
