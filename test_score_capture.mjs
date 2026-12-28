import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  normalizeCrop,
  videoContentRect,
  cropToVideoPixels,
  cropForLesson,
  sortCaptures,
  findExactImageDuplicate,
  classifyCapture,
  mergeCapturesToScore,
  reclassifyUnresolved,
  reconcileEditedScore,
} from "./static/score-capture-core.js";
import { ScoreEditor } from "./static/score-editor.js";
import { migrateLegacy } from "./static/score-v3/adapters/legacy-migration.js";
import { readCourseSources } from "./static/score-v3/ui/course-source.js";

function makeOmr(measureNotes, headers = null) {
  const events = [];
  measureNotes.forEach((notes, idx) => {
    const m = idx + 1;
    notes.forEach(([midi, onset = 0, duration = 1, extra = {}]) => {
      events.push({
        measure: m,
        staff: 1,
        voice: "1",
        midi,
        onset,
        duration,
        grace: false,
        tieOpen: false,
        tieClose: false,
        ...extra,
      });
    });
  });
  return {
    events,
    measures: measureNotes.length,
    staves: 1,
    headers: headers ?? [
      { measure: 1, staff: 1, type: "clef", value: "G2" },
      { measure: 1, staff: 1, type: "key", value: "k[f#]" },
      { measure: 1, staff: 1, type: "meter", value: "M4/4" },
    ],
    warnings: [],
    model: "page-omr",
  };
}

test("crop normalization, object-fit contain rect, and pixel conversion", () => {
  const crop = normalizeCrop({ x: -0.1, y: 0.6, w: 0.95, h: 0.5 });
  assert.deepEqual(crop, { x: 0, y: 0.6, w: 0.95, h: 0.4 });

  // 16:9 video inside 1000x800 box -> pillar/letterboxed vertically
  const rect = videoContentRect(1920, 1080, 1000, 800);
  assert.equal(rect.left, 0);
  assert.equal(rect.width, 1000);
  assert.ok(Math.abs(rect.height - 562.5) < 0.01);
  assert.ok(Math.abs(rect.top - 118.75) < 0.01);

  const px = cropToVideoPixels({ x: 0.1, y: 0.5, w: 0.8, h: 0.25 }, 1920, 1080);
  assert.deepEqual(px, { sx: 192, sy: 540, sw: 1536, sh: 270 });
});

test("out-of-order course captures retain screenshot and video sources in a V3 copy", async () => {
  const c1 = { id: "c1", videoTime: 342, createdAt: 1, status: "merged", imageHash: "a".repeat(64), omr: makeOmr([[[72, 0, 1]]]) };
  const c2 = { id: "c2", videoTime: 84, createdAt: 2, status: "merged", imageHash: "b".repeat(64), omr: makeOmr([[[69, 0, 1]], [[71, 0, 1]]]) };
  const c3 = { id: "c3", videoTime: 196, createdAt: 3, status: "merged", imageHash: "c".repeat(64), omr: makeOmr([[[74, 0, 1]]]) };

  const ordered = sortCaptures([c1, c2, c3]);
  assert.deepEqual(ordered.map((c) => c.id), ["c2", "c3", "c1"]);

  const merged = mergeCapturesToScore([c1, c2, c3], { lessonId: 19, lessonTitle: "右手运弓" });
  assert.equal(merged.measures, 4);
  assert.deepEqual(merged.events.map((e) => [e.measure, e.midi]), [
    [1, 69],
    [2, 71],
    [3, 74],
    [4, 72],
  ]);
  // Bidirectional lookup: every measure maps to its capture's videoTime
  assert.equal(merged.captureSources.measureMap[1].videoTime, 84);
  assert.equal(merged.captureSources.measureMap[2].videoTime, 84);
  assert.equal(merged.captureSources.measureMap[3].videoTime, 196);
  assert.equal(merged.captureSources.measureMap[4].videoTime, 342);
  const schema = JSON.parse(fs.readFileSync("./docs/score-v3/document.schema.json", "utf8"));
  merged.captureSources.measureMap[4].imageUrl = "https://example.invalid/untrusted.png";
  const copy = await migrateLegacy(JSON.stringify(merged), schema);
  assert.equal(copy.status, "ready");
  const {lessonId, byMeasure} = readCourseSources(copy.document, copy.assets);
  assert.equal(lessonId, 19);
  const order = copy.document.score.measureOrder;
  assert.deepEqual(order.map(id=>byMeasure.get(id).time), [84,84,196,342]);
  assert.deepEqual(byMeasure.get(order[3]), {
    originalMeasure:1,time:342,image:"/course-score/19/image/"+"a".repeat(64)+".png",video:"/video/19"
  });
  assert.equal(byMeasure.get("new-measure"),undefined);
});

