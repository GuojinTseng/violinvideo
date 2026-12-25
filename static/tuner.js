const A4 = 442;
const IN_TUNE_CENTS = 16;
const DEGREES_PER_CENT = 1.6;
const NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
const MAJOR = [[0,1],[2,9/8],[4,5/4],[5,4/3],[7,3/2],[9,5/3],[11,15/8]];
const MINOR = [[0,1],[2,9/8],[3,6/5],[5,4/3],[7,3/2],[8,8/5],[10,9/5]];
// One fixed 5-limit chromatic reference, with semitone targets measured from A.
const CHROMATIC = [1, 16/15, 9/8, 6/5, 5/4, 4/3, 45/32, 3/2, 8/5, 5/3, 9/5, 15/8];
const STRINGS = [55, 62, 69, 76];
const mod = (n, by) => ((n % by) + by) % by;
const midiHz = midi => A4 * 2 ** ((midi - 69) / 12);
const name = midi => NAMES[mod(midi, 12)] + (Math.floor(midi / 12) - 1);
function degreeName(tonic, degree, midi) {
  const letters = "CDEFGAB";
  const natural = [0, 2, 4, 5, 7, 9, 11];
  const letter = mod(letters.indexOf(NAMES[tonic][0]) + degree, 7);
  const alteration = mod(midi - natural[letter] + 6, 12) - 6;
  return letters[letter] + (alteration > 0 ? "♯".repeat(alteration) : "♭".repeat(-alteration))
    + (Math.floor((midi - alteration) / 12) - 1);
}
export const centsBetween = (hz, reference) => 1200 * Math.log2(hz / reference);

export function targets(mode, tonic = 9) {
  if (mode === "chromatic") {
    return Array.from({length: 49}, (_, i) => {
      const midi = 52 + i;
      const offset = midi - 69;
      return {midi, hz: A4 * CHROMATIC[mod(offset, 12)] * 2 ** Math.floor(offset / 12)};
    });
  }
  if (mode === "strings") return STRINGS.map((midi, i) => ({midi, hz: A4 * (3/2) ** (i - 2)}));
  const intervals = mode === "minor" ? MINOR : MAJOR;
  const root = 60 + tonic;
  const aDegree = intervals.find(([offset]) => mod(tonic + offset, 12) === 9);
  // If A belongs to the scale, align its scale degree with the A4 reference.
  // Otherwise place the tonic by pure fifths relative to A.
  const steps = Array.from({length: 12}, (_, i) => i - 6).find(i => mod(9 + 7*i, 12) === tonic);
  const fifthRoot = A4 * (3/2) ** steps;
  const rootHz = aDegree ? A4 / (aDegree[1] * 2 ** ((69 - root - aDegree[0]) / 12))
    : fifthRoot * 2 ** Math.round(Math.log2(midiHz(root) / fifthRoot));
  return intervals.flatMap(([offset, ratio], degree) => [-2,-1,0,1,2,3].map(octave => {
    const midi = root + offset + 12*octave;
    return {midi, hz: rootHz * ratio * 2 ** octave, label: degreeName(tonic, degree, midi)};
  })).filter(({midi}) => midi >= 54 && midi <= 100).sort((a,b) => a.midi - b.midi);
}

export function detectPitch(samples, rate, work) {
  const minLag = Math.ceil(rate / 2700);
  const maxLag = Math.floor(rate / 165);
  const width = samples.length - maxLag;
  if (width <= 0 || work.length <= maxLag) return null;
  let mean = 0;
  for (const sample of samples) mean += sample;
  mean /= samples.length;
  let energy = 0;
  for (const sample of samples) energy += (sample - mean) ** 2;
  if (energy / samples.length < 0.000016) return null;
  let sum = 0;
  work[0] = 1;
  for (let lag = 1; lag <= maxLag; lag++) {
    let diff = 0;
    for (let i = 0; i < width; i++) {
      const delta = samples[i] - samples[i + lag];
      diff += delta * delta;
    }
    sum += diff;
    work[lag] = sum ? diff * lag / sum : 1;
    if (lag > minLag && work[lag - 1] < 0.15 && work[lag - 1] <= work[lag - 2] && work[lag - 1] <= work[lag]) {
      const p = lag - 1;
      const curvature = work[p - 1] + work[p + 1] - 2 * work[p];
      const offset = curvature > 0 ? (work[p - 1] - work[p + 1]) / (2*curvature) : 0;
      return rate / (p + offset);
    }
  }
  return null;
}

