import {openTuner, openMonitor, practiceWindow} from "./tuner.js";
import {atlas} from "./universe.js";
import {openScore} from "./score.js";
import {createCourseScoreController} from "./score-capture.js";
import {migrateLocalDraft, openCourseScoreFromBook, openImportedScoreFromBook, renderScoreBook} from "./score-book.js";
const $ = (s) => document.querySelector(s),
  all = (s) => [...document.querySelectorAll(s)],
  el = (s) => $("#" + s),
  click = (s, f) => (el(s).onclick = f);
const icon = (n) => `<i data-lucide="${n}"></i>`,
  icons = () => {
    if (!$("i[data-lucide]")) return;
    lucide.createIcons();
    all("svg[data-lucide]").forEach((x) => x.removeAttribute("data-lucide"));
  },
  esc = (s) =>
    String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
const v = $("video"),
  player = el("player"),
  items = el("items"),
  filters = el("filters"),
  foot = el("foot"),
  page = $("article"),
  dialog = $("dialog");
const get = (url) => fetch(url).then((r) => r.json()),
  post = (url, data) =>
    fetch(url, {
      method: "POST",
      body: JSON.stringify(data),
      keepalive: true,
    }).then((r) => {
      if (!r.ok) throw Error(r.status);
    });
const { library: L, state: S } = await get("/init"),
  P = S.prefs;
await migrateLocalDraft().catch(() => {});
const pad = (n) => String(n).padStart(2, "0"),
  fmt = (t) =>
    [
      ...(t >= 3600 ? [Math.floor(t / 3600)] : []),
      Math.floor(t / 60) % 60,
      Math.floor(t % 60),
    ]
      .map(pad)
      .join(":"),
  day = (d = new Date()) =>
    [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-");
for (const l of L) {
  const [ch, ...title] = l.name.slice(4, -4).replaceAll("_", " ").split("：");
  l.ch = title.length ? ch : "第 " + l.id + " 课";
  l.title = title.join("：") || ch;
}
let id,
  l,
  r,
  tab = "list",
  mode = "studio",
  query = "",
  filter = "全部",
  sub = {},
  cue = -1,
  pending = 0,
  lastTick,
  toastTimer,
  hideTimer,
  autoScroll = true;
P.cc ??= true;
const row = (i) => S.rows[i] || {},
  completed = () => L.filter((x) => row(x.id).done).length;
function toast(msg) {
  el("toast").textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el("toast").textContent = ""), 2400);
}
function save() {
  if (!r) return;
  S.last = id;
  const seconds = pending;
  pending = 0;
  const stamp = performance.timeOrigin + performance.now();
  post("/save", { id, row: r, prefs: P, day: day(), seconds, stamp }).catch(
    () => {
      pending += seconds;
      toast("保存失败，请检查本地服务");
    },
  );
}
function today() {
  el("minutes").textContent = Math.floor((S.days[day()] || 0) / 60) + " 分钟";
}
function tick() {
  const now = performance.now();
  if (lastTick && !v.seeking && v.readyState >= 2) {
    const delta = Math.min(2, (now - lastTick) / 1000);
    pending += delta;
    S.days[day()] = (S.days[day()] || 0) + delta;
    today();
  }
  lastTick = now;
}
setInterval(() => {
  if (!v.paused && lastTick) {
    tick();
    if (pending >= 5) save();
  }
}, 1000);
window.addEventListener("pagehide", save);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) save();
});
function paint() {
  el("cc").classList.toggle("on", !!P.cc);
  el("marks").innerHTML = r.notes.map((n) => n.a)
    .filter((t) => t != null)
    .map((t) => `<i style="left:${(100 * t) / l.d}%"></i>`)
    .join("");
}
function load(i, play = false, at = null) {
  if (!L[i - 1]) return;
  if (i !== id && qaScope === "lesson") qaTurns = [];
  v.pause();
  save();

  id = i;
  l = L[i - 1];
  r = S.rows[i] ??= { notes: [] };
  sub = {};
  cue = -1;
  resetView();
  courseScore.closeCropSelector();
  el("caption").textContent = "";
  el("toast").textContent = "";
  el("title").textContent = l.title;
  el("meta").innerHTML =
    `${i < 290 ? "小提琴主课" : "乐理课"} · ${String(i).padStart(3, "0")} <span>/</span> <span>${esc(l.ch)}</span>`;
  el("prev").disabled = i === 1;
  el("next").disabled = i === L.length;
  v.poster = i === 1 ? "/cover.jpg" : "/thumb/" + i;
  const resume = at ?? (r.pos < l.d - 1 ? r.pos : 0);
  v.onloadedmetadata = () => {
    v.playbackRate = +el("rate").value;
    if (resume) v.currentTime = resume;
    progress();
  };
  v.src = "/video/" + i;
  if (play) start();
  paint();
  panel();
  refreshSub();
  save();
}
function start() {
  v.play().catch((e) => {
    if (e.name !== "AbortError") toast("点击播放继续");
  });
}
function toggle() {
  v.paused ? start() : v.pause();
}
function jump(t) {
  v.currentTime = Math.max(0, Math.min(l.d, t));
}
function showControls() {
  player.classList.remove("idle");
  clearTimeout(hideTimer);
  if (!v.paused)
    hideTimer = setTimeout(() => {
      if (!v.paused && !$("#controls:hover")) player.classList.add("idle");
    }, 2400);
}
function playIcon() {
  el("play").innerHTML = icon(v.paused ? "play" : "pause");
  el("big").hidden = !v.paused;
  icons();
  showControls();
}
v.onplay = () => {
  r.seen = Date.now();
  playIcon();
  save();
};
v.onplaying = () => (lastTick = performance.now());
v.onwaiting = () => (lastTick = null);
v.onseeked = () => {
  progress();
  if (!v.paused) lastTick = performance.now();
  else save();
};
v.onpause = () => {
  if (lastTick) tick();
  lastTick = null;
  playIcon();
  save();
  if (tab === "list") {
    const top = items.scrollTop;
    renderList();
    items.scrollTop = top;
  }
};
v.onended = () => {
  r.done = true;
  r.pos = 0;
  paint();
  save();
  panel();
  if (P.next && id < L.length) load(id + 1, true);
};
v.onerror = () => toast("无法播放，请检查视频文件");
function progress() {
  const t = v.currentTime;
  if (v.readyState && !v.ended) {
    r.pos = t;
    r.max = Math.max(r.max || 0, t);
  }
  el("time").textContent = fmt(t) + " / " + fmt(l.d);
  el("seek").value = (t / l.d) * 1000;
  fill(el("seek"));
  sync();
}
v.ontimeupdate = progress;
function fill(x) {
  x.style.setProperty("--p", (x.value / x.max) * 100 + "%");
}
el("seek").oninput = (e) => jump((l.d * e.target.value) / 1000);
el("seek").onmousemove = (e) =>
  (e.target.title = fmt((l.d * e.offsetX) / e.target.clientWidth));