test("three-tier deduplication: exact hash skip, identical score suspect, partial measure overlap", () => {
  const h1 = "1".repeat(64);
  const existing = [
    {
      id: "capA",
      videoTime: 84,
      createdAt: 1,
      status: "merged",
      imageHash: h1,
      omr: makeOmr([
        [[67, 0, 1], [69, 1, 1]],
        [[71, 0, 2]],
        [[72, 0, 1], [74, 1, 1]],
      ]),
    },
  ];

  // Tier 1: exact same screenshot hash
  assert.equal(findExactImageDuplicate(existing, h1)?.id, "capA");
  assert.equal(findExactImageDuplicate(existing, "2".repeat(64)), null);

  // Tier 2: different screenshot hash, identical score -> suspect, never auto-deleted
  const sameScore = {
    id: "capB",
    videoTime: 120,
    createdAt: 2,
    imageHash: "2".repeat(64),
    omr: makeOmr([
      [[67, 0, 1], [69, 1, 1]],
      [[71, 0, 2]],
      [[72, 0, 1], [74, 1, 1]],
    ]),
  };
  const v2 = classifyCapture(sameScore, existing);
  assert.equal(v2.status, "duplicate_suspect");
  assert.equal(v2.duplicateOf, "capA");

  // Tier 3: partial overlap (last 2 measures of capA == first 2 measures of capC)
  const partialOverlap = {
    id: "capC",
    videoTime: 196,
    createdAt: 3,
    imageHash: "3".repeat(64),
    omr: makeOmr([
      [[71, 0, 2]],
      [[72, 0, 1], [74, 1, 1]],
      [[76, 0, 4]],
    ]),
  };
  const v3 = classifyCapture(partialOverlap, existing);
  assert.equal(v3.status, "overlap_pending");
  assert.equal(v3.overlapInfo.direction, "prev");
  assert.equal(v3.overlapInfo.count, 2);
  assert.deepEqual(v3.overlapInfo.currRange, [1, 2]);

  // Merging with trimStart=2 splices seamlessly and keeps header integrity
  const merged = mergeCapturesToScore(
    [existing[0], { ...partialOverlap, status: "merged", trimStart: 2 }],
    { lessonId: 19 },
  );
  assert.equal(merged.measures, 4);
  assert.deepEqual(merged.events.map((e) => [e.measure, e.midi]), [
    [1, 67],
    [1, 69],
    [2, 71],
    [3, 72],
    [3, 74],
    [4, 76],
  ]);
  assert.equal(merged.captureSources.measureMap[4].originalMeasure, 3);
  assert.equal(merged.captureSources.measureMap[4].videoTime, 196);
});

test("merged course score loads cleanly in ScoreEditor and migrates cleanly to V3", async () => {
  const cap1 = {
    id: "c1",
    videoTime: 60,
    createdAt: 1,
    status: "merged",
    imageHash: "a".repeat(64),
    omr: makeOmr([
      [[69, 0, 1, { chordId: "c0" }], [76, 0, 1, { chordId: "c0" }]],
      [[71, 0, 2]],
    ]),
  };
  const cap2 = {
    id: "c2",
    videoTime: 180,
    createdAt: 2,
    status: "merged",
    imageHash: "b".repeat(64),
    omr: makeOmr(
      [
        [[72, 0, 1, { chordId: "c0" }], [79, 0, 1, { chordId: "c0" }]],
      ],
      [
        { measure: 1, staff: 1, type: "clef", value: "G2" },
        { measure: 1, staff: 1, type: "key", value: "k[f#c#]" },
        { measure: 1, staff: 1, type: "meter", value: "M3/4" },
      ],
    ),
  };

  const merged = mergeCapturesToScore([cap1, cap2], { lessonId: 42, lessonTitle: "换弦" });
  const editor = new ScoreEditor(merged);
  assert.equal(editor.measures, 3);
  assert.equal(editor.notes.length, 5);
  // Chord IDs from separate captures must not collide
  const chords = new Set(editor.notes.filter((n) => n.chordId).map((n) => n.chordId));
  assert.equal(chords.size, 2);
  // Key/meter change at measure 3 is preserved while redundant G2 clef is deduplicated
  assert.equal(editor.header(3, 1, "key"), "k[f#c#]");
  assert.equal(editor.header(3, 1, "meter"), "M3/4");
  assert.equal(editor.header(3, 1, "clef"), "G2");
  // Export preserves captureSources
  const exported = editor.export();
  assert.equal(exported.captureSources.measureMap[3].videoTime, 180);

  // Also verify compatibility with V3 migration
  const schema = JSON.parse(fs.readFileSync("./docs/score-v3/document.schema.json", "utf8"));
  const v3 = await migrateLegacy(JSON.stringify(exported), schema);
  assert.equal(v3.status, "ready", JSON.stringify(v3.diagnostics));
  assert.equal(v3.document.score.measureOrder.length, 3);
});