// All microphone tools share one capture, without playing the input back.
export function levelDb(samples) {
  let sum = 0, squares = 0;
  for (const sample of samples) {
    sum += sample;
    squares += sample * sample;
  }
  const rms = Math.sqrt(Math.max(0, squares / samples.length - (sum / samples.length) ** 2));
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}

export function pitchReading(measured, options, fixedMidi, mode) {
  if (!measured || !options.length) return null;
  const fixed = fixedMidi !== "" && fixedMidi != null
    ? options.find(t => t.midi === Number(fixedMidi)) : null;
  const best = fixed || options.reduce((a,b) =>
    Math.abs(centsBetween(measured, a.hz)) <= Math.abs(centsBetween(measured, b.hz)) ? a : b);
  const cents = centsBetween(measured, best.hz);
  const outside = !fixed && mode !== "chromatic" && Math.abs(cents) > 55;
  const detected = Math.round(69 + 12 * Math.log2(measured / A4));
  return {cents, outside, best, label: outside ? name(detected) : best.label || name(best.midi)};
}

export function microphoneHub() {
  const clients = new Set(), listeners = new Set();
  let context, stream, input, timer, generation = 0, starting = false;
  let deviceId = "";
  const source = () => ({deviceId, busy:clients.size > 0,
    label:stream?.getAudioTracks()[0]?.label || "", listening:!!stream});
  const notify = () => listeners.forEach(listener => listener(source()));
  function selectDevice(id) {
    if (clients.size) return false;
    deviceId = id;
    notify();
    return true;
  }
  async function devices() {
    const all = await navigator.mediaDevices?.enumerateDevices?.() || [];
    return all.filter(device => device.kind === "audioinput");
  }
  function release() {
    generation++;
    starting = false;
    clearInterval(timer);
    input?.disconnect();
    stream?.getTracks().forEach(track => track.stop());
    context?.close().catch(() => {});
    context = stream = input = null;
    notify();
  }
  function fail(message) {
    const active = [...clients];
    clients.clear();
    release();
    active.forEach(client => client.status("off", message));
  }
  async function start(client) {
    if (clients.has(client)) return;
    clients.add(client);
    notify();
    if (stream) { client.status("on", "正在监听"); return; }
    client.status("pending", "等待麦克风授权…");
    if (starting) return;
    starting = true;
    const run = ++generation;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("unavailable");
      context = new AudioContext();
      await context.resume();
      if (run !== generation) return;
      const capture = await navigator.mediaDevices.getUserMedia({audio: {
        echoCancellation:false, noiseSuppression:false, autoGainControl:false,
        ...(deviceId ? {deviceId:{exact:deviceId}} : {}),
      }, video:false});
      if (run !== generation) { capture.getTracks().forEach(track => track.stop()); return; }
      stream = capture;
      starting = false;
      notify();
      capture.getAudioTracks()[0].addEventListener("ended", () => {
        if (run === generation) fail("麦克风已断开");
      });
      const analyzer = context.createAnalyser();
      analyzer.fftSize = 2048;
      input = context.createMediaStreamSource(capture);
      input.connect(analyzer);
      const buffer = new Float32Array(analyzer.fftSize);
      const work = new Float64Array(Math.floor(context.sampleRate / 165) + 1);
      let estimates = [];
      clients.forEach(c => c.status("on", "正在监听"));
      timer = setInterval(() => {
        analyzer.getFloatTimeDomainData(buffer);
        const estimate = detectPitch(buffer, context.sampleRate, work);
        if (!estimate) estimates = [];
        else {
          if (estimates.length && Math.abs(centsBetween(estimate, estimates.at(-1))) > 100) estimates = [];
          estimates.push(estimate);
          if (estimates.length > 5) estimates.shift();
        }
        const pitch = estimates.length >= 3
          ? [...estimates].sort((a,b) => a-b)[Math.floor(estimates.length/2)] : null;
        const frame = {time:performance.now(), db:levelDb(buffer), pitch};
        clients.forEach(c => c.frame(frame));
      }, 66);
    } catch (error) {
      if (run === generation) fail(error.name === "NotAllowedError" ?
        "麦克风未获授权，请检查系统隐私设置" :
        deviceId && ["NotFoundError", "OverconstrainedError"].includes(error.name) ?
          "所选麦克风不可用，请重新连接或选择其他输入" : "无法开启麦克风，请检查输入设备");
    }
  }
  function client(frame, status) {
    const subscriber = {frame, status};
    return {
      get active() { return clients.has(subscriber); },
      get stream() { return clients.has(subscriber) ? stream : null; },
      start: () => start(subscriber),
      stop(message = "麦克风未开启") {
        if (clients.delete(subscriber)) {
          if (!clients.size) release();
          else notify();
        }
        status("off", message);
      },
    };
  }
  return {client, source, selectDevice, devices,
    observe(listener) { listeners.add(listener); listener(source()); return () => listeners.delete(listener); }};
}
export const microphone = microphoneHub();