v.onclick = toggle;
v.ondblclick = fullscreen;
player.onmousemove = showControls;
click("play", toggle);
click("big", toggle);
click("prev", () => load(id - 1, true));
click("next", () => load(id + 1, true));
const webkitMode = mode => typeof v.webkitSetPresentationMode === "function" &&
  v.webkitSupportsPresentationMode?.(mode);

function presentationButtons() {
  const full = !!document.fullscreenElement || !!document.webkitFullscreenElement ||
    v.webkitPresentationMode === "fullscreen";
  const pip = document.pictureInPictureElement === v ||
    v.webkitPresentationMode === "picture-in-picture";
  for (const [key, active, label, symbol] of [
    ["full", full, full ? "退出全屏 (F)" : "全屏 (F)", full ? "minimize" : "maximize"],
    ["pip", pip, pip ? "退出画中画" : "画中画", "picture-in-picture-2"],
  ]) {
    const b = el(key);
    b.title = label;
    b.setAttribute("aria-label", label);
    b.setAttribute("aria-pressed", String(active));
    b.classList.toggle("on", active);
    b.innerHTML = icon(symbol);
  }
  icons();
}
async function fullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (document.webkitFullscreenElement) document.webkitExitFullscreen();
    else if (v.webkitPresentationMode === "fullscreen") v.webkitSetPresentationMode("inline");
    else if (document.fullscreenEnabled && player.requestFullscreen) await player.requestFullscreen();
    else if (document.webkitFullscreenEnabled && player.webkitRequestFullscreen) player.webkitRequestFullscreen();
    else if (webkitMode("fullscreen")) v.webkitSetPresentationMode("fullscreen");
    else toast("当前环境不支持视频全屏");
  } catch {
    toast("全屏失败，请稍后重试");
  }
}
click("full", fullscreen);
click("wide", () => $("main").classList.toggle("wide"));
el("pip").hidden = !document.pictureInPictureEnabled &&
  typeof v.webkitSetPresentationMode !== "function";
click("pip", async () => {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else if (v.webkitPresentationMode === "picture-in-picture") v.webkitSetPresentationMode("inline");
    else if (!v.videoWidth) toast("请等待视频载入后重试");
    else if (webkitMode("picture-in-picture")) v.webkitSetPresentationMode("picture-in-picture");
    else if (document.pictureInPictureEnabled && v.requestPictureInPicture) await v.requestPictureInPicture();
    else toast("当前环境不支持画中画");
  } catch {
    toast("无法进入画中画，请先播放视频后重试");
  }
});
for (const event of ["fullscreenchange", "webkitfullscreenchange"]) {
  document.addEventListener(event, presentationButtons);
}
for (const event of ["webkitpresentationmodechanged", "enterpictureinpicture", "leavepictureinpicture"]) {
  v.addEventListener(event, presentationButtons);
}
presentationButtons();
el("rate").innerHTML = [
  0.25, 0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2,
]
  .map((x) => `<option value="${x}">${x}×</option>`)
  .join("");
el("rate").value = P.rate || 1;
el("rate").onchange = () => {
  v.playbackRate = P.rate = +el("rate").value;
  save();
};
v.preservesPitch = true;
function volume() {
  el("mute").innerHTML = icon(v.muted || !v.volume ? "volume-x" : "volume-2");
  el("vol").value = v.muted ? 0 : v.volume;
  fill(el("vol"));
  icons();
}
v.volume = P.volume ?? 0.8;
volume();
el("vol").oninput = (e) => {
  v.muted = false;
  P.volume = v.volume = +e.target.value;
  volume();
};
click("mute", () => {
  v.muted = !v.muted;
  volume();
});
const search = (hint) =>
  `<label class="search">${icon("search")}<input type="search" placeholder="${hint}" value="${esc(query)}"></label>`;
