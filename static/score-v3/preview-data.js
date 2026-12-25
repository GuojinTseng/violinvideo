// S0 compatibility viewer. The raw input is retained verbatim; there is no write path.
export const LEGACY_KEY = "xianjian.score.draft.v2";
export const MAX_BYTES = 64 * 1024 * 1024;
const object = x => x !== null && typeof x === "object" && !Array.isArray(x);

export function readPreview(raw) {
  if (typeof raw !== "string" || !raw.length) throw Error("没有可读取的草稿。");
  if (raw.length > MAX_BYTES || new Blob([raw]).size > MAX_BYTES) throw Error("文件超过 64 MB。请保留原文件。");
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw Error("JSON 损坏，原始内容未改变。"); }
  if (!object(parsed)) throw Error("不支持的草稿结构。");
  const wrapped = !("format" in parsed) && object(parsed.data);
  const data = wrapped ? parsed.data : parsed;
  const format = Object.hasOwn(data, "format") ? data.format : null;
  if (Object.hasOwn(data, "schemaVersion") || (Object.hasOwn(data, "format") && format !== "xianjian-score-v2")) {
    return {raw, kind: "unknown", label: "未知或新版格式（仅保留原文件）", measures: 0, events: []};
  }
  if (!Array.isArray(data.events) || data.events.length > 50000 ||
      (data.headers !== undefined && !Array.isArray(data.headers))) throw Error("不支持的事件或表头结构。");
  let measures = data.measures ?? 1;
  if (!Number.isInteger(measures) || measures < 1 || measures > 9999) throw Error("小节数无效。");
  const bars = new Map();
  for (const event of data.events) {
    if (!object(event) || !Number.isInteger(event.measure) || event.measure < 1 || event.measure > 9999) {
      throw Error("事件的小节位置无效；未修改原稿。");
    }
    measures = Math.max(measures, event.measure);
    if (!bars.has(event.measure)) bars.set(event.measure, []);
    bars.get(event.measure).push(event);
  }
  const measure = wrapped && Number.isInteger(parsed.measure) ? Math.max(1, Math.min(measures, parsed.measure)) : 1;
  return {raw, kind: wrapped ? "autosave" : format ? "v2" : "candidate",
    label: wrapped ? "V2 自动保存稿" : format ? "V2 校对稿" : "旧识别候选",
    measures, measure, events: data.events, bars};
}
export function readLegacy(storage) {
  // Only this method accesses the old storage. Never call setItem/removeItem.
  return readPreview(storage.getItem(LEGACY_KEY));
}
export function previewBar(view, measure) {
  if (!Number.isInteger(measure) || measure < 1 || measure > view.measures) return [];
  return (view.bars?.get(measure) ?? []).map(event => ({
    id: event.noteId ?? "—", staff: event.staff ?? "—", voice: event.voice ?? "—",
    pitch: event.spelling ?? event.token ?? event.midi ?? "—",
    onset: event.onsetFraction ?? event.onset ?? "—",
    duration: event.durationFraction ?? event.duration ?? "—"
  }));
}