// All practice tools use one selected device. Do not silently fall back from an
// explicitly selected microphone, or change the source during an ongoing take.
export function bindMicrophoneSource(container, hub = microphone) {
  container.classList.add("microphone-source");
  container.innerHTML = `<div class="microphone-source-row"><label>录音输入 <select aria-label="录音输入设备"></select></label><button type="button" class="border" aria-label="刷新输入设备">刷新</button></div><small role="status"></small>`;
  const select = container.querySelector("select"), button = container.querySelector("button"), status = container.querySelector("small");
  let list = [], disposed = false, request = 0, listError = false;
  function render(state = hub.source()) {
    if (disposed) return;
    select.replaceChildren(new Option("系统默认麦克风", ""));
    let count = 0;
    for (const device of list) {
      if (!device.deviceId || device.deviceId === "default") continue;
      select.add(new Option(device.label || `麦克风 ${++count}（授权后显示名称）`, device.deviceId));
    }
    if (state.deviceId && !Array.from(select.options).some(o => o.value === state.deviceId)) {
      select.add(new Option("已选设备（暂未列出）", state.deviceId));
    }
    select.value = state.deviceId;
    select.disabled = state.busy;
    status.textContent = state.listening ? `当前输入：${state.label || "浏览器未提供设备名称"} · 切换前请停止所有监听` :
      state.busy ? "正在连接输入设备…" : listError ? "无法读取设备列表，可在系统声音设置切换输入" :
      "耳机未列出时，请连接耳机并在 macOS 声音设置中选择输入；名称可能在授权后出现。";
  }
  async function refresh() {
    const run = ++request;
    try { const found = await hub.devices(); if (disposed || run !== request) return; list = found; listError = false; }
    catch { if (disposed || run !== request) return; listError = true; }
    render();
  }
  const unobserve = hub.observe(state => { render(state); if (state.listening) refresh(); });
  select.onchange = () => { hub.selectDevice(select.value); render(); };
  button.onclick = refresh;
  navigator.mediaDevices?.addEventListener?.("devicechange", refresh);
  refresh();
  return () => { disposed = true; unobserve(); navigator.mediaDevices?.removeEventListener?.("devicechange", refresh); };
}

// Record the exact stream used for analysis. The browser chooses a supported
// audio container; never label compressed audio as WAV.
export function recordMicrophone(stream, {onComplete, onError}, Recorder = globalThis.MediaRecorder) {
  if (!stream || !Recorder) throw new Error("当前浏览器不支持录音");
  const preferred = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
  const mimeType = preferred.find(type => Recorder.isTypeSupported?.(type));
  const recorder = mimeType ? new Recorder(stream, {mimeType}) : new Recorder(stream);
  const chunks = [];
  recorder.addEventListener("dataavailable", event => { if (event.data?.size) chunks.push(event.data); });
  recorder.addEventListener("error", () => onError("录音发生错误，正在尝试保留已有音频"));
  recorder.addEventListener("stop", () => {
    const type = recorder.mimeType || chunks[0]?.type || "application/octet-stream";
    const blob = new Blob(chunks, {type});
    if (!blob.size) onError("没有收到录音数据，请检查麦克风");
    onComplete(blob.size ? blob : null);
  });
  recorder.start(1000);
  return {stop() { if (recorder.state !== "inactive") recorder.stop(); }};
}

