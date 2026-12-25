import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  normalizeCrop,
  videoContentRect,
  cropToVideoPixels,
  sortCaptures,
  findExactImageDuplicate,
  classifyCapture,
  mergeCapturesToScore,
} from "./static/score-capture-core.js";
import { ScoreEditor } from "./static/score-editor.js";
import { migrateLegacy } from "./static/score-v3/adapters/legacy-migration.js";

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

test("out-of-order captures sort by videoTime and preserve internal measure order", () => {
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
