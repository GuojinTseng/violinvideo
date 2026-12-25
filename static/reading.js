export async function readingView({page, E, fmt, play, draw, lesson}) {
  page.innerHTML = `<section class="ua" id="reading">
    <div class="line utop"><button id="rclose">← 知识宇宙</button><h2>逐句精读</h2><small id="rstats">读取中…</small></div>
    <div class="ugrid"><section class="uside">
      <select id="rmode" aria-label="浏览方式"><option value="topic">跨课对照</option><option value="lesson">按课阅读</option><option value="entity">知识实体</option></select>
      <input type="search" id="rquery" placeholder="搜索课号、标题或实体">
      <div id="rlist"></div></section>
      <section class="umain"><div class="line"><button id="rback" disabled>← 上一步</button><button id="rhere">当前课</button></div>
      <div id="rcontent" aria-live="polite"></div></section></div></section>`;
  const root = page.querySelector("#reading"), el = id => root.querySelector("#" + id);
  el("rclose").onclick = draw;
  async function fetchData(url) {
    const res = await fetch(url, {cache:"no-store"});
    if (!res.ok) throw Error();
    return res.json();
  }
  let data;
  try { data = await fetchData("/reading"); }
  catch { el("rstats").textContent = "数据库读取失败，请检查本地服务。"; return; }
  const {progress:[done, total], lessons, topics, entities, count} = data;
  el("rstats").textContent = `${done.toLocaleString()} / ${total.toLocaleString()} 条字幕 · ${entities.length} 个实体 · ${count} 条关系证据`;
  const index = {
    topic: topics.map(([id,title,note])=>[String(id),title,note]),
    lesson: lessons.map(([id,n,m])=>[String(id),String(id).padStart(3,"0")+" · "+(m ? (n ? n+"/"+m+" 条" : "尚未精读") : "无讲话字幕"),""]),
    entity: entities.map(([key,type,name])=>[key,name,type]),
  };
  const types = new Map(entities.map(([id,type,name])=>[id,[type,name]]));
  const mode = el("rmode"), query = el("rquery"), list = el("rlist"), content = el("rcontent");
  let current, serial=0;
  const stack=[];
  function menu() {
    const needle = query.value.trim().toLowerCase();
    const matches = index[mode.value].filter(([,title,note])=>(title+" "+note).toLowerCase().includes(needle));
    if (needle) {
      const rank = ([,title]) => title.toLowerCase() === needle ? 0 : title.toLowerCase().includes(needle) ? 1 : 2;
      matches.sort((a,b) => rank(a) - rank(b));
    }
    list.innerHTML = "";
    let size=0;
    function more() {
      list.querySelector(".rmore")?.remove();
      for (const [key,title,note] of matches.slice(size,size+80)) {
        const b=document.createElement("button");
        b.textContent=(mode.value==="entity" ? note+" · " : "")+title;
        b.classList.toggle("chosen",current?.key===key && current.mode===mode.value);
        b.onclick=()=>open(mode.value,key);
        list.append(b);
      }
      size+=80;
      if (matches.length>size) {
        const b=document.createElement("button");
        b.className="rmore"; b.textContent="更多结果"; b.onclick=more; list.append(b);
      }
    }
    more();
    if (!matches.length) list.textContent="暂无匹配，试试其他名称或浏览方式。";
  }
  function token(key) {
    const [type,name] = types.get(key) || ["实体",key.slice(1)];
    return `<button title="${E(type)}" data-entity="${E(key)}">${E(name)}</button>`;
  }
  function card(c,j) {
    return `<section class="ucard"><div class="line"><small>第 ${c.i} 课 · 第 ${c.cues[0][0]}–${c.cues.at(-1)[0]} 条 · ${fmt(c.a)}–${fmt(c.b)} · ${E(c.kind)}</small></div>
    <p>${E(c.note)}</p>
    ${c.edges.map(([s,p,o,scope])=>`<div class="rpair">${token(s)}<span>${E(p)} →</span>${token(o)}${scope ? `<small>条件 · ${E(scope)}</small>` : ""}</div>`).join("")}
    <details><summary>核对原始字幕</summary>${c.cues.map(([num,a,t])=>`<div class="rline"><small>${num}　${fmt(a)}</small> ${E(t)}</div>`).join("")}</details>
    <div class="line"><button data-source="${j}" class="accent">回到原课</button></div></section>`;
  }
  async function open(section,key,remember=true) {
    const item=index[section].find(x=>x[0]===key);
    if (!item) return;
    if (remember && current && (section!==current.mode || current.key!==key)) stack.push(current);
    current={mode:section,key};
    el("rback").disabled=!stack.length;
    if (mode.value!==section) { mode.value=section; query.value=""; }
    const top=list.scrollTop; menu(); list.scrollTop=top;
    const n=++serial;
    content.innerHTML=`<h2>${section==="lesson" ? "课程 " : ""}${E(item[1])}</h2><p class="uabout">${E(item[2])}</p>`;
    root.querySelector(".umain").scrollTop = 0;
    try {
      const rows=await fetchData("/reading?"+new URLSearchParams({mode:section,key}));
      if (n!==serial) return;
      content.insertAdjacentHTML("beforeend",rows.map(card).join("") || "<p>本课暂无逐句精读记录。</p>");
      content.onclick = e=>{
        const b=e.target.closest("button");
        if (!b) return;
        const {entity,source}=b.dataset;
        if (entity) { query.value=""; open("entity",entity); }
        else if (source!=null) play(rows[source]);
      };
    } catch { if (n===serial) content.insertAdjacentHTML("beforeend","<p>未能读取证据，请重试。</p>"); }
  }
  query.oninput=menu;
  mode.onchange=()=>{query.value="";menu();};
  el("rhere").onclick=()=>{query.value="";open("lesson",String(lesson));};
  el("rback").onclick=()=>{const old=stack.pop(); query.value="";open(old.mode,old.key,false);};
  if(lessons[lesson-1]?.[1]) open("lesson",String(lesson));
  else open("topic",index.topic[0][0]);
}