export function recordingExtension(type) {
  return type.includes("mp4") ? "m4a" : type.includes("webm") ? "webm" : type.includes("ogg") ? "ogg" : "audio";
}


function dialMarks() {
  return Array.from({length: 11}, (_, i) => {
    const value = (i - 5) * 10;
    const angle = value * DEGREES_PER_CENT;
    const radians = angle * Math.PI / 180;
    const x = 50 + 39 * Math.sin(radians);
    const y = 97 - 78 * Math.cos(radians);
    const label = value < 0 ? `−${-value}` : value ? `+${value}` : "0";
    return `<i style="--angle:${angle}deg" ${value === 0 ? 'class="zero"' : ''}></i>` +
      (i % 5 === 0 ? `<span style="left:${x}%;top:${y}%">${label}</span>` : "");
  }).join("");
}

function floatingPosition(panel, handle, offset) {
  const inset = 8;
  let position, drag;
  function place(x, y) {
    const bounds = panel.getBoundingClientRect();
    const maxX = Math.max(inset, innerWidth - bounds.width - inset);
    const maxY = Math.max(inset, innerHeight - bounds.height - inset);
    position = {x: Math.min(maxX, Math.max(inset, x)), y: Math.min(maxY, Math.max(inset, y))};
    panel.style.left = position.x + "px";
    panel.style.top = position.y + "px";
  }
  function fit() {
    if (panel.hidden) return;
    place(position?.x ?? innerWidth - panel.offsetWidth - 24 - offset, position?.y ?? 90 + offset);
  }
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0 || drag || event.target.closest("button")) return;
    const bounds = panel.getBoundingClientRect();
    drag = {id:event.pointerId, x:event.clientX - bounds.left, y:event.clientY - bounds.top};
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointermove", event => {
    if (drag?.id === event.pointerId) place(event.clientX - drag.x, event.clientY - drag.y);
  });
  handle.addEventListener("lostpointercapture", event => {
    if (drag?.id === event.pointerId) drag = null;
  });
  handle.addEventListener("keydown", event => {
    if (event.target !== handle || !position) return;
    const move = {ArrowLeft:[-16,0], ArrowRight:[16,0], ArrowUp:[0,-16], ArrowDown:[0,16]}[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    place(position.x + move[0], position.y + move[1]);
  });
  window.addEventListener("resize", fit);
  const observer = new ResizeObserver(fit);
  observer.observe(panel);
  function changeHost() {
    const host = document.fullscreenElement;
    (host?.id === "player" ? host : document.body).append(panel);
    fit();
  }
  document.addEventListener("fullscreenchange", changeHost);
  changeHost();
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", fit);
    document.removeEventListener("fullscreenchange", changeHost);
  };
}

let topWindow = 40;
export function practiceWindow(title) {
  const offset = (document.querySelectorAll(".practice-window").length % 8) * 26;
  const panel = document.createElement("section");
  panel.className = "practice-window";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", title);
  panel.innerHTML = `<div class="tuner-heading" tabindex="0"><strong></strong><button type="button" aria-label="关闭">×</button></div><div class="tuner-body"></div>`;
  const handle = panel.firstElementChild;
  handle.firstElementChild.textContent = title;
  const body = panel.lastElementChild;
  document.body.append(panel);
  const detach = floatingPosition(panel, handle, offset);
  function raise() { panel.style.zIndex = ++topWindow; }
  panel.onpointerdown = panel.onfocusin = raise;
  handle.focus();
  const cleanups = [];
  function close(event) {
    if (event?.type !== "pagehide" && panel.beforeClose && !panel.beforeClose()) return;
    for (const fn of cleanups) fn();
    detach();
    panel.remove();
    window.removeEventListener("pagehide", close);
  }
  handle.querySelector("button").onclick = close;
  panel.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.stopPropagation(); close(); }
  });
  window.addEventListener("pagehide", close);
  return {panel, body, close, cleanups};
}

