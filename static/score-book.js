import { reconcileEditedScore } from "./score-capture-core.js";

const DRAFT = "xianjian.score.draft.v2";
const PENDING = ["pending", "recognizing", "duplicate_suspect", "overlap_pending"];

const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

async function readJson(res, fallback) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw Error(data.error || fallback || `请求失败（${res.status}）`);
  return data;
}

export async function listScoreBook() {
  return readJson(await fetch("/score-book"), "无法读取乐谱册");
}

export async function getImportedScore(id) {
  return readJson(await fetch(`/score-book/imported/${id}`), "无法打开乐谱");
}

export async function createImportedScore({ title, score, measure }) {
  return readJson(
    await fetch("/score-book/imported", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, score, measure }),
    }),
    "无法写入乐谱册",
  );
}

export async function saveImportedScore(id, { revision, title, score, measure }) {
  const data = await readJson(
    await fetch(`/score-book/imported/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision, title, score, measure }),
    }),
    "无法保存乐谱册",
  );
  if (data.conflict) {
    const err = Error(data.error || "乐谱已被更新，请从乐谱册重新打开");
    err.conflict = true;
    throw err;
  }
  return data;
}

export async function deleteImportedScore(id) {
  return readJson(
    await fetch(`/score-book/imported/${id}/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
    "无法删除乐谱",
  );
}

export async function saveStandaloneScore({ id, revision, title, score, measure }) {
  if (id) return saveImportedScore(id, { revision, title, score, measure });
  return createImportedScore({ title, score, measure });
}

export async function migrateLocalDraft() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(DRAFT) || "null");
  } catch {
    return null;
  }
  if (!saved?.data || saved.bookId) return saved?.bookId || null;
  try {
    const created = await createImportedScore({
      score: saved.data,
      measure: saved.measure || 1,
    });
    localStorage.setItem(
      DRAFT,
      JSON.stringify({ ...saved, bookId: created.id, revision: created.revision }),
    );
    return created.id;
  } catch {
    return null;
  }
}

function unresolvedCount(captures) {
  return (captures || []).filter((c) => PENDING.includes(c.status)).length;
}