function choices(big) {
  return (
    search(big ? "搜索课程、笔记或编号" : "搜索课程名或编号") +
    `<div class="filters">${["全部", "在学", "收藏", "已学完", "乐理", ...(big ? ["主课", "未学", "有笔记", "演奏示范", "音阶", "练习曲"] : [])].map((s) => `<button class="${s === filter ? "on" : ""}" data-filter="${s}">${s}</button>`).join("")}</div>`
  );
}
function bindSearch(root, fn) {
  root.querySelector("input").oninput = (e) => {
    query = e.target.value;
    fn();
  };
  root.querySelectorAll("[data-filter]").forEach(
    (b) =>
      (b.onclick = () => {
        filter = b.dataset.filter;
        root
          .querySelectorAll("[data-filter]")
          .forEach((x) => x.classList.toggle("on", x === b));
        fn();
      }),
  );
}
function matches(x) {
  const a = row(x.id);
  return (
    (
      x.name +
      (mode === "library" ? (a.notes || []).map((n) => n.text).join("") : "")
    )
      .toLowerCase()
      .includes(query.trim().toLowerCase()) &&
    ({
      全部: true,
      收藏: a.fav,
      在学: a.seen && !a.done,
      已学完: a.done,
      乐理: x.id >= 290,
      主课: x.id < 290,
      未学: !a.seen && !a.done,
      有笔记: a.notes?.length,
    }[filter] ??
      x.title.includes(filter))
  );
}
function card(x) {
  const a = row(x.id),
    active = x.id === id;
  const actions = [["fav", "收藏", "已收藏"], ["done", "标为学完", "已学完"]]
    .map(([key, label, selected]) =>
      `<button type="button" data-action="${key}" aria-pressed="${!!a[key]}">${a[key] ? selected : label}</button>`
    ).join("");
  return `<div class="row lesson-card ${active ? "on" : ""}" data-lesson="${x.id}"><button type="button" class="lesson-open" data-id="${x.id}" title="${esc(x.name)}"><div class="thumb"><img loading="lazy" src="/thumb/${x.id}"><small>${fmt(x.d)}</small><u style="width:${a.done ? 100 : ((a.max || 0) / x.d) * 100}%"></u></div><div><small>${active ? icon("audio-lines") + " " : ""}${String(x.id).padStart(3, "0")} · ${esc(x.ch)}</small><p>${esc(x.title)}</p></div></button><div class="lesson-actions">${actions}</div></div>`;
}
const empty = (t) => `<div class="empty">${t}</div>`;
function cards(root, rows, refresh = () => cards(root, rows)) {
  root.innerHTML = rows.map(card).join("") || empty("没有匹配的课程");
  root.querySelectorAll("[data-id]").forEach(
    (b) =>
      (b.onclick = () => {
        const wantNotes = filter === "有笔记";
        if (mode !== "studio") navigate("studio");
        if (wantNotes) switchTab("notes");
        load(+b.dataset.id, !wantNotes);
      }),
  );
  root.querySelectorAll(".lesson-actions button").forEach(button => {
    button.onclick = () => {
      const lesson = +button.closest(".lesson-card").dataset.lesson;
      const key = button.dataset.action;
      const record = S.rows[lesson] ??= {notes: []};
      record[key] = !record[key];
      if (lesson === id) save();
      else post("/save", {id: lesson, row: record, rowOnly: true, day: day(),
        seconds: 0, stamp: performance.timeOrigin + performance.now()})
        .catch(() => toast("保存失败，请检查本地服务"));
      const scroll = mode === "studio" ? items : page;
      const top = scroll.scrollTop;
      refresh();
      scroll.scrollTop = top;
      for (const count of all("#completed-count, #history-completed-count")) count.textContent = completed();
      root.querySelector(`[data-lesson="${lesson}"] [data-action="${key}"]`)?.focus({preventScroll: true});
    };
  });
  icons();
}
function renderList() {
  cards(items, L.filter(matches), renderList);
}
let reviewedPoints, topicData;
const featuredPoints = {
  3: [
    ["学习安排", "持琴、持弓与放松运弓", "老师介绍第一阶段要学什么。", 16.64, "s1"],
    ["学习安排", "为什么先稳住左手，再学揉弦？", "这里解释学习顺序，揉弦动作会在后面的课里学。", 53.44, "s23"],
    ["本课重点", "琴码怎样贴住琴面？", "跟老师看两只码脚与琴面接触的位置。", 198.02, "s4"],
    ["本课重点", "腮托与持琴角度", "看脸接触琴的位置怎样影响运弓。", 288.28, "s5"],
  ],
  222: [["听老师聊聊", "技术和想表达的感情是什么关系？", "老师用生活中的例子解释，为什么把揉弦安排在课程后段。", 160, "s23"]],
  287: [["学琴方法", "怎样用录像检查自己的练习？", "录一遍，只挑一个问题修改，再录同一段比较。", 74, "s2"]],
};
async function lessonPoints() {
  const lesson = id;
  [reviewedPoints, topicData] = await Promise.all([
    reviewedPoints || get("/knowledge-points.json"), topicData || get("/universe"),
  ]);
  if (tab !== "points" || lesson !== id) return;
  const db = {...topicData.base, ...topicData.changes};
  const node = db["l" + id];
  const sections = new Map();
  function add(group, html) {
    if (!sections.has(group)) sections.set(group, []);
    sections.get(group).push(html);
  }
  const topicLink = key => db[key] ? `<button data-topic="${esc(key)}">${esc(db[key].name)} ›</button>` : "";
  const related = new Set(node?.needs || []);
  function addPassage(group, text, time) {
    if (!text) return;
    const sentences = text.match(/[^。！？]+[。！？]*|[。！？]+/gu) || [text];
    const html = sentences.map(sentence =>
      `<a class="summary-sentence" href="#lesson-${id}-points-at-${time}" data-point-time="${time}" title="从 ${fmt(time)} 播放这段原课">${esc(sentence)}</a>`
    ).join("");
    add(group, {html, length:text.length});
  }
  for (const [group,title,note,time,key] of featuredPoints[id] || []) {
    related.add(key);
    const heading = /[？。！]$/.test(title) ? title : title + "。";
    addPassage(group, heading + note, time);
  }
  for (const passage of reviewedPoints[id] || []) {
    const group = ({观点:"听老师聊聊",练:"学琴方法",待核:"待核对",过渡:"课程脉络",背景:"课程脉络"})[passage.kind] || "本课讲解与例子";
    addPassage(group, passage.note, passage.a);
  }
  if (!sections.size && node) {
    for (const card of node.cards.filter(c => c.k === "自测")) {
      addPassage("本课回顾", card.t.split("整理依据")[0].trim() || card.q, card.a);
    }
  }
  function paragraphs(passages) {
    let length = 0;
    const blocks = [];
    for (const passage of passages) {
      if (!blocks.length || length + passage.length > 120) {
        blocks.push("");
        length = 0;
      }
      blocks[blocks.length - 1] += passage.html;
      length += passage.length;
    }
    return blocks.map(block => `<p class="lesson-summary">${block}</p>`).join("");
  }
  items.innerHTML = [...sections].map(([group, content]) =>
    `<details class="point-group" ${["听老师聊聊","待核对","课程脉络"].includes(group) ? "" : "open"}><summary>${esc(group)}</summary>${paragraphs(content)}</details>`
  ).join("") + `<section class="point-group"><h3>相关知识点</h3><div class="point-links">${[...related].map(topicLink).join("")}</div></section>`;
  items.querySelectorAll("[data-point-time]").forEach(link => link.onclick = event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    replay(Number(link.dataset.pointTime));
  });
  items.querySelectorAll("[data-topic]").forEach(b => b.onclick = () => navigate("universe", b.dataset.topic));
}
function panel() {
  all("#tabs button").forEach((b) =>
    b.classList.toggle("on", b.dataset.tab === tab),
  );
  foot.innerHTML = "";
  filters.innerHTML = "";
  items.innerHTML = "";
  if (tab === "list") {
    filters.innerHTML = choices(false);
    bindSearch(filters, renderList);
    renderList();
    foot.innerHTML = `<span>已学完 <b id="completed-count">${completed()}</b> / ${L.length} 课</span><button id="autonext">自动连播 ${icon(P.next ? "toggle-right" : "toggle-left")}</button>`;
    click("autonext", () => {
      P.next = !P.next;
      save();
      panel();
    });
    const b = items.querySelector(".on");
    if (b) items.scrollTop = b.offsetTop - 6;
  } else if (tab === "points") lessonPoints().catch(() => { items.innerHTML = empty("知识点资料暂不可用"); });
  else if (tab === "notes") notes();
  else if (tab === "scores") courseScore.renderPanel({ filters, items, foot });
  else if (tab === "ask") askPanel();
  else subtitles();
  icons();
}
function switchTab(t) {
  tab = t;
  query = "";
  filter = "全部";
  autoScroll = true;
  panel();
}
all("#tabs button").forEach(
  (b) => (b.onclick = () => switchTab(b.dataset.tab)),
);
let qaTurns = [];
let qaScope = "lesson";
let qaNotes = false;
let qaToken = "";
const qaToolLabels = {graph:"图谱", notes:"笔记", subtitles:"字幕", catalog:"课程目录", resolve:"课程定位", search:"资料", read:"原文"};
async function readQaStream(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) throw Error("回答未完整接收");
      pending += decoder.decode(value, {stream:true});
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.type === "result") return event.data;
        onEvent(event);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