export function openTuner() {
  const {panel, body, cleanups} = practiceWindow("音准台");
  const greenHalfAngle = IN_TUNE_CENTS * DEGREES_PER_CENT;
  panel.style.setProperty("--tuner-green-start", (90 - greenHalfAngle) + "deg");
  panel.style.setProperty("--tuner-green-end", (90 + greenHalfAngle) + "deg");
  body.innerHTML = `
    <div class="tuner-readout"><b class="tuner-note">—</b><span class="tuner-offset" role="status">麦克风未开启</span></div>
    <div class="tuner-dial" aria-hidden="true"><div class="tuner-arc"></div>${dialMarks()}
    <i class="tuner-needle" hidden></i><div class="tuner-pivot"></div></div>
    <div class="tuner-scale" aria-hidden="true"><span>偏低</span><span>音分</span><span>偏高</span></div>
    <small class="tuner-hz">跟视频练习时建议戴耳机。</small>
    <div class="line tuner-settings"><label>参照 <select class="tuner-mode"><option value="chromatic">全音域 · 半音纯律</option><option value="strings">空弦 · 纯五度</option><option value="major">大调 · 纯律</option><option value="minor">自然小调 · 纯律</option></select></label>
    <label class="tuner-key-label" hidden>主音 <select class="tuner-key">${NAMES.map((n,i)=>`<option value="${i}">${n}</option>`).join("")}</select></label>
    <label>目标音 <select class="tuner-target"></select></label></div>
    <div class="tuner-source"></div><button type="button" class="tuner-mic border">开启麦克风</button>`;
  const el = id => panel.querySelector("." + id);
  const mode = el("tuner-mode"), key = el("tuner-key"), target = el("tuner-target");
  const mic = el("tuner-mic"), offset = el("tuner-offset"), note = el("tuner-note");
  const needle = el("tuner-needle"), hz = el("tuner-hz");
  const hint = hz.textContent;
  let options;
  function clear(status) {
    note.textContent = "—";
    offset.textContent = status;
    offset.removeAttribute("data-tune");
    panel.classList.remove("in-tune");
    needle.hidden = true;
    hz.textContent = hint;
  }
  function setTargets() {
    el("tuner-key-label").hidden = mode.value !== "major" && mode.value !== "minor";
    options = targets(mode.value, Number(key.value));
    target.innerHTML = '<option value="">自动（最近的目标音）</option>' +
      options.map(t => `<option value="${t.midi}">${t.label || name(t.midi)}</option>`).join("");
    clear(capture.active ? "等待稳定单音" : "麦克风未开启");
  }
  function render(measured) {
    const {cents, outside, best, label} = pitchReading(measured, options, target.value, mode.value);
    const rounded = Math.round(cents);
    const inTune = Math.abs(cents) <= IN_TUNE_CENTS;
    note.textContent = label;
    offset.textContent = outside ? "超出当前参照" :
      `${inTune ? "准" : cents > 0 ? "偏高 · 降低音高" : "偏低 · 提高音高"} · ${rounded > 0 ? "+" : ""}${rounded} 音分`;
    offset.dataset.tune = inTune ? "ok" : "off";
    needle.style.setProperty("--angle", Math.max(-80, Math.min(80, cents * DEGREES_PER_CENT)) + "deg");
    panel.classList.toggle("in-tune", inTune);
    needle.hidden = outside;
    hz.textContent = `实测 ${measured.toFixed(1)} Hz · 目标 ${best.hz.toFixed(2)} Hz`;
  }

  const capture = microphone.client(({pitch}) => {
    if (pitch) render(pitch);
    else clear("等待稳定单音");
  }, (state, message) => {
    mic.textContent = state === "on" ? "关闭麦克风" : state === "pending" ? "取消" : "开启麦克风";
    clear(state === "on" ? "等待稳定单音" : message);
  });
  key.value = "9";
  setTargets();
  mode.onchange = key.onchange = setTargets;
  target.onchange = () => clear(capture.active ? "等待稳定单音" : "麦克风未开启");
  mic.onclick = () => capture.active ? capture.stop() : capture.start();
  cleanups.push(bindMicrophoneSource(el("tuner-source")), () => capture.stop());
}