test("fuzzy page match, one-bar overlap, full suffix containment, pending neighbors, dual overlap", () => {
  const page = (id, time, notes) => ({
    id,
    videoTime: time,
    createdAt: time,
    status: "merged",
    imageHash: id.padEnd(64, "0"),
    omr: makeOmr(notes),
  });

  const original = page("capA", 84, [
    [[67, 0, 1], [69, 1, 1], [71, 2, 1]],
    [[72, 0, 1], [74, 1, 1], [76, 2, 1]],
    [[65, 0, 1], [67, 1, 1], [69, 2, 1]],
  ]);
  const jitter = {
    ...page("capJ", 90, [
      [[67, 0, 1], [69, 1, 1], [71, 2, 1]],
      [[72, 0, 1], [74, 1, 1], [76, 2, 1]],
      [[66, 0, 1], [67, 1, 1], [69, 2, 1]],
    ]),
    status: undefined,
  };
  const jitterVerdict = classifyCapture(jitter, [original]);
  assert.equal(jitterVerdict.status, "duplicate_suspect");

  const oneBar = {
    id: "cap1",
    videoTime: 120,
    createdAt: 2,
    imageHash: "1".repeat(64),
    omr: makeOmr([
      [[65, 0, 1], [67, 1, 1], [69, 2, 1]],
      [[71, 0, 4]],
    ]),
  };
  const oneBarVerdict = classifyCapture(oneBar, [original]);
  assert.equal(oneBarVerdict.status, "overlap_pending");
  assert.equal(oneBarVerdict.overlapInfo.count, 1);

  const five = page("cap5", 40, [
    [[60, 0, 1], [62, 1, 1], [64, 2, 1]],
    [[65, 0, 1], [67, 1, 1], [69, 2, 1]],
    [[71, 0, 1], [72, 1, 1], [74, 2, 1]],
    [[76, 0, 1], [77, 1, 1], [79, 2, 1]],
    [[81, 0, 1], [83, 1, 1], [84, 2, 1]],
  ]);
  const lastThree = {
    id: "cap3",
    videoTime: 80,
    createdAt: 3,
    imageHash: "3".repeat(64),
    omr: makeOmr([
      [[71, 0, 1], [72, 1, 1], [74, 2, 1]],
      [[76, 0, 1], [77, 1, 1], [79, 2, 1]],
      [[81, 0, 1], [83, 1, 1], [84, 2, 1]],
    ]),
  };
  const contain = classifyCapture(lastThree, [five]);
  assert.equal(contain.status, "overlap_pending");
  assert.equal(contain.overlapInfo.count, 3);

  const p1 = page("p1", 10, [
    [[60, 0, 1], [62, 1, 1], [64, 2, 1]],
    [[65, 0, 1], [67, 1, 1], [69, 2, 1]],
  ]);
  const p2 = {
    id: "p2",
    videoTime: 20,
    createdAt: 2,
    status: "overlap_pending",
    imageHash: "p2".padEnd(64, "0"),
    omr: makeOmr([
      [[65, 0, 1], [67, 1, 1], [69, 2, 1]],
      [[71, 0, 1], [72, 1, 1], [74, 2, 1]],
    ]),
  };
  const p3 = {
    id: "p3",
    videoTime: 30,
    createdAt: 3,
    imageHash: "p3".padEnd(64, "0"),
    omr: makeOmr([
      [[71, 0, 1], [72, 1, 1], [74, 2, 1]],
      [[76, 0, 4]],
    ]),
  };
  const pendingNeighbor = classifyCapture(p3, [p1, p2]);
  assert.equal(pendingNeighbor.status, "overlap_pending");
  assert.equal(pendingNeighbor.overlapInfo.otherId, "p2");

  const left = page("left", 10, [
    [[60, 0, 1], [62, 1, 1], [64, 2, 1]],
    [[65, 0, 1], [67, 1, 1], [69, 2, 1]],
  ]);
  const right = page("right", 30, [
    [[76, 0, 1], [77, 1, 1], [79, 2, 1]],
    [[81, 0, 1], [83, 1, 1], [84, 2, 1]],
  ]);
  const middle = {
    id: "mid",
    videoTime: 20,
    createdAt: 2,
    imageHash: "m".repeat(64),
    omr: makeOmr([
      [[65, 0, 1], [67, 1, 1], [69, 2, 1]],
      [[71, 0, 4]],
      [[76, 0, 1], [77, 1, 1], [79, 2, 1]],
    ]),
  };
  const dual = classifyCapture(middle, [left, right]);
  assert.equal(dual.status, "overlap_pending");
  assert.equal(dual.overlapInfo.prev.count, 1);
  assert.equal(dual.overlapInfo.next.count, 1);

  p2.status = "merged";
  p2.trimStart = 1;
  const afterResolve = reclassifyUnresolved([p1, p2, { ...p3, status: "overlap_pending", overlapInfo: pendingNeighbor.overlapInfo }]);
  const p3After = afterResolve.find((c) => c.id === "p3");
  assert.equal(p3After.status, "overlap_pending");
});

