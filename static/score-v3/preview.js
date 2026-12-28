import {readPreview, LEGACY_KEY, previewBar, MAX_BYTES} from "./preview-data.js";
const $ = id => document.getElementById(id);
let view, measure = 1, request = 0, backupRaw = null;
function render() {
  $("measure").value = measure;
  $("measure").max = view.measures;
  $("prev").disabled = measure <= 1;
  $("next").disabled = measure >= view.measures;
  $("total").textContent = "/ " + view.measures;
  const rows = previewBar(view, measure).map(row => {
    const tr = document.createElement("tr");
    for (const value of Object.values(row)) {
      const td = document.createElement("td");
      td.textContent = typeof value === "object" ? "—" : String(value);
      tr.append(td);
    }
    return tr;
  });
  $("rows").replaceChildren(...rows);
  $("empty").hidden = !!rows.length;
}
function show(next, source) {
  view = next; measure = next.measure ?? 1;
  $("backup").disabled = false;
  $("content").hidden = !next.measures;
  $("status").textContent = source + " · " + next.label + (next.measures ? " · " + next.measures + " 小节 · " + next.events.length + " 个候选事件" : " · 不尝试降级解析。");
  if (next.measures) render();
}
function fail(error) {
  view = undefined; $("content").hidden = true;
  $("backup").disabled = backupRaw === null;
  $("status").textContent = error.message;
}
$("legacy").onclick = () => {
  ++request; backupRaw = null;
  try { backupRaw = localStorage.getItem(LEGACY_KEY); show(readPreview(backupRaw), "来源：本浏览器 " + location.origin + " 的旧草稿"); } catch (error) { fail(error); }
};
$("file").onchange = async () => {
  const f = $("file").files[0], ticket = ++request;
  if (!f) return;
  backupRaw = null; $("backup").disabled = true;
  try {
    if (f.size > MAX_BYTES) throw Error("文件超过 64 MB。请保留原文件。");
    const bytes = await f.arrayBuffer();
    if (ticket !== request) return;
    backupRaw = bytes; show(readPreview(new TextDecoder("utf-8", {fatal:true}).decode(bytes)), "来源：所选文件 " + f.name);
  } catch (error) { if (ticket === request) fail(error); }
  finally { if (ticket === request) $("file").value = ""; }
};
function go(value) {
  if (!view?.measures || !Number.isInteger(value)) return;
  measure = Math.min(view.measures, Math.max(1, value)); render();
}
$("prev").onclick = () => go(measure - 1);
$("next").onclick = () => go(measure + 1);
$("measure").onchange = () => go($("measure").valueAsNumber);
$("backup").onclick = () => {
  if (backupRaw === null) return;
  const url = URL.createObjectURL(new Blob([backupRaw], {type:"application/json"}));
  const a = document.createElement("a"); a.href = url; a.download = "score-original-backup.json"; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
};