// Time is measured in milliseconds; missing pitch estimates break the curve.
export function historyPoint(frame, reading) {
  return {time:frame.time, db:Math.max(-70, frame.db),
    cents:reading && !reading.outside ? reading.cents : null,
    midi:reading && !reading.outside ? reading.best.midi : null};
}
function signed(n) { const v = Math.round(n); return v > 0 ? "+" + v : String(v); }

function drawHistory(canvas, history, now, seconds, pitch) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const left = 37, right = width - 12, top = 10, bottom = height - 24;
  const min = pitch ? -50 : -70, max = pitch ? 50 : 0;
  const x = t => right - (now - t) / (seconds * 1000) * (right - left);
  const y = value => bottom - (Math.max(min, Math.min(max, value)) - min) / (max - min) * (bottom - top);
  ctx.fillStyle = "#101119";
  ctx.fillRect(left, top, right-left, bottom-top);
  if (pitch) {
    ctx.fillStyle = "#326d562c";
    ctx.fillRect(left, y(IN_TUNE_CENTS), right-left, y(-IN_TUNE_CENTS)-y(IN_TUNE_CENTS));
  }
  ctx.font = "11px system-ui";
  ctx.textBaseline = "middle";
  ctx.textAlign = "right";
  for (const tick of pitch ? [50, 25, 0, -25, -50] : [0, -20, -40, -60, -70]) {
    ctx.strokeStyle = pitch && tick === 0 ? "#6cdbb180" : "#30313d";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(left, y(tick)); ctx.lineTo(right, y(tick)); ctx.stroke();
    ctx.fillStyle = "#b6b6c8";
    ctx.fillText(pitch ? signed(tick) : tick, left-5, y(tick));
  }
  ctx.textAlign = "center";
  for (let i = 0; i <= 4; i++) {
    const t = i * seconds / 4;
    const px = x(now - t * 1000);
    ctx.strokeStyle = "#30313d";
    ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, bottom); ctx.stroke();
    ctx.fillStyle = "#a7a7b8";
    ctx.textAlign = i === 0 ? "right" : i === 4 ? "left" : "center";
    ctx.fillText(i === 0 ? "现在" : "-" + Number(t.toFixed(1)) + "s", px, bottom+14);
  }
  ctx.save();
  ctx.beginPath(); ctx.rect(left, top, right-left, bottom-top); ctx.clip();
  ctx.strokeStyle = pitch ? "#6cdbb1" : "#c1aaff";
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = 1.8;
  ctx.lineJoin = "round";
  ctx.beginPath();
  let previous = null;
  const key = pitch ? "cents" : "db";
  for (const point of history) {
    if (point.time < now-seconds*1000-300) continue;
    const value = point[key];
    if (value == null) { previous = null; continue; }
    const px=x(point.time), py=y(value);
    if (!previous || point.time-previous.time > 250 || (pitch && previous.midi !== point.midi)) {
      ctx.moveTo(px,py); ctx.lineTo(px+.5,py);
    } else ctx.lineTo(px,py);
    previous = point;
  }
  ctx.stroke();
  ctx.restore();
}