test("reconcileEditedScore keeps proofread measures and inserts newly merged captures", () => {
  const cap1 = {
    id: "c1",
    videoTime: 60,
    createdAt: 1,
    status: "merged",
    imageHash: "a".repeat(64),
    omr: makeOmr([[[69, 0, 1]], [[71, 0, 1]]]),
  };
  const first = mergeCapturesToScore([cap1], { lessonId: 7 });
  const edited = {
    ...first,
    events: first.events.map((e) => (e.measure === 1 ? { ...e, midi: 70 } : e)),
    reviewedMeasures: [1],
    measureNotes: { 1: "注意空弦" },
  };
  const cap2 = {
    id: "c2",
    videoTime: 180,
    createdAt: 2,
    status: "merged",
    imageHash: "b".repeat(64),
    omr: makeOmr([[[72, 0, 1]]]),
  };
  const merged = mergeCapturesToScore([cap1, cap2], { lessonId: 7 });
  const startId = first.events[0].noteId;
  const endId = first.events[first.events.length - 1].noteId;
  edited.performanceRanges = [{ id: "r0", type: "phrase", start: startId, end: endId, label: "A段" }];
  edited.nextRangeId = 1;
  const reconciled = reconcileEditedScore(edited, merged);
  assert.equal(reconciled.measures, 3);
  assert.equal(reconciled.events.find((e) => e.measure === 1).midi, 70);
  assert.equal(reconciled.events.find((e) => e.measure === 3).midi, 72);
  assert.deepEqual(reconciled.reviewedMeasures, [1]);
  assert.equal(reconciled.measureNotes[1], "注意空弦");
  assert.equal(reconciled.captureSources.measureMap[3].captureId, "c2");
  assert.equal(reconciled.performanceRanges.length, 1);
  assert.equal(reconciled.performanceRanges[0].start, startId);
  assert.equal(reconciled.performanceRanges[0].end, endId);
  assert.equal(reconciled.performanceRanges[0].label, "A段");
});

test("crop is reused only within the same lesson captures", () => {
  const lessonCrop = { x: 0.04, y: 0.62, w: 0.92, h: 0.34 };
  const otherLessonCrop = { x: 0.515, y: 0.01, w: 0.48, h: 0.985 };
  assert.deepEqual(cropForLesson(lessonCrop, []), normalizeCrop(lessonCrop));
  assert.deepEqual(
    cropForLesson(null, [
      { id: "a", videoTime: 10, crop: lessonCrop },
      { id: "b", videoTime: 20, crop: lessonCrop },
    ]),
    normalizeCrop(lessonCrop),
  );
  assert.equal(cropForLesson(null, []), null);
  assert.notDeepEqual(normalizeCrop(lessonCrop), normalizeCrop(otherLessonCrop));
});

test("interior containment is pending confirmation, not auto-merged", () => {
  const full = {
    id: "full",
    videoTime: 10,
    createdAt: 1,
    status: "merged",
    imageHash: "f".repeat(64),
    omr: makeOmr([
      [[60, 0, 1], [62, 1, 1], [64, 2, 1]],
      [[65, 0, 1], [67, 1, 1], [69, 2, 1]],
      [[71, 0, 1], [72, 1, 1], [74, 2, 1]],
      [[76, 0, 1], [77, 1, 1], [79, 2, 1]],
      [[81, 0, 1], [83, 1, 1], [84, 2, 1]],
    ]),
  };
  const middle = {
    id: "mid",
    videoTime: 20,
    createdAt: 2,
    imageHash: "m".repeat(64),
    omr: makeOmr([
      [[65, 0, 1], [67, 1, 1], [69, 2, 1]],
      [[71, 0, 1], [72, 1, 1], [74, 2, 1]],
      [[76, 0, 1], [77, 1, 1], [79, 2, 1]],
    ]),
  };
  const verdict = classifyCapture(middle, [full]);
  assert.equal(verdict.status, "overlap_pending");
  assert.equal(verdict.overlapInfo.kind, "containment");
  assert.equal(verdict.overlapInfo.direction, "contained");
  assert.deepEqual(verdict.overlapInfo.otherRange, [2, 4]);
});
