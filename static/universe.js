export function atlas({
  page,
  esc: E,
  fmt,
  download,
  modal,
  dialog,
  icons,
  icon,
  library,
  lessonNotes,
  current,
  play,
}) {
  let data,
    db,
    selected = null,
    filter = "",
    group = "",
    kind = "",
    back = [],
    pending,
    scroll = 0,
    offset = 0,
    undo = null,
    map = false;
  const el = (id) => document.getElementById(id),
    on = (id, f) => {
      if (el(id)) el(id).onclick = f;
    },
    types = "自测 任务 纠错 错误演示 画面 提醒 原则 比喻 练习 示范 讲解 待核实 笔记".split(" ");
  const entries = () => Object.entries(db),
    groups = () => [...new Set(Object.values(db).map((n) => n.group))];
  const opt = (value, text, valueNow) =>
    `<option value="${E(value)}" ${value === valueNow ? "selected" : ""}>${E(text)}</option>`;
  const stamp = (t) =>
    fmt(Math.floor(t)) +
    (t % 1 ? String(t.toFixed(3)).slice(-4).replace(/0+$/, "") : "");
  function unpack() {
    db = { ...data.base, ...data.changes };
    for (const k in db) if (!db[k]) delete db[k];
    indexNotes();
    if (!selected) selected = "l" + current().i;
    if (!db[selected]) selected = Object.keys(db)[0];
  }
  async function open(key) {
    if (!data) {
      page.innerHTML = "<p>正在读取本地知识库…</p>";
      try {
        pending ??= fetch("/universe").then((r) => r.json());
        data = await pending;
        unpack();
      } catch {
        pending = null;
        page.innerHTML = "本地知识库未载入，请重新打开。";
        return;
      }
    }
    if (page.hidden || !el("universe").classList.contains("on")) return;
    if (key && db[key]) go(key);
    else directory();
  }
  function directory() {
    const skills = entries().filter(([key]) => /^s\d+$/.test(key));
    page.innerHTML = `<section class="topic-directory"><div class="line"><h2>知识目录</h2><div class="push"></div><button id="atlas-detail" class="border">图谱与编辑</button></div>
      <label class="search">${icon("search")}<input type="search" placeholder="找知识点，例如揉弦" aria-label="找知识点"></label><div class="topic-groups"></div></section>`;
    const input = page.querySelector("input");
    function filterTopics() {
      const hits = skills.filter(([,n]) => (n.group+n.name).includes(input.value.trim()));
      page.querySelector(".topic-groups").innerHTML = [...new Set(hits.map(([,n]) => n.group))].map(group =>
        `<section><h3>${E(group)}</h3><div>${hits.filter(([,n]) => n.group === group).map(([key]) => jump(key)).join("")}</div></section>`
      ).join("") || "<p>没有找到这个知识点</p>";
      wire(page);
    }
    input.oninput = filterTopics;
    filterTopics();
    on("atlas-detail", draw);
    icons();
  }
  function go(key) {
    if (!db[key]) return;
    if (key !== selected) back.push(selected);
    selected = key;
    kind = "";
    offset = 0;
    map = false;
    if (/^s\d+$/.test(key)) topicLessons(key);
    else draw();
  }
  function topicLessons(key) {
    const topic = db[key];
    const lessons = new Map();
    for (const c of topic.cards) {
      if (!lessons.has(c.i)) lessons.set(c.i, []);
      lessons.get(c.i).push(c);
    }
    page.innerHTML = `<section class="topic-directory"><div class="line"><button id="topic-home" class="border">‹ 知识目录</button><div class="push"></div><button id="atlas-detail">关系图与卡片</button></div>
      <h2>${E(topic.name)}</h2><p>${E(topic.about)}</p>
      ${[...lessons].sort(([a],[b])=>a-b).map(([i,cards]) => `<section class="lesson-point"><h4>第 ${i} 课 · ${E(library[i-1].title)}</h4>
        ${cards.map(c => `<button data-lesson="${i}" data-time="${c.a}">▷ ${fmt(c.a)}　${E(c.q)}</button>`).join("")}</section>`).join("") || "<p>暂无关联片段</p>"}</section>`;
    on("topic-home", directory);
    on("atlas-detail", draw);
    page.querySelectorAll("[data-lesson]").forEach(b => b.onclick = () => play({i:Number(b.dataset.lesson),a:Number(b.dataset.time)}));
  }
  function jump(key) {
    return `<button class="uk-link" data-node="${key}" title="${E(db[key].name)}">${E(db[key].name)}</button>`;
  }
  function wire(root) {
    root
      .querySelectorAll("[data-node]")
      .forEach((b) => (b.onclick = () => go(b.dataset.node)));
  }
  let noteIndex = new Map();
  function notesFor(key) {
    return Array.from(noteIndex.get(key)?.values() || []);
  }
  const memberships = new Map();
  let targets = new Map();
  const normalize = (text) => text.normalize("NFKC").toLowerCase()
      .replace(/[’']/g, "").replace(/[\s·《》]/g, "");
  function indexNotes() {
    targets = new Map();
    const add = (key, label) => {
      const term = normalize(label);
      if (term.length < 2) return;
      if (!targets.has(term)) targets.set(term, new Set());
      targets.get(term).add(key);
    };
    for (const [key, node] of entries()) {
      if (!/^s\d+$/.test(key) && node.group !== "曲目") continue;
      add(key, node.name);
      if (node.group !== "曲目") continue;
      const parts = node.name.split(/\s*·\s*/);
      if (parts.length !== 2) continue;
      const [title, subtitle] = parts;
      if (/^第.+乐章$/.test(subtitle)) continue;
      if (subtitle === "主题" || /[a-z]/i.test(subtitle)) add(key, title);
      if (subtitle !== "主题") add(key, subtitle);
    }
    noteIndex.clear();
    memberships.clear();
    for (const lesson of library)
      for (const note of lessonNotes(lesson.id)) updateNote(note, lesson.id);
  }
  function updateNote(note, lessonId, removed = false) {
    if (!db) return;
    for (const key of memberships.get(note.id) || []) noteIndex.get(key)?.delete(note.id);
    memberships.delete(note.id);
    if (removed) return;
    const keys = new Set(["l" + lessonId]);
    const content = normalize(note.text);
    for (const [term, matches] of targets) {
      if (!content.includes(term)) continue;
      if (matches.size === 1) keys.add(matches.values().next().value);
      else {
        const local = [...matches].filter(key => db[key].cards.some(card => card.i === lessonId));
        if (local.length === 1) keys.add(local[0]);
      }
    }
    for (const key of Object.keys(note.aiSkills || {})) {
      if (db[key] && /^s\d+$/.test(key)) keys.add(key);
    }
    for (const [key, decision] of Object.entries(note.skillOverrides || {})) {
      if (!db[key]) continue;
      if (decision.include) keys.add(key);
      else keys.delete(key);
    }
    memberships.set(note.id, keys);
    for (const key of keys) {
      if (!noteIndex.has(key)) noteIndex.set(key, new Map());
      noteIndex.get(key).set(note.id, {...note, lesson: lessonId});
    }
  }
  function list() {
    let q = filter.trim().toLowerCase();
    const filtered = entries().filter(
      ([id, n]) =>
        (!group || n.group === group || (group === "@" && data.changes[id]) || (group === "#notes" && notesFor(id).length)) &&
        (!q ||
          [n.name, n.about, n.group].some((x) => x.toLowerCase().includes(q)) ||
          n.cards.some((c) => (c.q + c.t).toLowerCase().includes(q)) ||
          notesFor(id).some((note) => note.text.toLowerCase().includes(q))),
    );
    if (q)
      filtered.sort(
        (a, b) =>
          Number(b[1].name.toLowerCase().includes(q)) -
          Number(a[1].name.toLowerCase().includes(q)),
      );
    el("ucount").textContent = filtered.length + " 个节点";
    const r = el("ulist");
    r.innerHTML =
      filtered
        .map(
          ([id, n]) =>
            `<button data-node="${id}" class="${selected === id ? "chosen" : ""}"><i></i><span>${E(n.name)}</span><small>${data.changes[id] ? "已编辑" : n.cards.length}</small></button>`,
        )
        .join("") || "<p>没有匹配的内容</p>";
    wire(r);
    r.scrollTop = scroll;
    r.onscroll = () => (scroll = r.scrollTop);
    if (!filter && r.querySelector(".chosen")) {
      let a = r.querySelector(".chosen");
      if (
        a.offsetTop < r.scrollTop ||
        a.offsetTop > r.scrollTop + r.clientHeight - 35
      )
        r.scrollTop = a.offsetTop - 120;
    }
  }
  function diagram(n, next) {
    const left = n.needs.slice(0, 4),
      right = next.slice(0, 4);
    function side(ids, rev) {
      const x = rev ? 650 : 130;
      return ids
        .map((id, j) => {
          const y = 122 + (j - (ids.length - 1) / 2) * 47;
          const label = db[id].name;
          return `<path d="M390 122 C${rev ? 555 : 225} 122 390 ${y} ${x} ${y}" fill="none" stroke="${rev ? "#ae93ec" : "#7bcbbf"}" opacity=".58" stroke-width="1.6"/><g data-node="${id}" tabindex="0" role="button"><title>${E(label)}</title><rect x="${x - 106}" y="${y - 20}" width="212" height="40" rx="20"/><text x="${x}" y="${y + 6}">${E(label.slice(0, 9) + (label.length > 9 ? "…" : ""))}</text></g>`;
        })
        .join("");
    }
    let title = n.name.slice(0, 6) + (n.name.length > 6 ? "…" : "");
    return `<svg class="umap" viewBox="0 -16 780 260"><defs><radialGradient id="ug"><stop stop-color="#70509b"/><stop offset="1" stop-color="#392856"/></radialGradient></defs>
 ${Array.from({ length: 88 }, (_, j) => `<circle cx="${(j * 173) % 780}" cy="${(j * j * 11) % 244}" r="${j % 3 === 0 ? 1.4 : 0.85}" fill="#dec9ff" opacity=".25"/>`).join("")}
 <g fill="none" stroke="#b69af5" opacity=".22"><circle cx="390" cy="122" r="91"/><circle cx="390" cy="122" r="78" stroke-dasharray="2 5"/><ellipse cx="390" cy="122" rx="156" ry="40" transform="rotate(-22 390 122)"/></g>
 <circle cx="501" cy="63" r="4" fill="#86e0cd"/><circle cx="299" cy="122" r="3" fill="#f8d199"/>
 ${side(left, false)}${side(right, true)}
 <circle cx="390" cy="122" r="67" fill="url(#ug)" stroke="#b795ec"/>
 <text x="390" y="115" style="font-size:${title.length > 5 ? 16 : 22}px;font-weight:600">${E(title)}</text>
 <text x="390" y="143" style="fill:#d9bffd;font-size:17px">${n.cards.length} 个片段</text>
 <text x="130" y="14" style="fill:#8fdac9">${/^l[0-9]+$/.test(selected) ? '所属主题' : '建议先学'} · ${n.needs.length}</text><text x="650" y="14" style="fill:#d5b7ff">进阶与应用 · ${next.length}</text></svg>`;
  }
  function draw() {
    let n = db[selected],
      next = entries()
        .filter(([k, x]) => x.needs.includes(selected))
        .map((x) => x[0]);
    const gr = groups();
    const notes = notesFor(selected);
    page.innerHTML = `<section class="ua"><div class="line utop"><button id="topic-home" class="border">‹ 知识目录</button><small>课程大脑 · ${entries().length} 个节点</small><div class="push"></div>
 <button class="border accent" id="ureading">${icon("book-open")} 逐句精读</button>
 <button id="uundo" ${undo ? "" : "disabled"}>${icon("undo-2")} 撤销</button><button id="ubackup" title="包含全部节点、关系和卡片">${icon("download")} 备份</button><button id="uimport">恢复</button><input id="ufile" type="file" accept=".json" hidden>
 <button id="unew" class="primary">${icon("plus")} 新建节点</button></div>
 <div class="ugrid"><section class="uside">
 <label class="search">${icon("search")}<input type="search" id="uquery" value="${E(filter)}" placeholder="搜技巧、曲目、字幕…"></label>
 <div class="line"><select id="ugroup">${opt("", "全部领域", group) + opt("@", "我的修改", group) + opt("#notes", "有我的笔记", group) + gr.map((g) => opt(g, g, group)).join("")}</select><small id="ucount"></small></div>
 <div id="ulist"></div></section>
 <section class="umain">
 <div class="line uhead"><button id="uback" title="上一节点" ${back.some((k) => db[k]) ? "" : "disabled"}>${icon("arrow-left")}</button><small>${E(n.group)}　/　${data.changes[selected] ? "我的修改" : "本地整理"}</small><div class="push"></div><button id="ucurrent">当前课</button><button id="uedit" class="border">${icon("pencil")} 编辑节点</button></div>
 <h2>${E(n.name)}</h2><p class="uabout">${E(n.about)}</p>
 <div class="uvisual">${diagram(n, next)}</div>
 <details class="uall" ${map ? "open" : ""}><summary>全部关系 · ${n.needs.length + next.length}</summary><small>建议先学 / 所属主题</small><div>${n.needs.map(jump).join("") || "无"}</div><small>进阶与应用</small><div>${next.map(jump).join("") || "无"}</div></details>
 ${notes.length ? `<section aria-label="我的时间笔记"><h3>${/^l\d+$/.test(selected) ? "我的时间笔记" : "内容关联的笔记"} · ${notes.length}</h3>${notes.map((note, index) =>
   `<div class="entry"><button class="accent" data-study-note="${index}">${icon("play")} 第 ${note.lesson} 课 · ${fmt(note.a || 0)}</button><span style="white-space:pre-wrap">${E(note.text)}</span></div>`).join("")}</section>` : ""}
 <div class="line"><h3>学习卡片</h3><div class="push"></div><button class="accent" id="uadd">${icon("plus")} 添加片段</button></div>
 <div id="utypes"></div><div id="ucards"></div></section></div></section>`;
    icons();
    on("topic-home", directory);
    list();
    wire(page.querySelector(".umain"));
    renderCards();
    page.querySelectorAll("[data-study-note]").forEach((button) => {
      const note = notes[Number(button.dataset.studyNote)];
      button.onclick = () => play({i: note.lesson, a: note.a || 0});
    });
    page.querySelectorAll("svg [data-node]").forEach(
      (g) =>
        (g.onkeydown = (e) => {
          if (e.key === "Enter") go(g.dataset.node);
        }),
    );
    page.querySelector(".uall").ontoggle = (e) => (map = e.target.open);
    el("uquery").oninput = (e) => {
      filter = e.target.value;
      scroll = 0;
      list();
    };
    el("ugroup").onchange = (e) => {
      group = e.target.value;
      scroll = 0;
      list();
    };
    on("uback", () => {
      while (back.length) {
        let k = back.pop();
        if (db[k]) {
          selected = k;
          kind = "";
          offset = 0;
          draw();
          break;
        }
      }
    });
    on("ureading", async () => {
      const anchor = el("ureading");
      try {
        const { readingView } = await import("./reading.js");
        if (anchor.isConnected) readingView({page, E, fmt, play, draw, lesson: /^l[0-9]+$/.test(selected) ? +selected.slice(1) : current().i});
      } catch {
        anchor.textContent = "精读模块未加载，请重启本地服务";
      }
    });
    on("ucurrent", () => go("l" + current().i));
    on("uedit", () => editNode(selected));
    on("unew", () => editNode(null));
    on("uadd", () => editCard(selected, -1));
    on("ubackup", () =>
      download(
        "弦间-知识宇宙.json",
        JSON.stringify({ format: "violin-1", nodes: db }),
      ),
    );
    on("uundo", () => save(undo, selected));
    on("uimport", () => el("ufile").click());
    el("ufile").onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        if (file.size > 22000000) throw Error();
        const b = JSON.parse(await file.text());
        if (
          b.format !== "violin-1" ||
          !b.nodes ||
          Array.isArray(b.nodes) ||
          typeof b.nodes !== "object" ||
          Object.values(b.nodes).some((n) => !n)
        )
          throw Error();
        const changes = Object.fromEntries(
          [...new Set([...Object.keys(data.base), ...Object.keys(b.nodes)])]
            .filter(
              (k) =>
                JSON.stringify(data.base[k]) !== JSON.stringify(b.nodes[k]),
            )
            .map((k) => [k, b.nodes[k] ?? null]),
        );
        if (
          confirm(
            "恢复备份中的 " +
              Object.keys(b.nodes).length +
              " 个节点？现有版本会自动备份。",
          )
        )
          await save(changes, selected);
      } catch {
        alert("无法读取此知识库备份。");
      } finally {
        e.target.value = "";
      }
    };
  }
  function renderCards() {
    const cards = db[selected].cards;
    const options = ["", ...types.filter((t) => cards.some((c) => c.k === t))];
    if (!options.includes(kind)) kind = "";
    el("utypes").innerHTML = options
      .map(
        (k) =>
          `<button data-kind="${k}" class="${kind === k ? "on" : ""}">${k || "全部"} ${k ? cards.filter((c) => c.k === k).length : cards.length}</button>`,
      )
      .join("");
    el("utypes")
      .querySelectorAll("button")
      .forEach(
        (b) =>
          (b.onclick = () => {
            kind = b.dataset.kind;
            offset = 0;
            renderCards();
          }),
      );
    const rows = cards
      .map((c, j) => [c, j])
      .filter(([c]) => !kind || c.k === kind);
    if (offset >= rows.length) offset = 0;
    el("ucards").innerHTML =
      rows
        .slice(0, offset + 12)
        .map(
          ([c, j]) => `<section class="ucard">
 <div class="line"><small title="${E(library[c.i - 1].title)}">${c.k}　·　第 ${c.i} 课　${fmt(c.a)} – ${fmt(c.b)}</small><div class="push"></div><button data-edit="${j}" title="编辑卡片">${icon("pencil")}</button></div>
 <h4>${E(c.q)}</h4>
 ${c.k === "自测" ? "<details><summary>想好后看答案</summary>" : ""}<p>${E(c.t)}</p>${c.k === "自测" ? "</details>" : ""}
 ${["自测","任务","纠错","画面","错误演示"].includes(c.k) && !c.q.startsWith("字幕初筛") ? `<details data-evidence="${j}"><summary>核对本段字幕</summary><p></p></details>` : ""}
 <div class="line"><button data-play="${j}" class="accent">${icon("play")} 回到原课</button></div></section>`,
        )
        .join("") || "<p>还没有卡片，添加一段原课或你的练习心得。</p>";
    if (rows.length > offset + 12)
      el("ucards").insertAdjacentHTML(
        "beforeend",
        '<button class="border" id="umore">继续展开</button>',
      );
    el("ucards").querySelectorAll("[data-evidence]").forEach((block) => {
      block.ontoggle = async () => {
        if (!block.open) return;
        const c = cards[Number(block.dataset.evidence)];
        const body = block.querySelector("p");
        body.textContent = "读取中…";
        try {
          const response = await fetch("/sub/" + c.i);
          const sub = await response.json();
          if (!sub.done) throw Error();
          body.textContent = sub.cues
            .filter(([a,b]) => a < c.b && b > c.a)
            .map(([a,,t]) => fmt(a) + "　" + t).join("\n") ||
            "本段没有讲话字幕，请结合原课画面核对。";
        } catch {
          body.textContent = "未能读取字幕，请重新展开。";
        }
      };
    });
    on("umore", () => {
      offset += 12;
      renderCards();
    });
    el("ucards")
      .querySelectorAll("button")
      .forEach((b) => {
        const { edit, play: p } = b.dataset;
        if (edit != null) b.onclick = () => editCard(selected, +edit);
        if (p != null) b.onclick = () => play(cards[p]);
      });
    icons();
  }
  let saving = false;
  async function save(changes, key) {
    if (saving) return;
    saving = true;
    try {
      const r = await fetch("/universe", {
        method: "POST",
        body: JSON.stringify({ revision: data.revision, changes }),
      });
      if (!r.ok) throw Error("无法保存，请检查本地服务或备份大小");
      const result = await r.json();
      if (result.error) throw Error(result.error);
      undo = data.changes;
      data.revision = result.revision;
      data.changes = changes;
      unpack();
      if (dialog.open) dialog.close();
      selected = db[key] ? key : selected;
      kind = "";
      offset = 0;
      filter = "";
      group = "";
      draw();
    } catch (e) {
      alert(e.message);
    } finally {
      saving = false;
    }
  }
  function actions(remove = false) {
    return `<div class="line uactions">${remove ? '<button class="udanger" id="udel">删除</button>' : ""}<div class="push"></div><button id="ucancel">取消</button><button id="uok" class="primary">保存</button></div>`;
  }
  function val(id) {
    return el(id).value.trim();
  }
  function editNode(key) {
    const n = db[key] || {
      name: "",
      group: "我的知识",
      about: "",
      needs: [],
      cards: [],
    };
    let needs = [...n.needs];
    modal(
      key ? "编辑知识节点" : "新建知识节点",
      `<section class="uform">
 <label>名称<input id="uname" maxlength="200" value="${E(n.name)}"></label>
 <label>领域<input id="ug" list="ugroups" maxlength="30" value="${E(n.group)}"><datalist id="ugroups">${groups()
   .map((g) => opt(g, g))
   .join("")}</datalist></label>
 <label>学习目标与个人理解<textarea id="uabout" rows="4" maxlength="5000">${E(n.about)}</textarea></label>
 <label>先修节点或所属主题<input id="uedge" placeholder="输入名称、课号筛选"></label><select id="ureq"></select><div id="uconnected"></div>
 ${actions(!!key)}</section>`,
    );
    function show() {
      const q = val("uedge").toLowerCase();
      el("ureq").innerHTML =
        opt("", "选择要连接的节点…") +
        entries()
          .filter(
            ([k, x]) =>
              k !== key &&
              !needs.includes(k) &&
              x.name.toLowerCase().includes(q),
          )
          .map(([k, x]) => opt(k, x.name))
          .join("");
      el("uconnected").innerHTML = needs
        .map(
          (k) =>
            `<button data-remove="${k}" title="移除关系">${E(db[k].name)} ×</button>`,
        )
        .join("");
      el("uconnected")
        .querySelectorAll("button")
        .forEach(
          (b) =>
            (b.onclick = () => {
              needs = needs.filter((x) => x !== b.dataset.remove);
              show();
            }),
        );
    }
    show();
    el("uedge").oninput = show;
    el("ureq").onchange = (e) => {
      if (e.target.value) needs.push(e.target.value);
      el("uedge").value = "";
      show();
    };
    on("ucancel", () => dialog.close());
    on("uok", () => {
      const id = key || "x" + crypto.randomUUID();
      save(
        {
          ...data.changes,
          [id]: {
            ...n,
            name: val("uname"),
            group: val("ug"),
            about: val("uabout"),
            needs,
          },
        },
        id,
      );
    });
    on("udel", () => {
      const linked = entries().filter(([k, x]) => x.needs.includes(key));
      if (
        !confirm(
          "删除此节点及其 " +
            n.cards.length +
            " 张卡片，并解除 " +
            linked.length +
            " 条引用？原视频和字幕不变。",
        )
      )
        return;
      const changes = { ...data.changes };
      if (data.base[key]) changes[key] = null;
      else delete changes[key];
      for (const [k, x] of linked)
        changes[k] = { ...x, needs: x.needs.filter((t) => t !== key) };
      save(changes, key);
    });
  }
  function readTime(s) {
    let fields = s.trim().split(":");
    if (
      fields.length > 3 ||
      !fields.every(
        (f, j) =>
          /^\d+(\.\d+)?$/.test(f) &&
          (!j || Number(f) < 60) &&
          (j === fields.length - 1 || !f.includes(".")),
      )
    )
      return NaN;
    return fields.reduce((a, t) => a * 60 + Number(t), 0);
  }
  function editCard(key, j, fromPlayer = false) {
    const orig = db[key].cards[j];
    const c = orig || { ...current(), k: "笔记", q: "", t: "" };
    if (!orig && !fromPlayer && /^l\d+$/.test(key) && +key.slice(1) !== c.i) {
      c.i = +key.slice(1);
      c.a = 0;
      c.b = Math.min(library[c.i - 1].d, 30);
    }
    const choices = (arr, k) => arr.map(([v, x]) => opt(v, x, k)).join("");
    modal(
      orig ? "编辑学习卡片" : "收入知识宇宙",
      `<section class="uform">
 <label>所属节点<select id="udest">${choices(
   entries().map(([k, x]) => [k, x.name]),
   key,
 )}</select></label>
 <label>类型<select id="utype">${choices(
   types.map((x) => [x, x]),
   c.k,
 )}</select></label>
 <label>标题或问题<input id="uq" maxlength="300" value="${E(c.q)}"></label>
 <label>要点或答案<textarea id="ut" maxlength="5000" rows="4">${E(c.t)}</textarea></label>
 <label>来源<select id="usrc">${choices(
   library.map((x) => [x.id, x.id + " · " + x.title]),
   c.i,
 )}</select></label>
 <div class="line"><label>起点<input id="ua" value="${stamp(c.a)}"></label><label>终点<input id="ub" value="${stamp(c.b)}"></label></div>
 <small>可填秒数或 分:秒　·　<button id="ufill">摘取这段字幕</button></small>
 ${actions(!!orig)}</section>`,
    );
    el("usrc").onchange = () => {
      el("ua").value = "00:00";
      el("ub").value = stamp(Math.min(30, library[+val("usrc") - 1].d));
    };
    on("ufill", async () => {
      const box = el("ut"),
        a = readTime(val("ua")),
        b = readTime(val("ub"));
      if (box.value && !confirm("用原字幕替换卡片正文？")) return;
      const s = await fetch("/sub/" + val("usrc")).then((x) => x.json());
      const t = s.cues
        .filter(([x, y]) => y > a && x < b)
        .map((x) => x[2])
        .join(" ");
      if (!t) return alert("这个时间段没有字幕。");
      box.value = t.slice(0, 5000);
    });
    on("ucancel", () => dialog.close());
    function submit(remove) {
      const dest = remove ? key : val("udest");
      const changes = { ...data.changes };
      const n = structuredClone(db[key]);
      if (orig) n.cards.splice(j, 1);
      changes[key] = n;
      if (!remove) {
        const target = dest === key ? n : structuredClone(db[dest]);
        const a = readTime(val("ua")),
          b = readTime(val("ub"));
        if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b)
          return alert("请检查起止时间");
        target.cards.push({
          k: val("utype"),
          i: +val("usrc"),
          q: val("uq"),
          t: val("ut"),
          a,
          b,
        });
        target.cards.sort((x, y) => x.i - y.i || x.a - y.a);
        changes[dest] = target;
        if (!orig && dest !== key) {
          if (data.changes[key]) changes[key] = data.changes[key];
          else delete changes[key];
        }
      }
      save(changes, dest);
    }
    on("uok", () => submit(false));
    on("udel", () => {
      if (confirm("删除这张卡片？原字幕不会改变。")) submit(true);
    });
  }
  return {
    updateNote,
    open,
    async capture() {
      await pending;
      if (data && el("uadd")) editCard(selected, -1, true);
    },
  };
}