function fmtTime(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export async function openCourseScoreFromBook(lessonId, mode, { openScore, onJumpVideo, onSaved }) {
  const res = await fetch(`/course-score/${lessonId}`);
  if (!res.ok) throw Error(`加载课程乐谱失败 (${res.status})`);
  const data = await res.json();
  const captures = Array.isArray(data.captures) ? data.captures : [];
  const activeScore = data.editedScore || data.mergedScore;
  if (!activeScore) throw Error("本课还没有可校对的已合并乐谱");
  if (unresolvedCount(captures)) throw Error("还有未完成识别或待确认的片段，处理完再校对");
  let revision = Number.isInteger(data.revision) ? data.revision : 0;
  openScore(mode, {
    lessonId,
    data: activeScore,
    initialMeasure: 1,
    onJumpVideo,
    onSave: async (exported) => {
      const latestRes = await fetch(`/course-score/${lessonId}`);
      if (!latestRes.ok) throw Error(`加载课程乐谱失败 (${latestRes.status})`);
      const latest = await latestRes.json();
      const saveRes = await fetch(`/course-score/${lessonId}/state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision: latest.revision ?? revision,
          captures: latest.captures || [],
          mergedScore: latest.mergedScore,
          editedScore: reconcileEditedScore(exported, latest.mergedScore) || exported,
          editedAt: Date.now(),
        }),
      });
      if (!saveRes.ok) throw Error(`保存课程乐谱失败 (${saveRes.status})`);
      const saved = await saveRes.json();
      if (saved.error) throw Error(saved.error);
      revision = saved.revision ?? revision + 1;
      onSaved?.(lessonId);
    },
  });
}

export async function openImportedScoreFromBook(id, mode, openScore) {
  const record = await getImportedScore(id);
  let revision = record.revision || 0;
  openScore(mode, {
    bookId: record.id,
    title: record.title,
    revision: record.revision || 0,
    data: record.score,
    initialMeasure: record.measure || 1,
    onSave: async (exported, measure) => {
      const saved = await saveImportedScore(record.id, {
        revision,
        title: record.title,
        score: exported,
        measure,
      });
      revision = saved.revision;
    },
  });
}

export async function renderScoreBook(page, { icon, icons, library, onOpenImported, onOpenCourse, onOpenLesson, onRecognize, onToast }) {
  page.innerHTML = `<div class="line top"><h2>乐谱册　<small id="score-book-count"></small></h2><div class="push"></div><button class="border" id="score-book-recognize">${icon("file-music")}识别新乐谱</button></div>
    <div class="score-book-toolbar">${`<label class="search">${icon("search")}<input type="search" id="score-book-query" placeholder="搜索曲名、课号或来源"></label>`}
    <div class="filters" id="score-book-filters">${["全部", "导入", "课程"].map((s, i) => `<button class="${i ? "" : "on"}" data-book-filter="${s}">${s}</button>`).join("")}</div></div>
    <div class="grid score-book-grid" id="score-book-grid"></div>`;
  icons?.();
  const grid = page.querySelector("#score-book-grid");
  const count = page.querySelector("#score-book-count");
  let items = [];
  let filter = "全部";
  let query = "";

  const draw = () => {
    const q = query.trim().toLowerCase();
    const list = items.filter((item) => {
      if (filter === "导入" && item.kind !== "imported") return false;
      if (filter === "课程" && item.kind !== "course") return false;
      if (!q) return true;
      const lesson = item.lessonId ? library?.[item.lessonId - 1] : null;
      const hay = [item.title, item.source, item.lessonId, lesson?.title, lesson?.name].join(" ").toLowerCase();
      return hay.includes(q);
    });
    count.textContent = `${list.length} 份`;
    if (!list.length) {
      grid.innerHTML = `<div class="empty">${items.length ? "没有符合条件的乐谱" : "还没有乐谱。可识别新谱，或在课程里采集乐谱。"}</div>`;
      return;
    }
    grid.innerHTML = list
      .map((item) => {
        const kind = item.kind === "course" ? `第 ${String(item.lessonId).padStart(3, "0")} 课` : "导入乐谱";
        const meta = [
          item.measures ? `${item.measures} 小节` : "尚无合并谱",
          item.kind === "course" ? `${item.captureCount || 0} 段采集` : item.reviewed ? `已确认 ${item.reviewed}` : "",
          item.pending ? `${item.pending} 项待处理` : "",
          fmtTime(item.updatedAt),
        ]
          .filter(Boolean)
          .join(" · ");
        const ready = item.ready ? "" : "disabled";
        const title = item.kind === "course" ? library?.[item.lessonId - 1]?.title || item.title : item.title;
        return `<article class="row score-book-card" data-kind="${esc(item.kind)}">
          <small>${esc(kind)}</small>
          <b>${esc(title)}</b>
          <span class="score-book-meta">${esc(meta)}</span>
          <div class="score-book-actions">
            <button type="button" class="primary" data-book-open="${esc(item.id)}" data-book-mode="correction" ${ready}>校对</button>
            <button type="button" class="border" data-book-open="${esc(item.id)}" data-book-mode="practice" ${ready}>练习</button>
            ${
              item.kind === "course"
                ? `<button type="button" class="border" data-book-lesson="${item.lessonId}">回到课程</button>`
                : `<button type="button" class="border" data-book-delete="${esc(item.id)}">删除</button>`
            }
          </div>
        </article>`;
      })
      .join("");
  };

  const reload = async () => {
    try {
      const data = await listScoreBook();
      items = Array.isArray(data.items) ? data.items : [];
      draw();
    } catch (err) {
      grid.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    }
  };

  page.querySelector("#score-book-recognize").onclick = () => onRecognize?.();
  page.querySelector("#score-book-query").oninput = (e) => {
    query = e.target.value;
    draw();
  };
  page.querySelector("#score-book-filters").onclick = (e) => {
    const btn = e.target.closest("[data-book-filter]");
    if (!btn) return;
    filter = btn.dataset.bookFilter;
    page.querySelectorAll("[data-book-filter]").forEach((x) => x.classList.toggle("on", x === btn));
    draw();
  };
  grid.onclick = async (e) => {
    const openBtn = e.target.closest("[data-book-open]");
    if (openBtn) {
      const id = openBtn.dataset.bookOpen;
      const mode = openBtn.dataset.bookMode;
      try {
        if (id.startsWith("course:")) await onOpenCourse?.(Number(id.slice(7)), mode);
        else await onOpenImported?.(id, mode);
      } catch (err) {
        onToast?.(err.message);
      }
      return;
    }
    const lessonBtn = e.target.closest("[data-book-lesson]");
    if (lessonBtn) {
      onOpenLesson?.(Number(lessonBtn.dataset.bookLesson));
      return;
    }
    const delBtn = e.target.closest("[data-book-delete]");
    if (!delBtn) return;
    if (!confirm("从乐谱册删除这份导入乐谱？课程乐谱不受影响。")) return;
    try {
      await deleteImportedScore(delBtn.dataset.bookDelete);
      onToast?.("已删除导入乐谱");
      await reload();
    } catch (err) {
      onToast?.(err.message);
    }
  };

  await migrateLocalDraft();
  await reload();
}
