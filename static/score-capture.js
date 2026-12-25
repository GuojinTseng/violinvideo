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
} from "./score-capture-core.js";

const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const pad = (n) => String(n).padStart(2, "0");
const fmt = (t) => {
  const sec = Math.max(0, Number(t) || 0);
  return [
    ...(sec >= 3600 ? [Math.floor(sec / 3600)] : []),
    Math.floor(sec / 60) % 60,
    Math.floor(sec % 60),
  ]
    .map(pad)
    .join(":");
};

function uid() {
  return "cap_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

const STATUS_LABELS = {
  pending: "排队识别",
  recognizing: "后台识别中…",
  merged: "已合并",
  duplicate_suspect: "疑似重复",
  overlap_pending: "部分重叠",
  error: "识别失败",
};

export function createCourseScoreController({
  video,
  player,
  getLesson,
  getCrop,
  setCrop,
  onJumpVideo,
  onToast,
  onOpenScore,
  onRefresh,
  onPrepareCapture,
}) {
  const cache = new Map();
  const queue = [];
  let working = false;
  let activeCropCleanup = null;
  let persistChain = Promise.resolve();

  async function loadLessonState(lessonId, force = false) {
    if (!lessonId) return null;
    if (!force && cache.has(lessonId)) return cache.get(lessonId);
    const res = await fetch(`/course-score/${lessonId}`);
    if (!res.ok) throw Error(`加载课程乐谱失败 (${res.status})`);
    const data = await res.json();
    data.captures = Array.isArray(data.captures) ? data.captures : [];
    if (!Number.isInteger(data.revision) || data.revision < 0) data.revision = 0;
    cache.set(lessonId, data);
    const lessonTitle = currentLessonInfo()?.title || "";
    for (const c of data.captures) {
      if ((c.status === "recognizing" || c.status === "pending") && !queue.some((q) => q.captureId === c.id)) {
        c.status = "pending";
        c.error = null;
        enqueueRecognition(lessonId, lessonTitle, c.id);
      }
    }
    return data;
  }

  function currentLessonInfo() {
    return getLesson?.() || null;
  }

  function stripStoredOmr(omr) {
    if (!omr || typeof omr !== "object") return omr;
    const copy = { ...omr };
    delete copy.preview;
    delete copy.kern;
    delete copy.originalKern;
    return copy;
  }

  async function persistLessonNow(lessonId) {
    const data = cache.get(lessonId);
    if (!data) return;
    const res = await fetch(`/course-score/${lessonId}/state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        revision: data.revision ?? 0,
        captures: data.captures,
        mergedScore: data.mergedScore,
        editedScore: data.editedScore,
        editedAt: data.editedAt,
      }),
    });
    if (!res.ok) throw Error(`保存课程乐谱失败 (${res.status})`);
    const saved = await res.json();
    if (saved.error) {
      const err = Error(saved.error);
      err.conflict = !!saved.conflict;
      throw err;
    }
    data.updatedAt = saved.updatedAt;
    if (Number.isInteger(saved.revision)) data.revision = saved.revision;
  }

  function persistLesson(lessonId) {
    const run = persistChain.then(() => persistLessonNow(lessonId), () => persistLessonNow(lessonId));
    persistChain = run.catch(() => {});
    return run;
  }

  function rebuildMerged(lessonId, lessonTitle = "") {
    const data = cache.get(lessonId);
    if (!data) return;
    data.captures = sortCaptures(data.captures);
    reclassifyUnresolved(data.captures);
    data.mergedScore = mergeCapturesToScore(data.captures, { lessonId, lessonTitle });
    if (data.editedScore) {
      data.editedScore = reconcileEditedScore(data.editedScore, data.mergedScore);
      if (!data.editedScore) data.editedAt = null;
    }
  }

  function unresolvedCount(captures) {
    return (captures || []).filter((c) =>
      ["pending", "recognizing", "duplicate_suspect", "overlap_pending"].includes(c.status),
    ).length;
  }

  function notifyRefresh() {
    onRefresh?.();
  }

  async function processQueue() {
    if (working) return;
    working = true;
    try {
      while (queue.length) {
        const job = queue.shift();
        const data = await loadLessonState(job.lessonId);
        const cap = data?.captures.find((c) => c.id === job.captureId);
        if (!cap) continue;
        cap.status = "recognizing";
        cap.error = null;
        notifyRefresh();
        try {
          const res = await fetch(`/course-score/${job.lessonId}/recognize`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ imageHash: cap.imageHash }),
          });
          const omr = await res.json();
          if (!res.ok || omr.error) throw Error(omr.error || `识别失败 (${res.status})`);
          cap.omr = stripStoredOmr(omr);
          cap.error = null;
          const others = data.captures.filter((c) => c.id !== cap.id);
          const verdict = classifyCapture(cap, others);
          cap.status = verdict.status;
          cap.duplicateOf = verdict.duplicateOf;
          cap.duplicateTime = verdict.duplicateTime;
          cap.overlapInfo = verdict.overlapInfo;
          cap.trimStart = 0;
          cap.trimEnd = 0;
          rebuildMerged(job.lessonId, job.lessonTitle);
          if (cap.status === "merged") {
            onToast?.(`片段 ${fmt(cap.videoTime)} 已识别并合并`);
          } else if (cap.status === "duplicate_suspect") {
            onToast?.(`片段 ${fmt(cap.videoTime)} 疑似与 ${fmt(cap.duplicateTime)} 重复，请确认`);
          } else if (cap.status === "overlap_pending") {
            onToast?.(`片段 ${fmt(cap.videoTime)} 存在 ${cap.overlapInfo.count} 小节重叠，请确认`);
          }
          await persistLesson(job.lessonId);
        } catch (err) {
          if (cap.omr) {
            onToast?.(`片段 ${fmt(cap.videoTime)} 已识别，但保存失败：${err.message || "请重试"}`);
          } else {
            cap.status = "error";
            cap.error = err.message || "识别失败";
            try {
              await persistLesson(job.lessonId);
            } catch {}
            onToast?.(`片段 ${fmt(cap.videoTime)} 识别失败：${cap.error}`);
          }
        }
        notifyRefresh();
      }
    } finally {
      working = false;
    }
  }

  function enqueueRecognition(lessonId, lessonTitle, captureId) {
    if (!queue.some((q) => q.lessonId === lessonId && q.captureId === captureId)) {
      queue.push({ lessonId, lessonTitle, captureId });
    }
    processQueue();
  }

  function closeCropSelector() {
    if (activeCropCleanup) {
      activeCropCleanup();
      activeCropCleanup = null;
    }
  }

  async function openCropSelector({ captureAfter = false } = {}) {
    closeCropSelector();
    onPrepareCapture?.();
    if (!video || !video.videoWidth || !video.videoHeight) {
      onToast?.("请等待视频画面加载完成后再框选区域");
      return;
    }
    const lessonId = currentLessonInfo()?.id;
    if (lessonId && !cache.has(lessonId)) {
      try {
        await loadLessonState(lessonId);
      } catch {}
    }
    if (!video.paused) video.pause();

    const overlay = document.createElement("div");
    overlay.className = "score-crop-overlay";
    overlay.innerHTML = `
      <div class="score-crop-stage">
        <div class="score-crop-box"></div>
      </div>
      <div class="score-crop-bar">
        <span class="score-crop-info">在视频画面上拖动框选固定乐谱区域</span>
        <div class="push"></div>
        <button type="button" class="score-crop-preset">下半屏</button>
        <button type="button" class="score-crop-cancel">取消</button>
        <button type="button" class="primary score-crop-confirm">确认区域</button>
      </div>
    `;
    player.append(overlay);

    const stage = overlay.querySelector(".score-crop-stage");
    const box = overlay.querySelector(".score-crop-box");
    const info = overlay.querySelector(".score-crop-info");

    let draft =
      cropForLesson(getCrop?.(), cache.get(currentLessonInfo()?.id)?.captures) || {
        x: 0.04,
        y: 0.62,
        w: 0.92,
        h: 0.34,
      };
    let rect = null;
    let dragging = null;

    function layoutStage() {
      const pr = player.getBoundingClientRect();
      const vr = video.getBoundingClientRect();
      const content = videoContentRect(video.videoWidth, video.videoHeight, vr.width, vr.height);
      rect = {
        left: vr.left - pr.left + content.left,
        top: vr.top - pr.top + content.top,
        width: content.width,
        height: content.height,
      };
      stage.style.left = rect.left + "px";
      stage.style.top = rect.top + "px";
      stage.style.width = rect.width + "px";
      stage.style.height = rect.height + "px";
      paintBox();
    }

    function paintBox() {
      box.style.left = draft.x * 100 + "%";
      box.style.top = draft.y * 100 + "%";
      box.style.width = draft.w * 100 + "%";
      box.style.height = draft.h * 100 + "%";
      const px = cropToVideoPixels(draft, video.videoWidth, video.videoHeight);
      if (px) {
        info.textContent = `截图区域：${px.sw} × ${px.sh} px（相对比例 ${Math.round(draft.w * 100)}% × ${Math.round(draft.h * 100)}%）`;
      }
    }

    function pointToNorm(e) {
      const sr = stage.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (e.clientX - sr.left) / Math.max(1, sr.width))),
        y: Math.max(0, Math.min(1, (e.clientY - sr.top) / Math.max(1, sr.height))),
      };
    }

    stage.onpointerdown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      stage.setPointerCapture(e.pointerId);
      const p = pointToNorm(e);
      dragging = { startX: p.x, startY: p.y };
    };
    stage.onpointermove = (e) => {
      if (!dragging) return;
      const p = pointToNorm(e);
      const x1 = Math.min(dragging.startX, p.x);
      const y1 = Math.min(dragging.startY, p.y);
      const w = Math.abs(p.x - dragging.startX);
      const h = Math.abs(p.y - dragging.startY);
      if (w >= 0.02 && h >= 0.02) {
        draft = normalizeCrop({ x: x1, y: y1, w, h });
        paintBox();
      }
    };
    stage.onpointerup = (e) => {
      if (!dragging) return;
      dragging = null;
      if (stage.hasPointerCapture(e.pointerId)) stage.releasePointerCapture(e.pointerId);
    };

    const onResize = () => layoutStage();
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeCropSelector();
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        confirm();
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onKey, true);

    function confirm() {
      const saved = normalizeCrop(draft);
      setCrop?.(saved);
      closeCropSelector();
      onToast?.("已保存固定乐谱截图区域");
      notifyRefresh();
      if (captureAfter) captureNow();
    }

    overlay.querySelector(".score-crop-preset").onclick = () => {
      draft = normalizeCrop({ x: 0.03, y: 0.58, w: 0.94, h: 0.39 });
      paintBox();
    };
    overlay.querySelector(".score-crop-cancel").onclick = closeCropSelector;
    overlay.querySelector(".score-crop-confirm").onclick = confirm;

    layoutStage();
    activeCropCleanup = () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKey, true);
      overlay.remove();
    };
  }

  async function grabCroppedPng(crop) {
    if (!video || !video.videoWidth || !video.videoHeight || video.readyState < 2) {
      throw Error("视频画面尚未就绪，请稍候再试。");
    }
    const px = cropToVideoPixels(crop, video.videoWidth, video.videoHeight);
    if (!px) throw Error("截图区域无效，请重新框选。");
    const canvas = document.createElement("canvas");
    canvas.width = px.sw;
    canvas.height = px.sh;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, px.sx, px.sy, px.sw, px.sh, 0, 0, px.sw, px.sh);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw Error("无法生成截图。");
    return { blob, width: px.sw, height: px.sh };
  }

  async function captureNow() {
    const lesson = currentLessonInfo();
    if (!lesson?.id) return;
    onPrepareCapture?.();
    if (video && !video.paused) video.pause();
    let data;
    try {
      data = await loadLessonState(lesson.id);
    } catch (err) {
      onToast?.(err.message || "加载课程乐谱失败");
      return;
    }
    const crop = cropForLesson(getCrop?.(), data?.captures);
    if (!crop) {
      onToast?.("本课首次采集：请先在视频上框选固定乐谱区域");
      openCropSelector({ captureAfter: true });
      return;
    }
    try {
      const { blob, width, height } = await grabCroppedPng(crop);
      const videoTime = Number((video.currentTime || 0).toFixed(2));

      const uploadRes = await fetch(`/course-score/${lesson.id}/image`, {
        method: "POST",
        headers: { "Content-Type": "image/png" },
        body: blob,
      });
      const uploaded = await uploadRes.json();
      if (!uploadRes.ok || uploaded.error) {
        throw Error(uploaded.error || `保存截图失败 (${uploadRes.status})`);
      }

      // Tier 1: exact same screenshot hash -> auto-skip recognition & import.
      const exact = findExactImageDuplicate(data.captures, uploaded.imageHash);
      if (exact) {
        onToast?.(`与已有采集（${fmt(exact.videoTime)}）截图完全相同，已跳过`);
        notifyRefresh();
        return;
      }

      const cap = {
        id: uid(),
        lesson: lesson.id,
        videoTime,
        createdAt: Date.now(),
        imageHash: uploaded.imageHash,
        imageUrl: uploaded.imageUrl,
        imageWidth: width,
        imageHeight: height,
        crop,
        status: "pending",
        trimStart: 0,
        trimEnd: 0,
        duplicateOf: null,
        duplicateTime: null,
        overlapInfo: null,
        error: null,
        omr: null,
      };
      data.captures = sortCaptures([...data.captures, cap]);
      await persistLesson(lesson.id);
      onToast?.(`已采集 ${fmt(videoTime)}，正在后台识别…`);
      notifyRefresh();
      enqueueRecognition(lesson.id, lesson.title, cap.id);
    } catch (err) {
      onToast?.(err.message || "采集失败");
    }
  }

  async function resolveDuplicate(lessonId, captureId, keep) {
    const data = await loadLessonState(lessonId);
    const cap = data?.captures.find((c) => c.id === captureId);
    if (!cap) return;
    if (!keep) {
      data.captures = data.captures.filter((c) => c.id !== captureId);
    } else {
      cap.status = "merged";
      cap.duplicateOf = null;
      cap.duplicateTime = null;
    }
    rebuildMerged(lessonId, currentLessonInfo()?.title || "");
    try {
      await persistLesson(lessonId);
    } catch (err) {
      onToast?.(err.message || "保存课程乐谱失败");
      notifyRefresh();
      return;
    }
    onToast?.(keep ? "已保留并合并该片段" : "已丢弃重复采集");
    notifyRefresh();
  }

  async function resolveOverlap(lessonId, captureId, mode) {
    const data = await loadLessonState(lessonId);
    const cap = data?.captures.find((c) => c.id === captureId);
    if (!cap) return;
    if (mode === "discard") {
      data.captures = data.captures.filter((c) => c.id !== captureId);
    } else {
      const info = cap.overlapInfo;
      if (mode === "trim" && info) {
        cap.trimStart = info.prev?.count || (info.direction === "prev" ? info.count : 0);
        cap.trimEnd = info.next?.count || (info.direction === "next" ? info.count : 0);
      } else {
        cap.trimStart = 0;
        cap.trimEnd = 0;
      }
      cap.status = "merged";
      cap.overlapInfo = null;
    }
    rebuildMerged(lessonId, currentLessonInfo()?.title || "");
    try {
      await persistLesson(lessonId);
    } catch (err) {
      onToast?.(err.message || "保存课程乐谱失败");
      notifyRefresh();
      return;
    }
    onToast?.(mode === "discard" ? "已丢弃该片段" : mode === "trim" ? "已去除重叠小节并合并" : "已保留全部小节并合并");
    notifyRefresh();
  }

  async function deleteCapture(lessonId, captureId) {
    const data = await loadLessonState(lessonId);
    if (!data) return;
    data.captures = data.captures.filter((c) => c.id !== captureId);
    rebuildMerged(lessonId, currentLessonInfo()?.title || "");
    try {
      await persistLesson(lessonId);
    } catch (err) {
      onToast?.(err.message || "保存课程乐谱失败");
      notifyRefresh();
      return;
    }
    onToast?.("已删除采集片段");
    notifyRefresh();
  }

  async function reRecognizeCapture(lessonId, captureId) {
    const data = await loadLessonState(lessonId);
    const cap = data?.captures.find((c) => c.id === captureId);
    if (!cap) return;
    cap.status = "pending";
    cap.error = null;
    cap.duplicateOf = null;
    cap.overlapInfo = null;
    try {
      await persistLesson(lessonId);
    } catch (err) {
      onToast?.(err.message || "保存课程乐谱失败");
      notifyRefresh();
      return;
    }
    notifyRefresh();
    enqueueRecognition(lessonId, currentLessonInfo()?.title || "", captureId);
  }

  async function openCourseScore(mode = "correction", initialMeasure = 1) {
    const lesson = currentLessonInfo();
    if (!lesson?.id) return;
    const data = await loadLessonState(lesson.id);
    const activeScore = data?.editedScore || data?.mergedScore;
    if (!activeScore) {
      onToast?.("本课还没有可校对的已合并乐谱");
      return;
    }
    if (unresolvedCount(data.captures)) {
      onToast?.("还有未完成识别或待确认的片段，处理完再校对");
      return;
    }
    onOpenScore?.(mode, {
      lessonId: lesson.id,
      lessonTitle: lesson.title,
      data: activeScore,
      initialMeasure,
      onJumpVideo: (targetLesson, time) => onJumpVideo?.(targetLesson, time),
      onSave: async (exported) => {
        await persistChain;
        const latest = (await loadLessonState(lesson.id)) || cache.get(lesson.id);
        latest.editedScore = reconcileEditedScore(exported, latest.mergedScore) || exported;
        latest.editedAt = Date.now();
        await persistLesson(lesson.id);
      },
    });
  }

  async function renderPanel({ filters, items, foot }) {
    const lesson = currentLessonInfo();
    if (!lesson?.id) return;
    let data;
    try {
      data = await loadLessonState(lesson.id);
    } catch (err) {
      filters.innerHTML = "";
      items.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
      foot.innerHTML = "";
      return;
    }
    if (currentLessonInfo()?.id !== lesson.id) return;

    const crop = cropForLesson(getCrop?.(), data.captures);
    const merged = data.mergedScore;
    const activeScore = data.editedScore || merged;
    const segByCapture = new Map(
      (merged?.captureSources?.segments || []).map((s) => [s.captureId, s]),
    );
    const pendingCount = unresolvedCount(data.captures);
    const reviewReady = !!activeScore && !pendingCount;

    filters.innerHTML = `
      <div class="course-score-toolbar">
        <button type="button" class="primary" data-cs-action="capture">采集乐谱 <kbd>S</kbd></button>
        <button type="button" class="border" data-cs-action="crop">${crop ? "调整区域" : "框选区域"}</button>
        <button type="button" class="border" data-cs-action="review" ${reviewReady ? "" : "disabled"}>统一校对</button>
        <button type="button" class="border" data-cs-action="practice" ${reviewReady ? "" : "disabled"}>跟谱练习</button>
      </div>
      <div class="course-score-summary">
        <span>${
          merged
            ? `已合并 ${merged.captureSources?.segments?.length || 0} 段 · 共 ${merged.measures} 小节`
            : "尚未生成课程乐谱"
        }${pendingCount ? ` · ${pendingCount} 项待处理` : ""}</span>
        ${
          data.editedScore && merged
            ? `<button type="button" class="link-btn" data-cs-action="sync-merged" title="用最新合并的片段覆盖手工校对稿">重新同步片段</button>`
            : ""
        }
      </div>
    `;

    const ordered = sortCaptures(data.captures);
    if (!ordered.length) {
      items.innerHTML = `<div class="empty">播放并暂停到五线谱画面，点击「采集乐谱」或按 S 键即可后台识别并按视频时间自动合并。</div>`;
    } else {
      items.innerHTML = ordered
        .map((c) => {
          const seg = segByCapture.get(c.id);
          const rangeText = seg
            ? seg.startMeasure === seg.endMeasure
              ? `第 ${seg.startMeasure} 小节`
              : `第 ${seg.startMeasure}–${seg.endMeasure} 小节`
            : c.omr?.measures
              ? `${c.omr.measures} 小节`
              : "";
          let detail = "";
          let actions = "";
          if (c.status === "duplicate_suspect") {
            detail = `<div class="cs-notice">与 ${fmt(c.duplicateTime)} 谱面相同（若为重复乐句可保留）</div>`;
            actions = `
              <button type="button" class="primary" data-cs-cap="${esc(c.id)}" data-cs-op="dup-keep">仍保留合并</button>
              <button type="button" class="border" data-cs-cap="${esc(c.id)}" data-cs-op="dup-drop">丢弃</button>
            `;
          } else if (c.status === "overlap_pending" && c.overlapInfo) {
            const o = c.overlapInfo;
            if (o.kind === "containment") {
              const where =
                o.direction === "contained"
                  ? `本段 ${o.count} 小节已包含在 ${fmt(o.otherTime)} 的第 ${o.otherRange[0]}–${o.otherRange[1]} 小节中`
                  : `本段包含 ${fmt(o.otherTime)} 的全部 ${o.count} 小节`;
              detail = `<div class="cs-notice">${where}（若为重复乐句可保留）</div>`;
              actions = `
                <button type="button" class="primary" data-cs-cap="${esc(c.id)}" data-cs-op="ov-drop">丢弃</button>
                <button type="button" class="border" data-cs-cap="${esc(c.id)}" data-cs-op="ov-keep">仍保留合并</button>
              `;
            } else {
            const parts = [];
            if (o.prev) parts.push(`前 ${o.prev.count} 小节与 ${fmt(o.prev.otherTime)}`);
            if (o.next) parts.push(`后 ${o.next.count} 小节与 ${fmt(o.next.otherTime)}`);
            if (!parts.length) {
              parts.push(
                `${o.direction === "prev" ? "前" : "后"} ${o.count} 小节与 ${fmt(o.otherTime)}`,
              );
            }
            const skip = [
              o.prev || o.direction === "prev" ? `前 ${o.prev?.count || o.count}` : "",
              o.next || o.direction === "next" ? `后 ${o.next?.count || o.count}` : "",
            ]
              .filter(Boolean)
              .join("、");
            detail = `<div class="cs-notice">重叠：${parts.join("；")}</div>`;
            actions = `
              <button type="button" class="primary" data-cs-cap="${esc(c.id)}" data-cs-op="ov-trim">去重合并（跳过${skip}）</button>
              <button type="button" class="border" data-cs-cap="${esc(c.id)}" data-cs-op="ov-keep">全部保留</button>
              <button type="button" class="border" data-cs-cap="${esc(c.id)}" data-cs-op="ov-drop">丢弃</button>
            `;
            }
          } else if (c.status === "error") {
            detail = `<div class="cs-notice cs-error">${esc(c.error || "识别失败")}</div>`;
          } else if (c.trimStart || c.trimEnd) {
            detail = `<div class="cs-sub">已跳过重叠 ${c.trimStart ? `前 ${c.trimStart}` : ""}${c.trimEnd ? `后 ${c.trimEnd}` : ""} 小节</div>`;
          }

          return `
            <div class="cs-card cs-status-${esc(c.status)}">
              <img class="cs-thumb" src="${esc(c.imageUrl)}" alt="采集截图 ${fmt(c.videoTime)}" loading="lazy" data-cs-jump="${c.videoTime}" title="点击跳回视频 ${fmt(c.videoTime)}" />
              <div class="cs-body">
                <div class="cs-head">
                  <button type="button" class="cs-time" data-cs-jump="${c.videoTime}" title="跳回视频 ${fmt(c.videoTime)}">${fmt(c.videoTime)}</button>
                  ${
                    seg
                      ? `<button type="button" class="cs-range" data-cs-open-bar="${seg.startMeasure}" title="在乐谱校对中打开第 ${seg.startMeasure} 小节">${esc(rangeText)}</button>`
                      : rangeText
                        ? `<span class="cs-range-muted">${esc(rangeText)}</span>`
                        : ""
                  }
                  <span class="cs-pill">${esc(STATUS_LABELS[c.status] || c.status)}</span>
                </div>
                ${detail}
                <div class="cs-actions">
                  ${actions}
                  <button type="button" class="border" data-cs-cap="${esc(c.id)}" data-cs-op="retry" ${c.status === "recognizing" || c.status === "pending" ? "disabled" : ""}>重新识别</button>
                  <button type="button" class="border cs-del" data-cs-cap="${esc(c.id)}" data-cs-op="delete" ${c.status === "recognizing" ? "disabled" : ""}>删除</button>
                </div>
              </div>
            </div>
          `;
        })
        .join("");
    }

    foot.textContent = crop
      ? `固定区域已设（${Math.round(crop.w * 100)}% × ${Math.round(crop.h * 100)}%）· 原始截图已本地保留`
      : "本课首次点击「采集乐谱」将引导框选固定截图区域";

    filters.onclick = async (e) => {
      const btn = e.target.closest("[data-cs-action]");
      if (!btn) return;
      const action = btn.dataset.csAction;
      if (action === "capture") captureNow();
      else if (action === "crop") openCropSelector({ captureAfter: false });
      else if (action === "review") openCourseScore("correction", 1);
      else if (action === "practice") openCourseScore("practice", 1);
      else if (action === "sync-merged") {
        if (!confirm("将用最新自动合并的乐谱替换当前校对稿（会丢失之前的手动校对修改），是否继续？")) return;
        data.editedScore = null;
        data.editedAt = null;
        await persistLesson(lesson.id);
        onToast?.("已同步最新合并的课程乐谱");
        notifyRefresh();
      }
    };

    items.onclick = (e) => {
      const jumpBtn = e.target.closest("[data-cs-jump]");
      if (jumpBtn) {
        onJumpVideo?.(lesson.id, Number(jumpBtn.dataset.csJump));
        return;
      }
      const openBtn = e.target.closest("[data-cs-open-bar]");
      if (openBtn) {
        if (unresolvedCount(data.captures)) {
          onToast?.("还有未完成识别或待确认的片段，处理完再校对");
          return;
        }
        openCourseScore("correction", Number(openBtn.dataset.csOpenBar));
        return;
      }
      const opBtn = e.target.closest("[data-cs-op]");
      if (!opBtn) return;
      const capId = opBtn.dataset.csCap;
      const op = opBtn.dataset.csOp;
      if (op === "dup-keep") resolveDuplicate(lesson.id, capId, true);
      else if (op === "dup-drop") resolveDuplicate(lesson.id, capId, false);
      else if (op === "ov-trim") resolveOverlap(lesson.id, capId, "trim");
      else if (op === "ov-keep") resolveOverlap(lesson.id, capId, "keepAll");
      else if (op === "ov-drop") resolveOverlap(lesson.id, capId, "discard");
      else if (op === "retry") reRecognizeCapture(lesson.id, capId);
      else if (op === "delete") deleteCapture(lesson.id, capId);
    };
  }

  return {
    loadLessonState,
    captureNow,
    openCropSelector,
    closeCropSelector,
    openCourseScore,
    renderPanel,
  };
}