function askPanel() {
  filters.innerHTML = `<form id="askForm"><textarea id="askQuestion" rows="3" maxlength="400" placeholder="例如：第238章 14:50 讲了什么？哪些课讲揉弦？"></textarea><input id="askToken" type="password" autocomplete="off" placeholder="百炼 API Key（本次窗口使用）" aria-label="百炼 API Key"><div class="qa-options"><select id="askScope" aria-label="检索范围"><option value="lesson">当前课</option><option value="all">全部课程</option></select><label><input id="askNotes" type="checkbox">包含我的笔记</label><button type="button" id="askClear">新对话</button><button class="primary" type="submit">发送</button></div></form>`;
  el("askQuestion").insertAdjacentHTML("beforebegin",
    `<div class="line"><small>第 ${id} 课${l.ch ? " · " + esc(l.ch) : ""}</small><button type="button" id="askHere">插入当前位置</button></div>
    <details><summary>提问示例</summary><div class="filters">${[
      "哪些章节讲揉弦？", "第238章 14:30 到 15:20 讲了什么？",
      "对比第237章和第238章的揉弦重点", "第238章老师在哪里讲拇指配合？",
      "根据课程给我一个二指揉弦练习步骤"
    ].map(q => `<button type="button" data-qa-example="${esc(q)}">${esc(q)}</button>`).join("")}</div></details>`);
  click("askHere", () => {
    const input = el("askQuestion");
    input.setRangeText(`第${id}课 ${fmt(v.currentTime)} `, input.selectionStart, input.selectionEnd, "end");
    input.focus();
  });
  filters.querySelectorAll("[data-qa-example]").forEach(button => button.onclick = () => {
    el("askQuestion").value = button.dataset.qaExample;
    el("askQuestion").focus();
  });
  el("askToken").value = qaToken;
  el("askToken").oninput = (e) => { qaToken = e.target.value; };
  el("askScope").value = qaScope;
  el("askNotes").checked = qaNotes;
  function resetChat() {
    qaScope = el("askScope").value;
    qaNotes = el("askNotes").checked;
    qaTurns = [];
    askPanel();
  }
  el("askScope").onchange = el("askNotes").onchange = resetChat;
  click("askClear", resetChat);
  function transcript() {
    items.innerHTML = qaTurns.map((turn, index) =>
      `<section data-turn="${index}"><strong class="entry">${esc(turn.question)}</strong>${qaResult(turn.result)}</section>`
    ).join("") || empty("问问课程中的技巧，或勾选我的笔记后回顾练习。");
    bindQaSources();
  }
  transcript();
  foot.textContent = "提问时，选中的资料会发送给百炼模型；笔记需单独勾选。";
  el("askForm").onsubmit = async (e) => {
    e.preventDefault();
    const question = el("askQuestion").value.trim();
    if (!question) return;
    const button = el("askForm").querySelector('button[type="submit"]');
    button.disabled = true;
    button.textContent = "生成中…";
    const live = document.createElement("section");
    live.innerHTML = `<strong class="entry">${esc(question)}</strong><small class="entry" role="status"></small><div class="qa-answer" style="white-space:pre-wrap"></div>`;
    items.append(live);
    const status = live.querySelector("[role=status]");
    const answer = live.querySelector(".qa-answer");
    status.textContent = "正在查资料…";
    live.scrollIntoView({block:"nearest"});
    const stop = new AbortController();
    const stopButton = document.createElement("button");
    stopButton.type = "button";
    stopButton.textContent = "停止";
    stopButton.onclick = () => stop.abort();
    button.after(stopButton);
    const watch = new MutationObserver(() => {
      if (!button.isConnected) stop.abort();
    });
    watch.observe(filters, {childList:true, subtree:true});
    try {
      const response = await fetch("/ask", {method:"POST",signal:stop.signal,headers:{"Content-Type":"application/json"},
        body:JSON.stringify({stream:true,question,lesson:id,playback:v.currentTime,scope:el("askScope").value,include_notes:el("askNotes").checked,token:qaToken,history:qaTurns.filter(t => t.result.configured && !t.result.error).slice(-6).map(qaHistoryTurn)})});
      if (!response.ok) throw Error("HTTP " + response.status);
      const result = response.headers.get("Content-Type")?.includes("application/x-ndjson")
        ? await readQaStream(response, ({type, data}) => {
          const follow = items.scrollHeight - items.scrollTop - items.clientHeight < 80;
          if (type === "delta") {
            status.textContent = "正在生成回答…";
            answer.append(document.createTextNode(data));
          } else if (type === "progress") {
            status.textContent = data.message || `已查${qaToolLabels[data.tool] || "资料"}，找到 ${data.count} 条依据`;
          }
          if (follow) items.scrollTop = items.scrollHeight;
        })
        : await response.json();
      if (!button.isConnected) return;
      qaTurns.push({question, result});
      transcript();
      items.lastElementChild?.scrollIntoView({block:"nearest"});
      if (!result.error) el("askQuestion").value = "";
    } catch (error) {
      if (!button.isConnected) return;
      status.textContent = stop.signal.aborted ? "已停止生成" : "连接中断，请重试";
    } finally {
      watch.disconnect();
      stopButton.remove();
      button.disabled = false;
      button.textContent = "发送";
    }
  };
  bindQaSources();
}
function qaHistoryTurn({question, result}) {
  const citations = [];
  for (const match of result.answer.matchAll(/\[(\d+)\]/g)) {
    const number = Number(match[1]);
    const source = result.sources?.[number - 1];
    if (source && !citations.some(ref => ref.number === number)) {
      citations.push({number, lesson: source.lesson, start: source.start, kind: source.kind, noteId: source.noteId});
    }
  }
  return {question, answer: result.answer.slice(0, 1200), citations: citations.slice(0, 12)};
}
function qaResult(result) {
  if (result.error) return empty(esc(result.error));
  const answer = esc(result.answer || "").replace(/\[(\d+)\]/g, (label, number) => {
    const index = Number(number) - 1;
    return result.sources?.[index] ? `<button class="qa-cite accent" data-qa="${index}" title="播放引用片段">${label}</button>` : label;
  });
  const labels = {graph:"图谱", notes:"笔记", subtitles:"字幕", catalog:"课程目录", resolve:"课程定位", search:"资料", read:"原文"};
  const searches = (result.trace || []).map(t => esc(labels[t.tool]) + " · " + esc(t.query) + "（" + t.count + "）");
  return `${searches.length ? "<details><summary>检索记录</summary>"+searches.join("<br>")+"</details>" : ""}<div class="qa-answer">${answer.replaceAll("\n", "<br>")}</div><div class="qa-source-title">依据 · ${(result.sources || []).length} 条</div>${(result.sources || []).map((s,n)=>`<button class="qa-source" data-qa="${n}"><b>[${n+1}] 第 ${s.lesson} 课 ${s.chapter ? " · " + esc(s.chapter) : ""} · ${s.time || fmt(s.start)}${s.endTime && s.endTime !== s.time ? "–" + s.endTime : ""} · ${esc(s.kind)}</b><span>${s.title ? esc(s.title) + "<br>" : ""}${esc(s.text)}</span></button>`).join("")}`;
}
function bindQaSources() {
  items.querySelectorAll("[data-qa]").forEach((button) => button.onclick = () => {
    const source = qaTurns[Number(button.closest("[data-turn]").dataset.turn)].result.sources[+button.dataset.qa];
    switchTab("subs");
    load(source.lesson, true, source.start);
  });
}
function download(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([text], { type: "text/plain;charset=utf-8" }),
  );
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function modal(title, html) {
  $("dialog h2").textContent = title;
  el("modal").innerHTML = html;
  icons();
  dialog.showModal();
}
click("close", () => dialog.close());
function edit(title, value, commit, remove) {
  modal(
    title,
    `<textarea rows="5" placeholder="记录弓段、指法、音准，或下次练习的重点…">${esc(value)}</textarea><div class="line">${remove ? '<button id="remove">删除笔记</button>' : ""}<div class="push"></div><button id="commit" class="primary">保存</button></div>`,
  );
  const input = el("modal").querySelector("textarea");
  input.focus();
  click("commit", () => {
    const t = input.value.trim();
    if (t) {
      dialog.close();
      commit(t);
      save();
    }
  });
  input.onkeydown = (e) => {
    if (e.metaKey && e.key === "Enter") el("commit").click();
  };
  if (remove)
    click("remove", () => {
      if (confirm("删除这条笔记？")) {
        remove();
        dialog.close();
        save();
      }
    });
}
const noteRequests = new WeakMap();
const noteMessages = new WeakMap();
async function associateNote(entry, lesson) {
  const request = {};
  noteRequests.set(entry, request);
  noteMessages.set(entry, "正在判断技巧…");
  const refresh = () => { if (id === lesson && mode === "studio" && tab === "notes") panel(); };
  refresh();
  try {
    const response = await fetch("/note-skills", {method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({lesson, at: entry.a, text: entry.text, token: qaToken})});
    if (!response.ok) throw Error("请检查本地服务后重新关联");
    const result = await response.json();
    if (noteRequests.get(entry) !== request || !row(lesson).notes.includes(entry)) return;
    if (result.error) throw Error(result.error);
    for (const key of Object.keys(entry.skillOverrides || {})) {
      delete result.skills[key];
      delete result.evidence[key];
    }
    entry.aiSkills = result.skills;
    entry.skillEvidence = result.evidence;
    knowledge.updateNote(entry, lesson);
    noteMessages.delete(entry);
    await post("/save", {id: lesson, row: row(lesson), rowOnly: true, day: day(),
      seconds: 0, stamp: performance.timeOrigin + performance.now()});
  } catch (error) {
    if (noteRequests.get(entry) === request) noteMessages.set(entry, error.message);
  } finally {
    if (noteRequests.get(entry) === request) noteRequests.delete(entry);
    refresh();
  }
}
function note(n) {
  v.pause();
  const lesson = id, record = r, rate = v.playbackRate;
  const a = n?.a ?? v.currentTime, b = n?.b;
  const title = (n ? "编辑笔记" : "新建笔记") + " · 第 " + lesson + " 课 · " + fmt(a) + (b ? " – " + fmt(b) : "");
  const {body, close} = practiceWindow(title);
  body.innerHTML = `<textarea rows="5" aria-label="笔记内容" placeholder="记录弓段、指法、音准，或下次练习的重点…"></textarea>
    <label><input type="checkbox"> 保存时让百炼根据笔记和附近字幕关联技巧</label>
    <div class="line">${n ? '<button data-delete>删除笔记</button>' : ""}<div class="push"></div><button class="primary">保存</button></div>`;
  const input = body.querySelector("textarea");
  input.value = n?.text || "";
  input.focus();
  const auto = body.querySelector("input");
  auto.checked = !!P.autoNoteSkills;
  function finish() {
    if (lesson !== id) {
      post("/save", {id:lesson, row:record, rowOnly:true, day:day(), seconds:0,
        stamp:performance.timeOrigin + performance.now()}).catch(() => toast("笔记保存失败"));
    } else {
      paint();
      switchTab("notes");
    }
    save();
    close();
  }
  const commit = body.querySelector(".primary");
  commit.onclick = () => {
    const text = input.value.trim();
    if (!text) return;
    if (n && !record.notes.includes(n)) { close(); return; }
    const entry = n || {id: crypto.randomUUID(), a, b, rate};
    if (!n) record.notes.push(entry);
    const changed = entry.text !== text;
    if (changed) {
      delete entry.skillEvidence;
      delete entry.aiSkills;
      noteRequests.delete(entry);
      noteMessages.delete(entry);
    }
    entry.text = text;
    P.autoNoteSkills = auto.checked;
    if (changed) knowledge.updateNote(entry, lesson);
    if (changed && auto.checked) associateNote(entry, lesson);
    record.notes.sort((x, y) => x.a - y.a);
    finish();
  };
  input.onkeydown = e => {
    if (e.metaKey && e.key === "Enter") { e.preventDefault(); commit.click(); }
  };
  if (n) body.querySelector("[data-delete]").onclick = () => {
    if (!confirm("删除这条笔记？")) return;
    const index = record.notes.indexOf(n);
    if (index >= 0) record.notes.splice(index, 1);
    knowledge.updateNote(n, lesson, true);
    noteRequests.delete(n);
    finish();
  };
}
click("note", () => note());
function replay(a, rate) {
  if (rate) {
    el("rate").value = rate;
    el("rate").onchange();
  }
  jump(a);
  start();
}
async function manageSkills(entry, lesson) {
  let graph;
  try { graph = await get("/universe"); }
  catch { toast("无法读取技巧，请重试"); return; }
  if (id !== lesson || !r.notes.includes(entry) || dialog.open) return;
  const skills = Object.entries({...graph.base, ...graph.changes})
    .filter(([key, node]) => node && /^s\d+$/.test(key));
  const decisions = entry.skillOverrides || {};
  function describe(key, name) {
    const detail = entry.skillEvidence?.[key];
    if (decisions[key]) return decisions[key].reason;
    if (detail) return detail.reason;
    if (entry.aiSkills?.[key]) return "旧版 AI 关联，未保存字幕依据";
    if (entry.text.includes(name)) return "笔记中提到了「" + name + "」";
    return "";
  }
  skills.sort(([a, x], [b, y]) => Number(!!describe(b,y.name)) - Number(!!describe(a,x.name)));
  modal("笔记的技巧关联", `<small>笔记编号 ${esc(entry.id)}</small>` +
    skills.map(([key, node]) => {
      const reason = describe(key, node.name);
      const cues = entry.skillEvidence?.[key]?.cues || [];
      const decision = decisions[key];
      return `<div class="entry"><label>${esc(node.name)} <select data-rule="${key}">
        <option value="auto">自动判断</option><option value="yes" ${decision?.include === true ? "selected" : ""}>手动关联</option>
        <option value="no" ${decision?.include === false ? "selected" : ""}>排除关联</option></select></label>
        ${reason ? "<p>" + esc(reason) + "</p>" : ""}
        ${cues.map(c => `<button data-cue-time="${Number(c.start)}">${fmt(c.start)}–${fmt(c.end)} · ${esc(c.text)}</button>`).join("")}</div>`;
    }).join("") + '<button class="primary" id="saveRules">保存关联</button>');
  all("[data-cue-time]").forEach(b => b.onclick = () => {
    dialog.close(); replay(Number(b.dataset.cueTime));
  });
  click("saveRules", () => {
    const rules = {};
    for (const select of all("[data-rule]")) {
      if (select.value === "auto") continue;
      const include = select.value === "yes";
      rules[select.dataset.rule] = {include, reason: include ? "由你手动确认关联" : "由你手动排除关联"};
    }
    entry.skillOverrides = rules;
    knowledge.updateNote(entry, lesson);
    save();
    dialog.close();
    panel();
  });
}
function notes() {
  filters.innerHTML = `<button id="newNote" class="border">${icon("plus")} 新建时间笔记</button>`;
  click("newNote", () => note());
  items.innerHTML =
    r.notes
      .map(
        (n, i) =>
          `<div class="entry"><div class="line"><button class="accent" data-n="${i}">${icon("play")} ${fmt(n.a)}${n.b ? " – " + fmt(n.b) : ""} · ${n.rate}×</button><div class="push"></div><button data-edit="${i}">${icon("pencil")}</button></div>${esc(n.text)}<div><button data-rules="${i}">关联依据与纠正</button><button data-infer="${i}" title="将笔记和附近字幕发送给百炼" ${noteRequests.has(n) ? "disabled" : ""}>AI 关联技巧</button><small>${esc(noteMessages.get(n) || (n.aiSkills ? "已完成技巧判断" : ""))}</small></div></div>`,
      )
      .join("") ||
    empty("在重点处按 N 记笔记");
  all("[data-n]").forEach(
    (b) =>
      (b.onclick = () => {
        const n = r.notes[b.dataset.n];
        replay(n.a, n.rate);
      }),
  );
  all("[data-rules]").forEach(b => b.onclick = () => manageSkills(r.notes[+b.dataset.rules], id));
  all("[data-infer]").forEach(b => b.onclick = () => associateNote(r.notes[+b.dataset.infer], id));
  all("[data-edit]").forEach(
    (b) => (b.onclick = () => note(r.notes[b.dataset.edit])),
  );
  foot.innerHTML = `本课 ${r.notes.length} 条笔记<button id="exportNotes">导出全部笔记</button>`;
  click("exportNotes", exportNotes);
}
function exportNotes() {
  download(
    "弦间练习笔记.md",
    L.filter((x) => row(x.id).notes?.length)
      .map(
        (x) =>
          "## " +
          x.name.slice(0, -4) +
          "\n\n" +
          row(x.id)
            .notes.map(
              (n) =>
                "- " +
                fmt(n.a) +
                (n.b ? " – " + fmt(n.b) : "") +
                " · " +
                n.rate +
                "× " +
                n.text,
            )
            .join("\n"),
      )
      .join("\n\n"),
  );
}
async function refreshSub() {
  const i = id;
  const data = await get("/sub/" + i).catch(() => ({ error: true, cues: [] }));
  if (i !== id) return;
  sub = data;
  cue = -1;
  if (tab === "subs") panel();
  sync(true);
}
function corrections() {
  return ((r.cloudEdits ??= {})[sub.source] ??= {});
}
function line(i) {
  return corrections()[i] || sub.cues[i][2];
}
// Look up a cue by media time, including after a seek or a rate change.
function cueIndex(t) {
  const cues = sub.cues || [];
  let low = 0,
    high = cues.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (cues[mid][0] <= t) low = mid + 1;
    else high = mid;
  }
  return low && t < cues[low - 1][1] ? low - 1 : -1;
}
let captionFrame;
function animateCaptions() {
  if (v.paused || v.ended) return;
  if (!v.seeking) sync();
  captionFrame = requestAnimationFrame(animateCaptions);
}
v.addEventListener("playing", () => {
  cancelAnimationFrame(captionFrame);
  animateCaptions();
});
v.addEventListener("pause", () => cancelAnimationFrame(captionFrame));
function sync(force = false) {
  const idx = cueIndex(v.currentTime);
  if (idx === cue && !force) return;
  cue = idx;
  el("caption").textContent = P.cc && cue >= 0 ? line(cue) : "";
  if (tab !== "subs") return;
  $("#items .on")?.classList.remove("on");
  const b = el("cue" + cue);
  if (b) {
    b.classList.add("on");
    if (autoScroll && !query)
      items.scrollTop +=
        b.getBoundingClientRect().top -
        items.getBoundingClientRect().top -
        items.clientHeight * 0.32;
  }
}
click("cc", () => {
  P.cc = !P.cc;
  paint();
  sync(true);
  save();
});
function subtitles() {
  const info = sub.error ? "字幕文件不可用" : sub.done ? "离线字幕 · " + sub.cues.length + " 句" : "读取中…";
  filters.innerHTML =
    search("搜索本课字幕") +
    `<div class="filters"><small>${info}</small><div class="push"></div><button id="follow" class="${autoScroll ? "on" : ""}">跟随</button></div>`;
  click("follow", () => {
    autoScroll = !autoScroll;
    el("follow").classList.toggle("on", autoScroll);
    sync(true);
  });
  bindSearch(filters, renderCues);
  renderCues();
  foot.innerHTML = `<button id="saveClip">${icon("orbit")} 收入知识宇宙</button><button id="srt" ${sub.cues?.length ? "" : "disabled"}>导出 SRT</button>`;
  click("saveClip",()=>{ v.pause();navigate("universe");knowledge.capture() });
  click("srt", () => {
    const stamp = (t) =>
      new Date(Math.round(t * 1000))
        .toISOString()
        .slice(11, 23)
        .replace(".", ",");
    download(
      l.name.slice(0, -4) + ".srt",
      sub.cues
        .map(
          ([a, b], i) => `${i + 1}\n${stamp(a)} --> ${stamp(b)}\n${line(i)}\n`,
        )
        .join("\n"),
    );
  });
}
items.onwheel = () => {
  if (tab === "subs") {
    autoScroll = false;
    el("follow").classList.remove("on");
  }
};
function renderCues() {
  items.innerHTML =
    sub.cues
      ?.map(([a], i) =>
        line(i).includes(query)
          ? `<div id="cue${i}" data-i="${i}" class="row cue"><small>${fmt(a)}</small><span>${esc(line(i))}</span><button title="校对">${icon("pencil")}</button></div>`
          : "",
      )
      .join("") ||
    empty(
      query
        ? "未找到匹配字幕"
        : sub.done
          ? "本课为演奏示范，没有讲话字幕"
          : sub.error ? "无法读取本地字幕，请检查字幕文件" : "正在读取离线字幕…",
    );
  all("#items .cue").forEach((x) => {
    const i = +x.dataset.i,
      [a] = sub.cues[i];
    x.onclick = (e) => {
      const btn = e.target.closest("button");
      if (btn === x.lastElementChild) {
        v.pause();
        edit("校对字幕 · " + fmt(a), line(i), (t) => {
          corrections()[i] = t;
          renderCues();
        });
      } else replay(a);
    };
  });
  icons();
  sync(true);
}
let audio, zoom = 1;
function sound() {
  audio ??= new AudioContext();
  audio.resume();
  return audio;
}
function tone(hz, duration) {
  const c = sound(),
    o = c.createOscillator(),
    g = c.createGain(),
    t = c.currentTime;
  o.frequency.value = hz;
  o.connect(g);
  g.connect(c.destination);
  g.gain.setValueAtTime(0.001, t);
  g.gain.linearRampToValueAtTime(0.13, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.001, t + duration);
  o.start();
  o.stop(t + duration);
  return o;
}
function resetView() {
  zoom = 1;
  updateView();
}
function updateView() {
  v.style.transformOrigin = "center";
  v.style.transform = `scale(${zoom})`;
  const button = el("zoom");
  button.title = zoom > 1 ? "恢复原大" : "放大 2×";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", String(zoom > 1));
  button.innerHTML = icon(zoom > 1 ? "zoom-out" : "zoom-in");
  icons();
}
function openMetronome() {
  const {body, cleanups} = practiceWindow("节拍器");
  body.classList.add("practice-controls");
  body.innerHTML = `<label><input type="number" min="30" max="240"> BPM</label>
    <select aria-label="每小节拍数">${[2, 3, 4, 6].map(n => `<option>${n}</option>`).join("")}</select>
    <button class="border">开始</button><b class="accent"></b>`;
  const bpm = body.querySelector("input"), beats = body.querySelector("select");
  const toggle = body.querySelector("button"), pulse = body.querySelector("b");
  bpm.value = P.bpm || 72;
  beats.value = 4;
  let timer;
  function stop() {
    clearInterval(timer);
    timer = null;
    toggle.textContent = "开始";
    pulse.textContent = "";
  }
  function startBeat() {
    stop();
    let beat = 0;
    P.bpm = Math.max(30, Math.min(240, Number(bpm.value) || 72));
    bpm.value = P.bpm;
    const hit = () => {
      tone(beat ? 800 : 1300, 0.085);
      pulse.textContent = "●".repeat(beat + 1);
      beat = (beat + 1) % Number(beats.value);
    };
    hit();
    timer = setInterval(hit, 60000 / P.bpm);
    toggle.textContent = "停止";
  }
  toggle.onclick = () => timer ? stop() : startBeat();
  bpm.onchange = beats.onchange = () => { if (timer) startBeat(); };
  cleanups.push(stop);
}
function openPitch() {
  const {body, cleanups} = practiceWindow("定音");
  body.classList.add("practice-controls");
  body.innerHTML = `<label>纯五度 · A4 <select><option value="442">442 Hz（第 5 课）</option><option value="440">440 Hz</option></select></label>`;
  const reference = body.querySelector("select");
  reference.value = P.hz || 442;
  let osc;
  function stop() { if (osc) osc.stop(); osc = null; }
  reference.onchange = () => { stop(); P.hz = Number(reference.value); save(); };
  ["G3", "D4", "A4", "E5"].forEach((name, i) => {
    const button = document.createElement("button");
    button.className = "border";
    button.textContent = name;
    button.onclick = () => { stop(); osc = tone(Number(reference.value) * 1.5 ** (i - 2), 4); };
    body.append(button);
  });
  cleanups.push(stop);
}
click("zoom", () => {
  zoom = zoom === 1 ? 2 : 1;
  updateView();
});
click("met", openMetronome);
click("pitch", openPitch);
click("tuner", openTuner);
click("monitor", openMonitor);
const courseScore = createCourseScoreController({
  video: v,
  player,
  getLesson: () => (l ? { id, title: l.title } : null),
  getCrop: () => {
    const crops = P.scoreCrops;
    if (!id || !crops || typeof crops !== "object" || Array.isArray(crops)) return null;
    return crops[id] || crops[String(id)] || null;
  },
  setCrop: (crop) => {
    if (!id) return;
    if (!P.scoreCrops || typeof P.scoreCrops !== "object" || Array.isArray(P.scoreCrops)) {
      P.scoreCrops = {};
    }
    P.scoreCrops[String(id)] = crop;
    save();
  },
  onPrepareCapture: () => {
    if (zoom > 1) resetView();
    if ($("main").classList.contains("wide")) $("main").classList.remove("wide");
    if (!v.paused) v.pause();
  },
  onJumpVideo: (lessonId, time) => {
    if (mode !== "studio") navigate("studio");
    if (lessonId && lessonId !== id) {
      load(lessonId, false, time);
    } else {
      jump(time);
      showControls();
    }
    toast(`已定位至 ${fmt(time)}`);
  },
  onToast: toast,
  onOpenScore: (scoreMode, ctx) => openScore(scoreMode, ctx),
  onRefresh: () => {
    if (tab === "scores") panel();
  },
});
click("capture-score", () => {
  if ($("main").classList.contains("wide")) $("main").classList.remove("wide");
  if (tab !== "scores") switchTab("scores");
  courseScore.captureNow();
});
click("score", ()=>openScore());
click("score-training", ()=>openScore("practice"));
const practiceMenu = el("practice-menu");
practiceMenu.hidden = navigator.userAgent.includes("XianjianStudio/");
el("practice-commands").addEventListener("click", (event) => {
  if (!event.target.closest("button")) return;
  practiceMenu.open = false;
  if (mode !== "studio") navigate("studio");
}, true);
document.addEventListener("click", (event) => {
  if (!practiceMenu.contains(event.target)) practiceMenu.open = false;
});
v.onmousemove = (e) => {
  if (zoom > 1) {
    const p = player.getBoundingClientRect();
    const u = (e.clientX - p.left) / p.width;
    v.style.transformOrigin = `${u * 100}% ${((e.clientY - p.top) / p.height) * 100}%`;
  }
};
function findText() {
  modal(
    "搜索全库字幕",
    `<label class="search">${icon("search")}<input type="search" id="term" placeholder="试试「换弓」「手型」"></label><div id="results"></div>`,
  );
  let timer;
  el("term").focus();
  el("term").oninput = (e) => {
    const q = e.target.value.trim();
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const hits = await get("/find?q=" + encodeURIComponent(q));
      if (el("term")?.value.trim() !== q) return;
      el("results").innerHTML =
        hits
          .map(
            ([i, t, text]) =>
              `<button class="row cue" data-hit="${i}" data-at="${t}"><small>${i} · ${fmt(t)}</small><span>${esc(text)}</span></button>`,
          )
          .join("") || empty("未找到匹配的字幕");
      all("[data-hit]").forEach(
        (b) =>
          (b.onclick = () => {
            dialog.close();
            navigate("studio");
            switchTab("subs");
            load(+b.dataset.hit, true, +b.dataset.at);
          }),
      );
    }, 250);
  };
}
const knowledge=atlas({page,esc,fmt,download,modal,dialog,icons,icon,library:L,
lessonNotes:(lesson)=>row(lesson).notes || [],
current:()=>({i:id,a:v.currentTime,b:Math.min(l.d,v.currentTime+20)}),
play:(c)=>{
 navigate("studio");switchTab("subs");load(c.i,true,c.a);
}});
function navigate(dest, topic) {
  mode = dest;
  query = "";
  filter = "全部";
  all("nav button").forEach((b) => b.classList.toggle("on", b.id === dest));
  $("main").hidden = dest !== "studio";
  page.hidden = dest === "studio";
  page.innerHTML = "";
  page.scrollTop = 0;
  if (dest === "studio") {
    panel();
    return;
  }
  v.pause();
  if(dest==="universe")return knowledge.open(topic);
  if (dest === "scorebook") {
    renderScoreBook(page, {
      icon,
      icons,
      library: L,
      onRecognize: () => openScore(),
      onToast: toast,
      onOpenImported: (id, scoreMode) => openImportedScoreFromBook(id, scoreMode, openScore),
      onOpenCourse: (lessonId, scoreMode) =>
        openCourseScoreFromBook(lessonId, scoreMode, {
          openScore,
          onJumpVideo: (targetLesson, time) => {
            if (mode !== "studio") navigate("studio");
            if (targetLesson && targetLesson !== id) load(targetLesson, false, time);
            else {
              jump(time);
              showControls();
            }
            toast(`已定位至 ${fmt(time)}`);
          },
          onSaved: (lessonId) => {
            courseScore.loadLessonState(lessonId, true).catch(() => {});
            if (tab === "scores") panel();
          },
        }),
      onOpenLesson: (lessonId) => {
        navigate("studio");
        load(lessonId);
        switchTab("scores");
      },
    }).catch((err) => {
      page.innerHTML = `<div class="empty">${esc(err.message || "无法打开乐谱册")}</div>`;
    });
    return;
  }
  if (dest === "library") {
    page.innerHTML = `<div class="line top"><h2>课程库　<small id="count"></small></h2><div class="push"></div><button class="border" id="findText">${icon("search")}搜全库字幕</button></div><br>${choices(true)}<div class="grid"></div>`;
    const draw = () => {
      const list = L.filter(matches);
      el("count").textContent =
        list.length + " 课 · " + fmt(list.reduce((sum, x) => sum + x.d, 0));
      cards($(".grid"), list, draw);
    };
    bindSearch(page, draw);
    draw();
    click("findText", findText);
  } else if (dest === "history") {
    const data = Array.from({ length: 7 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - 6 + i);
      return [day(d), S.days[day(d)] || 0];
    });
    const max = Math.max(60, ...data.map((x) => x[1]));
    const recent = L.filter((x) => row(x.id).seen).sort(
      (a, b) => row(b.id).seen - row(a.id).seen,
    );
    page.innerHTML = `<div class="line"><h2>学习记录</h2><div class="push"></div><button id="exportAll" class="border">导出笔记</button><button class="border" id="backup">备份记录</button></div>
  <div class="stats panel"><div>累计练习<b>${fmt(Object.values(S.days).reduce((a, b) => a + b, 0))}</b></div><div>学完课程<b><span id="history-completed-count">${completed()}</span> / 310</b></div><div>练习天数<b>${Object.values(S.days).filter((n) => n > 0).length}</b></div><div>笔记总数<b>${Object.values(S.rows).reduce((a, b) => a + b.notes.length, 0)}</b></div></div>
  <h2>最近七天</h2><div class="panel days">${data.map(([d, t]) => `<div><small>${fmt(t)}</small><i style="height:${Math.max(2, (110 * t) / max)}px"></i>${d.slice(5)}</div>`).join("")}</div>
  <h2>最近学习</h2><div class="grid"></div>`;
    click("exportAll", exportNotes);
    click("backup", () => {
      S.last = id;
      download("study.json", JSON.stringify(S));
    });
    if (recent.length) cards($(".grid"), recent);
    else $(".grid").innerHTML = empty("播放课程后会显示在这里");
  }
  icons();
}
for (const name of ["studio", "library", "universe", "history", "scorebook"])
  click(name, () => navigate(name));