export function openMonitor() {
  const {panel, body, cleanups} = practiceWindow("声音趋势");
  panel.classList.add("sound-monitor");
  body.innerHTML = `
    <div class="monitor-toolbar"><div class="monitor-views" role="group" aria-label="显示曲线">
      <button type="button" data-view="both" class="on" aria-pressed="true">同时显示</button>
      <button type="button" data-view="volume" aria-pressed="false">音量</button>
      <button type="button" data-view="pitch" aria-pressed="false">音准</button>
    </div><label>时长 <select class="monitor-duration"><option value="10">10 秒</option><option value="20">20 秒</option><option value="30">30 秒</option></select></label></div>
    <section class="monitor-volume">
      <div class="monitor-chart-title"><div><strong>音量</strong><small>dBFS · 相对电平</small></div><b class="monitor-db">—</b></div>
      <canvas class="monitor-volume-plot" aria-label="最近音量变化曲线"></canvas>
    </section>
    <section class="monitor-pitch">
      <div class="monitor-chart-title"><div><strong>音准</strong><small>音分 · 绿区 ±16</small></div><b class="monitor-cents">—</b></div>
      <canvas class="monitor-pitch-plot" aria-label="最近音准偏差曲线"></canvas>
      <div class="monitor-detail"><small class="monitor-note">等待稳定单音</small><small>纵轴 ±50 音分，超出范围贴边显示</small></div>
      <div class="line tuner-settings"><label>参照 <select class="monitor-mode"><option value="chromatic">全音域 · 半音纯律</option><option value="strings">空弦 · 纯五度</option><option value="major">大调 · 纯律</option><option value="minor">自然小调 · 纯律</option></select></label>
      <label class="monitor-key-label" hidden>主音 <select class="monitor-key">${NAMES.map((n,i)=>`<option value="${i}">${n}</option>`).join("")}</select></label>
      <label>目标音 <select class="monitor-target"></select></label></div>
    </section>
    <div class="monitor-source"></div>
    <div class="monitor-footer"><small class="monitor-status" role="status">麦克风未开启</small><button type="button" class="monitor-clear border">清空</button><button type="button" class="monitor-mic primary">开启麦克风</button></div>
    <div class="monitor-recording"><div class="monitor-footer"><small class="record-status" role="status">录音未开始</small><button type="button" class="record-start border" disabled>开始录音</button><button type="button" class="record-stop border" disabled>结束录音</button></div>
      <div class="record-result" hidden><audio controls preload="metadata"></audio><div class="monitor-footer"><a class="record-download" download>导出录音</a><button type="button" class="record-discard border">丢弃录音</button></div></div></div>
    <small class="monitor-hint">仅在本机分析和录音；音量为相对电平。耳机麦克风可能有系统降噪，录音请及时导出。</small>`;
  const el = id => body.querySelector("." + id);
  const volume = el("monitor-volume"), pitch = el("monitor-pitch");
  const mode = el("monitor-mode"), key = el("monitor-key"), target = el("monitor-target");
  const duration = el("monitor-duration"), mic = el("monitor-mic");
  let options, history = [], now = performance.now();
  let recording = null, recordURL = "", recordingTimer, recordingStarted = 0, finishing = false, disposed = false, recordIssue = "";
  const recordStart = el("record-start"), recordStop = el("record-stop"), recordStatus = el("record-status");
  const result = el("record-result"), audio = result.querySelector("audio"), download = el("record-download");
  function syncRecord() {
    recordStart.disabled = !capture.stream || !!recording || finishing || !!recordURL || !globalThis.MediaRecorder;
    recordStop.disabled = !recording || finishing;
  }
  function stopRecording(issue = "") {
    if (!recording || finishing) return;
    if (issue) recordIssue = issue;
    finishing = true;
    clearInterval(recordingTimer);
    recordStatus.textContent = "正在完成录音…";
    recording.stop();
    syncRecord();
  }
  function clearRecording() {
    audio.pause(); audio.removeAttribute("src"); audio.load();
    if (recordURL) URL.revokeObjectURL(recordURL);
    recordURL = ""; download.removeAttribute("href"); result.hidden = true;
    syncRecord();
  }
  recordStart.onclick = () => {
    try {
      recordingStarted = performance.now();
      recordIssue = "";
      recording = recordMicrophone(capture.stream, {
        onComplete(blob) {
          clearInterval(recordingTimer); recording = null; finishing = false;
          if (disposed) return;
          if (blob) {
            recordURL = URL.createObjectURL(blob);
            audio.src = download.href = recordURL;
            download.download = `小提琴录音-${new Date().toISOString().replace(/[:.]/g,"-")}.${recordingExtension(blob.type)}`;
            result.hidden = false;
            recordStatus.textContent = recordIssue ? `${recordIssue} · 已保留部分录音` : "录音完成 · 可回听或导出";
          }
          syncRecord();
        },
        onError(message) { recordIssue = message; if (!disposed) recordStatus.textContent = message; },
      });
      const tick = () => {
        const seconds = Math.floor((performance.now()-recordingStarted)/1000);
        recordStatus.textContent = `● 录音中 ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,"0")}`;
        if (seconds >= 1800) stopRecording();
      };
      tick(); recordingTimer = setInterval(tick, 500); syncRecord();
    } catch (error) { recordStatus.textContent = error.message || "无法开始录音"; }
  };
  recordStop.onclick = () => stopRecording();
  el("record-discard").onclick = () => { if (confirm("丢弃当前录音？请先导出需要保留的文件。")) { clearRecording(); recordStatus.textContent = "录音已清空"; } };
  panel.beforeClose = () => !(recording || recordURL) || confirm("关闭将丢弃此窗口中的录音。已导出的文件不受影响，是否关闭？");
  function draw() {
    drawHistory(el("monitor-volume-plot"), history, now, Number(duration.value), false);
    drawHistory(el("monitor-pitch-plot"), history, now, Number(duration.value), true);
  }
  function clearPitch() {
    history.forEach(p => { p.cents = p.midi = null; });
    el("monitor-cents").textContent = "—";
    el("monitor-cents").removeAttribute("data-tune");
    el("monitor-note").textContent = "等待稳定单音";
    draw();
  }
  function setTargets() {
    el("monitor-key-label").hidden = mode.value !== "major" && mode.value !== "minor";
    options = targets(mode.value, Number(key.value));
    target.innerHTML = '<option value="">自动（最近的目标音）</option>' +
      options.map(t => `<option value="${t.midi}">${t.label || name(t.midi)}</option>`).join("");
    clearPitch();
  }
  key.value = "9";
  setTargets();
  mode.onchange = key.onchange = setTargets;
  target.onchange = clearPitch;
  duration.onchange = draw;
  body.querySelectorAll("[data-view]").forEach(button => {
    button.onclick = () => {
      for (const b of body.querySelectorAll("[data-view]")) {
        b.classList.toggle("on", b === button);
        b.setAttribute("aria-pressed", String(b === button));
      }
      volume.hidden = button.dataset.view === "pitch";
      pitch.hidden = button.dataset.view === "volume";
      draw();
    };
  });
  function reset() {
    history = [];
    now = performance.now();
    el("monitor-db").textContent = "—";
    clearPitch();
  }
  el("monitor-clear").onclick = reset;
  const capture = microphone.client(frame => {
    now = frame.time;
    const reading = pitchReading(frame.pitch, options, target.value, mode.value);
    history.push(historyPoint(frame, reading));
    while (history.length && history[0].time < now - 30300) history.shift();
    el("monitor-db").textContent = Number.isFinite(frame.db) ? frame.db.toFixed(1) : "静音";
    el("monitor-cents").textContent = reading && !reading.outside ? signed(reading.cents) : "—";
    if (reading && !reading.outside) el("monitor-cents").dataset.tune = Math.abs(reading.cents) <= IN_TUNE_CENTS ? "ok" : "off";
    else el("monitor-cents").removeAttribute("data-tune");
    el("monitor-note").textContent = reading
      ? reading.outside ? "超出当前参照 · " + reading.label : `${reading.label} · ${frame.pitch.toFixed(1)} Hz`
      : "等待稳定单音";
    draw();
  },(state,message) => {
    el("monitor-status").textContent = state === "on" ? "实时监听中" : message;
    mic.textContent = state === "on" ? "停止监听" : state === "pending" ? "取消" : "开启麦克风";
    if (state === "on") reset();
    else if (state === "off") stopRecording(message === "麦克风已断开" ? message : "");
    syncRecord();
  });
  mic.onclick = () => {
    if (capture.active) { stopRecording(); capture.stop("已停止 · 曲线保留"); }
    else capture.start();
  };
  cleanups.push(bindMicrophoneSource(el("monitor-source")));
  if (!globalThis.MediaRecorder) recordStatus.textContent = "当前浏览器不支持录音，可继续分析音准和音量";
  const resize = new ResizeObserver(draw);
  resize.observe(volume); resize.observe(pitch);
  cleanups.push(() => { disposed = true; stopRecording(); clearInterval(recordingTimer); clearRecording(); resize.disconnect(); capture.stop(); });
  draw();
}