click("today", () => navigate("history"));
click("help", () =>
  modal(
    "练习室快捷键",
    [
      ["空格", "播放 / 暂停"],
      ["← →", "后退 / 前进 5 秒"],
      ["↑ ↓", "调节音量"],
      ["， 。", "暂停并微调约一帧"],
      ["[ ]", "减速 / 加速（保调）"],
      ["N 或 ⌘⌥1", "记笔记"],
      ["S", "采集乐谱"],
      ["⌘⌥2", "节拍器"],
      ["⌘⌥3", "定音"],
      ["⌘⌥4", "音准台"],
      ["⌘⌥5", "声音趋势"],
      ["C / M", "字幕 / 静音"],
      ["F / T", "全屏 / 剧场模式"],
    ]
      .map(
        ([key, action]) =>
          `<div class="entry line"><b class="accent">${key}</b><div class="push"></div>${action}</div>`,
      )
      .join(""),
  ),
);
document.onkeydown = (e) => {
  const shortcut = {Digit1:"note", Digit2:"met", Digit3:"pitch", Digit4:"tuner", Digit5:"monitor"}[e.code];
  if (shortcut && e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey && !dialog.open) {
    e.preventDefault();
    if (!e.repeat) el(shortcut).click();
    return;
  }
  if (e.target.closest(".practice-window") && e.key !== "n") return;
  if (e.target.closest(".lesson-card button") && [" ", "Enter"].includes(e.key)) return;
  if (
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    dialog.open ||
    mode !== "studio" ||
    e.target.matches("textarea,input:not([type=range])")
  )
    return;
  const k = e.key.toLowerCase(),
    key = {
      n: "note",
      s: "capture-score",
      c: "cc",
      m: "mute",
      f: "full",
      t: "wide",
      "?": "help",
    }[k];
  if (key) {
    if (document.fullscreenElement && ["n", "?"].includes(k))
      document.exitFullscreen();
    el(key).click();
  } else if (k === " ") toggle();
  else if (k === "arrowleft" || k === "arrowright")
    jump(v.currentTime + (k === "arrowleft" ? -5 : 5));
  else if (k === "arrowup" || k === "arrowdown") {
    v.muted = false;
    P.volume = v.volume = Math.min(
      1,
      Math.max(0, v.volume + (k === "arrowup" ? 0.05 : -0.05)),
    );
    volume();
  } else if ([".", ",", "。", "，"].includes(k)) {
    v.pause();
    jump(v.currentTime + ("。.".includes(k) ? 1 : -1) / 24);
  } else if ("[]".includes(k)) {
    const s = el("rate");
    s.selectedIndex = Math.max(
      0,
      Math.min(s.length - 1, s.selectedIndex + (k === "]" ? 1 : -1)),
    );
    s.onchange();
    toast(s.value + "×");
  } else return;
  e.preventDefault();
  showControls();
};
function openLessonLink() {
  const match = location.hash.match(/^#lesson-(\d+)-points(?:-at-(\d+(?:\.\d+)?))?$/);
  if (!match || !L[Number(match[1])-1]) return false;
  tab = "points";
  if (mode !== "studio") navigate("studio");
  load(Number(match[1]), false, match[2] ? Number(match[2]) : null);
  return true;
}
window.addEventListener("hashchange", openLessonLink);
if (!openLessonLink()) load(S.last);
today();
playIcon();

