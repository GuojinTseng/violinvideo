// Note-event correction model. The OMR source remains immutable.
const clone = x => JSON.parse(JSON.stringify(x));
const letters = "CDEFGAB";
const pitchClasses = [0,2,4,5,7,9,11];
const names = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
const flatNames = ["C","Db","D","Eb","E","F","Gb","G","Ab","A","Bb","B"];
export const DURATIONS = [[4,"全音符"],[3,"附点二分"],[2,"二分音符"],[1.5,"附点四分"],[1,"四分音符"],[.75,"附点八分"],[.5,"八分音符"],[.375,"附点十六分"],[.25,"十六分音符"],[.125,"三十二分音符"],[1/3,"八分三连音"],[2/3,"四分三连音"]];
// Personal performance annotations are intentionally separate from recognized notation.
export const VIOLIN_MARKS = {
  bow:[["down","下弓"],["up","上弓"]],
  bowZone:[["frog","弓根"],["lower","下半弓"],["middle","中弓"],["upper","上半弓"],["tip","弓尖"],["whole","全弓"]],
  accent:[["accent","重音"],["marcato","强重音"]],
  articulation:[["staccato","断奏"],["tenuto","保持音"],["legato","连奏"],["detaché","分弓"],["martelé","顿弓"],["spiccato","跳弓"]],
  finger:[["0","0 空弦"],["1","1 指"],["2","2 指"],["3","3 指"],["4","4 指"]],
  string:[["G","G 弦"],["D","D 弦"],["A","A 弦"],["E","E 弦"]],
  position:Array.from({length:7},(_,i)=>[String(i+1),"第"+(i+1)+"把位"]),
  dynamic:["pp","p","mp","mf","f","ff","sfz"].map(v=>[v,v]),
  shift:[["up","向高把位换把"],["down","向低把位换把"],["prepare","提前准备换把"]]
};
export function cleanAnnotation(raw) {
  const out={};
  if(!raw||typeof raw!=="object")return out;
  for(const [key,choices] of Object.entries(VIOLIN_MARKS)){
    const value=String(raw[key]??"");
    if(choices.some(([v])=>v===value))out[key]=value;
  }
  for(const key of ["bowFrom","bowTo"])if(raw[key]!==""&&raw[key]!=null&&Number.isFinite(Number(raw[key]))&&Number(raw[key])>=0&&Number(raw[key])<=100)out[key]=Number(raw[key]);
  if(typeof raw.text==="string"&&raw.text.trim())out.text=raw.text.trim().slice(0,500);
  return out;
}
export function annotationLabels(raw) {
  const a=cleanAnnotation(raw);
  return Object.entries(VIOLIN_MARKS).flatMap(([key,choices])=>a[key]?[choices.find(([v])=>v===a[key])[1]]:[]).concat(a.bowFrom!=null&&a.bowTo!=null?["弓量 "+a.bowFrom+"→"+a.bowTo+"%"]:[],a.text?[a.text]:[]);
}
function cleanMeasureNotes(raw,measures){
  const notes={};
  if(raw&&typeof raw==="object")for(const [key,value] of Object.entries(raw)){
    const m=Number(key);
    if(Number.isInteger(m)&&m>=1&&m<=measures&&typeof value==="string"&&value.trim())notes[m]=value.trim().slice(0,2000);
  }
  return notes;
}
export const RANGE_TYPES={slur:"连弓",phrase:"乐句 / 练习区间",crescendo:"渐强",diminuendo:"渐弱"};
const order=(a,b)=>a.measure-b.measure||a.onset-b.onset;
function slurValid(r,notes){
  const a=notes.find(n=>n._id===r?.start),b=notes.find(n=>n._id===r?.end);
  return !!(a&&b&&a.staff===b.staff&&a.voice===b.voice&&order(a,b)<0);
}
function recognizedSlurs(notes){
  const result=[],stacks=new Map();
  for(const n of [...notes].sort(order)){
    const key=n.staff+"/"+n.voice,stack=stacks.get(key)||[];stacks.set(key,stack);
    for(const char of n.token||""){if(char==="(")stack.push(n._id);else if(char===")"&&stack.length){const r={start:stack.pop(),end:n._id};if(slurValid(r,notes)&&!result.some(x=>x.start===r.start&&x.end===r.end))result.push(r);}}
  }
  return result;
}
// A rhythmic event may contain several noteheads (a same-voice chord).
// Beam topology depends on rhythm, never on the pitch or stem orientation.
export function flagCount(n) {
  const d=n.duration;
  const reciprocal=/^\D*(\d+)(?:%(\d+))?(\.*)/.exec(n.token||n.originalToken||"");
  if(reciprocal&&Number(reciprocal[1])>0){
    const r=Number(reciprocal[1])/Number(reciprocal[2]||1);
    if(n.grace||Math.abs(d-4/r*(2-2**(-reciprocal[3].length)))<1e-6)return Math.max(0,Math.min(5,Math.floor(Math.log2(r/4)+1e-6)));
  }
  if(n.grace&&!d)return 1;
  for(let dots=1;dots<=3;dots++){
    const factor=2-2**(-dots),base=d/factor;
    if(Math.abs(Math.log2(base)-Math.round(Math.log2(base)))<1e-6)return Math.max(0,Math.min(5,-Math.round(Math.log2(base))));
  }
  return d>0?Math.max(0,Math.min(5,Math.floor(Math.log2(1/d)+1e-6))):0;
}
const beamKey=(a,b)=>a+"|"+b;
const voiceKey=n=>JSON.stringify([n.staff,n.voice,!!n.grace]);
const serial=n=>Number(n._id.slice(1));
const eventOrder=(a,b)=>order(a,b)||serial(a)-serial(b);
const meterAt=(headers,n)=>meterLength(headers.filter(h=>h.type==="meter"&&h.staff===n.staff&&h.measure<=n.measure).sort((a,b)=>b.measure-a.measure)[0]?.value);
function rhythmicEvents(notes){
  const voices=new Map();
  for(const n of notes){const key=voiceKey(n);if(!voices.has(key))voices.set(key,[]);voices.get(key).push(n);}
  for(const [key,voice] of voices){
    const events=[];
    // Stable canonical note ID makes chord selection/pitch edits independent of ordering.
    for(const n of voice.sort(eventOrder)){
      const prev=n.grace&&n.chordId?events.find(e=>e.note.measure===n.measure&&e.note.grace&&e.note.chordId===n.chordId&&Math.abs(e.note.onset-n.onset)<1e-6):events.at(-1);
      if(prev&&prev.note.measure===n.measure&&Math.abs(prev.note.onset-n.onset)<1e-6&&(!n.grace&&!prev.note.grace||n.grace&&prev.note.grace&&n.chordId&&n.chordId===prev.note.chordId))prev.notes.push(n);
      else events.push({note:n,notes:[n]});
    }
    for(const e of events){e.flags=Math.min(...e.notes.map(flagCount));e.valid=new Set(e.notes.map(n=>n.midi)).size===e.notes.length&&e.notes.every(n=>Math.abs(n.duration-e.note.duration)<1e-6);}
    voices.set(key,events);
  }
  return voices;
}
function beamTopology(notes,headers=[]){
  const voices=rhythmicEvents(notes), pairs=new Map(), byNote=new Map();
  for(const events of voices.values()){
    for(const event of events)for(const n of event.notes)byNote.set(n._id,event);
    for(let i=0;i<events.length-1;i++){
      const left=events[i],right=events[i+1],a=left.note,b=right.note,max=Math.min(left.flags,right.flags);
      if(!max||!left.valid||!right.valid)continue;
      const sameBar=a.measure===b.measure,grace=a.grace&&b.grace;
      const continuous=grace?sameBar&&Math.abs(a.onset-b.onset)<1e-6:sameBar?Math.abs(a.onset+a.duration-b.onset)<1e-6&&a.onset<b.onset:b.measure===a.measure+1&&meterAt(headers,a)!=null&&Math.abs(a.onset+a.duration-meterAt(headers,a))<1e-6&&Math.abs(b.onset)<1e-6;
      if(!continuous)continue;
      pairs.set(beamKey(a._id,b._id),{a,b,max,left,right});
    }
  }
  return {voices,pairs,byNote};
}
function recognizedBeams(notes,headers=[]){
  const {voices,pairs}=beamTopology(notes,headers),links=[];
  for(const events of voices.values()){
    let depth=0,prev=null;
    for(const e of events){
      const n=e.note,pair=prev&&pairs.get(beamKey(prev.note._id,n._id));
      if(pair&&depth)links.push({start:prev.note._id,end:n._id,levels:Math.min(depth,pair.max)});
      if(!pair)depth=0;
      // Chord subtokens can repeat the same beam marker; count per event, not per pitch.
      const tokens=e.notes.map(x=>x.token||x.originalToken||"");
      const starts=Math.max(...tokens.map(t=>(t.match(/L/g)||[]).length));
      const ends=Math.max(...tokens.map(t=>(t.match(/J/g)||[]).length));
      depth=e.valid?Math.max(0,Math.min(e.flags,depth+starts-ends)):0;
      prev=e;
    }
  }
  return links;
}
// Special connections are deliberate corrections, not guesses based on absent notes.
const REST_DURATIONS=[.03125,.0625,.125,.1875,.25,.375,.5,.75,.875,1,1.5,1.75,2,3,4];
function specialPair(topology,notes,start,end,kind){
  const left=topology.byNote.get(start),right=topology.byNote.get(end),a=left?.note,b=right?.note;
  if(!a||!b||!left.valid||!right.valid||a.grace||b.grace||a.measure!==b.measure||a.onset>=b.onset||!left.flags||!right.flags)return null;
  const gap=b.onset-a.onset-a.duration;
  const lanes=new Set([voiceKey(a),voiceKey(b)]);
  const intervening=notes.some(n=>n.measure===a.measure&&!n.grace&&lanes.has(voiceKey(n))&&n.onset>a.onset+1e-6&&n.onset<b.onset-1e-6);
  if(intervening)return null;
  if(kind==="rest"&&a.staff===b.staff&&a.voice===b.voice&&REST_DURATIONS.some(d=>Math.abs(d-gap)<1e-6))return {a,b,left,right,max:Math.min(left.flags,right.flags),kind,gap};
  if(kind==="crossStaff"&&a.staff!==b.staff&&Math.abs(gap)<1e-6)return {a,b,left,right,max:Math.min(left.flags,right.flags),kind};
  return null;
}
function cleanBeamLinks(raw,notes,headers=[]){
  const topology=beamTopology(notes,headers),{pairs,byNote}=topology,out=new Map(),from=new Set(),to=new Set();
  for(const r of raw){const start=byNote.get(r?.start)?.note._id,end=byNote.get(r?.end)?.note._id,key=beamKey(start,end),pair=r?.kind?specialPair(topology,notes,start,end,r.kind):pairs.get(key);
    if(pair&&Number.isInteger(r.levels)&&r.levels>0&&!from.has(start)&&!to.has(end)&&(!(r.kind==="rest"&&r.restDuration!=null)||Math.abs(r.restDuration-pair.gap)<1e-6)){
      out.set(key,{start,end,levels:Math.min(r.levels,pair.max),...(pair.kind?{kind:pair.kind}: {}),...(pair.kind==="rest"?{restDuration:pair.gap}:{})});from.add(start);to.add(end);
    }
  }
  return [...out.values()];
}
// Explicit directions count by rhythmic event, not chord size. Conflicting input
// is resolved by majority, with a pitch-based tie break in the renderer.
export function beamDirection(group){
  let votes=0;
  for(const event of group.events){
    const directions=new Set(event.notes.map(n=>n.stemDirection).filter(d=>d!=="auto"));
    if(directions.size===1)votes+=directions.has("up")?1:-1;
  }
  return votes>0?"up":votes<0?"down":"auto";
}
function rangeValid(r,notes){
  const a=notes.find(n=>n._id===r.start),b=notes.find(n=>n._id===r.end);
  if(!a||!b||!Object.hasOwn(RANGE_TYPES,r.type)||order(a,b)>0)return false;
  if(r.type==="slur"&&(a.staff!==b.staff||a.voice!==b.voice||order(a,b)===0))return false;
  return true;
}
function cleanRange(raw,notes,id){
  if(!raw||!rangeValid(raw,notes))return null;
  const r={id,type:raw.type,start:raw.start,end:raw.end,label:String(raw.label||"").slice(0,80)};
  const defaults=r.type==="slur"?[0,100]:r.type==="diminuendo"?[80,35]:[35,80];
  let vals=["from","to"].map((k,i)=>raw[k]!==""&&raw[k]!=null&&Number.isFinite(Number(raw[k]))?Math.max(0,Math.min(100,Number(raw[k]))):defaults[i]);
  if(r.type==="crescendo"&&vals[0]>=vals[1])vals=[35,80];
  if(r.type==="diminuendo"&&vals[0]<=vals[1])vals=[80,35];
  if(r.type==="slur"&&vals[0]===vals[1])vals=[0,100];
  if(r.type!=="phrase")[r.from,r.to]=vals;
  return r;
}
function cleanSession(s){
  if(!s||typeof s!=="object"||typeof s.id!=="string"||!/^p[\w-]{1,64}$/.test(s.id)||!Number.isFinite(s.duration)||s.duration<0||s.duration>180||!Array.isArray(s.frames)||!s.summary)return null;
  const num=v=>typeof v==="number"&&Number.isFinite(v)?v:null;
  const frames=s.frames.slice(0,900).filter(f=>f&&Number.isFinite(f.t)&&f.t>=0&&f.t<=180&&Number.isFinite(f.db)).map(f=>({t:f.t,db:f.db,cents:num(f.cents),noteId:typeof f.noteId==="string"&&/^n\d{1,9}$/.test(f.noteId)?f.noteId:null,measure:num(f.measure),targetHz:num(f.targetHz),reason:["single","chord","rest"].includes(f.reason)?f.reason:"rest"}));
  const summary=Object.fromEntries(["frames","pitched","coverage","meanAbs","within16","meanDb","dbSpread"].map(k=>[k,num(s.summary[k])]));
  summary.notes=(Array.isArray(s.summary.notes)?s.summary.notes:[]).slice(0,50000).filter(n=>n&&Number.isInteger(n.midi)&&n.midi>=0&&n.midi<=127&&Number.isInteger(n.measure)&&typeof n.noteId==="string"&&/^n\d{1,9}$/.test(n.noteId)).map(n=>({...Object.fromEntries(["measure","midi","hz","samples","pitched","below","above","onTarget","meanAbs","meanDb","dbSpread"].map(k=>[k,num(n[k])])),noteId:n.noteId}));
  return {id:s.id,label:String(s.label||"练习").slice(0,100),date:typeof s.date==="string"&&Number.isFinite(Date.parse(s.date))?s.date:new Date(0).toISOString(),duration:s.duration,bpm:num(s.bpm),frames,summary};
}
const finite = Number.isFinite;
// Accept keyboard-friendly and printed accidentals, while preserving enharmonic spelling.
export function parsePitchName(value) {
  const input=String(value).trim().replaceAll("♯","#").replaceAll("♭","b").replaceAll("♮","n").replaceAll("𝄪","##").replaceAll("𝄫","bb");
  const m=/^([A-Ga-g])(#{1,2}|b{1,2}|n)?(-?\d+)$/.exec(input);
  if(!m)throw Error("请输入音名和八度，如 D5、F#5 或 E♭5。");
  const [,l,a="",o]=m,letter=l.toUpperCase(),octave=Number(o);
  const midi=(octave+1)*12+pitchClasses[letters.indexOf(letter)]+(a[0]==="#"?a.length:a[0]==="b"?-a.length:0);
  if(!Number.isInteger(midi)||midi<0||midi>127)throw Error("音高超出有效范围。");
  return {midi,spelling:letter+a+octave};
}
export function pitchInfo(note, key = "") {
  const midi = note.midi;
  let spelling = note.spelling;
  if (!spelling && note.token) {
    const m = note.token.match(/([a-g]+|[A-G]+)([#n-]*)/);
    if (m && [...m[1]].every(c=>c===m[1][0])) {
      const letter = m[1][0].toUpperCase(), octave = m[1][0] === letter ? 4-m[1].length : 3+m[1].length;
      const accidental = m[2].includes("n") ? "n" : m[2].replaceAll("-","b");
      spelling = letter + accidental + octave;
    }
  }
  const valid = s => {
    const m = /^([A-G])([#b]{1,2}|n)?(-?\d+)$/.exec(s || "");
    if (!m) return null;
    const [,letter, a="", o] = m, octave=Number(o);
    const alter=a[0]==="#" ? a.length : a[0]==="b" ? -a.length : 0;
    return (octave+1)*12+pitchClasses[letters.indexOf(letter)]+alter===midi
      ? {letter, accidental:a, octave, step:octave*7+letters.indexOf(letter), name:letter+a.replaceAll("#","♯").replaceAll("b","♭").replaceAll("n","♮")+octave, spelling:s} : null;
  };
  return valid(spelling) || valid((key.includes("-") ? flatNames : names)[midi%12]+(Math.floor(midi/12)-1));
}
export function staffBottom(clef="G2") {
  const m=/^([GFC])(\d)/.exec(clef);
  if(!m) return 4*7+2;
  return ({G:4*7+4,F:3*7+3,C:4*7}[m[1]])-2*(Number(m[2])-1);
}
export function meterLength(meter) {
  const m=/^M?(\d+)\/(\d+)$/.exec(meter||"");
  return m && Number(m[2])>0 ? 4*Number(m[1])/Number(m[2]) : null;
}
// Preserve explicit staff stem directions from recognized **kern note tokens.
function importedStemDirection(n) {
  if(["auto","up","down"].includes(n.stemDirection))return n.stemDirection;
  const token=n.token||n.originalToken||"";
  return token.includes("/")?"up":token.includes("\\")?"down":"auto";
}
function cleanHookLevels(v){return Object.fromEntries(Object.entries(v&&typeof v==="object"?v:{}).filter(([k,d])=>/^[2-5]$/.test(k)&&["left","right"].includes(d)));}
function validate(n) {
  if(n.chordId!=null&&!/^c\d{1,9}$/.test(n.chordId))throw Error("多音组编号无效。");
  if(n.arpeggio!=null&&!["none","up","down","plain"].includes(n.arpeggio))throw Error("琶音记号无效。");
  if(n.tremolo!=null&&(!Number.isInteger(n.tremolo)||n.tremolo<0||n.tremolo>4))throw Error("震音线数无效。");
  if(!["auto","up","down"].includes(n.stemDirection))throw Error("符干方向无效。");
  if(n.beamFan!=null&&!["none","accelerate","decelerate"].includes(n.beamFan))throw Error("羽状符梁无效。");
  if(n.beamMixed!=null&&typeof n.beamMixed!=="boolean")throw Error("混合方向无效。");
  if(n.beamHookDirection!=null&&!["auto","left","right"].includes(n.beamHookDirection))throw Error("短符梁方向无效。");
  if (!Number.isInteger(n.measure)||n.measure<1||n.measure>9999 || !Number.isInteger(n.staff)||n.staff<1||n.staff>99 ||
      !Number.isInteger(n.midi)||n.midi<0||n.midi>127 || !finite(n.onset)||n.onset<0||n.onset>128 ||
      !finite(n.duration)||n.duration<0||n.duration>128||(!n.grace&&n.duration===0) || !String(n.voice||"").trim())
    throw Error("音符参数无效：请检查音高、拍位置、时值及声部。");
}
// Keep rational representations usable by downstream MusicXML/OMR tooling.
export function beatFraction(value) {
  for(let d=1;d<=1024;d++){const n=Math.round(value*d);if(Math.abs(value-n/d)<1e-9)return d===1?String(n):n+"/"+d;}
  return String(value);
}
function edited(n, patch) {
  const updated={...n,...patch};
  if (Object.keys(patch).some(k=>n[k]!==patch[k])) {
    if(n.token) {updated.originalToken=n.originalToken||n.token; delete updated.token;}
    if("midi" in patch && n.midi!==patch.midi && !("spelling" in patch)) delete updated.spelling;
    if(!("midi" in patch) && !updated.spelling) updated.spelling=pitchInfo(n)?.spelling;
    for(const k of ["onset","duration"]) if(k in patch&&n[k]!==patch[k]) updated[k+"Fraction"]=beatFraction(updated[k]);
  }
  validate(updated); return updated;
}
export class ScoreEditor {
  constructor(data) {
    if (data && (Object.hasOwn(data, "schemaVersion") || (Object.hasOwn(data, "format") && data.format !== "xianjian-score-v2"))) throw Error("不支持的乐谱版本，请保留原文件。");
    if (!data || !Array.isArray(data.events) || !Array.isArray(data.headers||[]) || data.events.length>50000) throw Error("不支持的乐谱文件。");
    this.source={...data}; delete this.source.events;
    this.headers=clone(data.headers||[]);
    const reserved=new Set(data.events.map(e=>e.noteId).filter(v=>typeof v==="string"&&/^n\d{1,9}$/.test(v))),used=new Set();
    let serial=0;
    this.notes=data.events.map((e,i)=>{let id=e.noteId;
      if(!reserved.has(id)||used.has(id)){do{id="n"+serial++;}while(reserved.has(id)||used.has(id));}
      used.add(id);
      const n={...e,voice:String(e.voice||"1"),grace:!!e.grace,stemDirection:importedStemDirection(e),beamHookDirection:["left","right"].includes(e.beamHookDirection)?e.beamHookDirection:"auto",beamHookLevels:cleanHookLevels(e.beamHookLevels),beamMixed:!!e.beamMixed,beamFan:["accelerate","decelerate"].includes(e.beamFan)?e.beamFan:"none",_id:id};delete n.noteId;if(!/^c\d{1,9}$/.test(n.chordId||""))delete n.chordId;if(!["none","up","down","plain"].includes(n.arpeggio))delete n.arpeggio;if(!Number.isInteger(n.tremolo)||n.tremolo<0||n.tremolo>4)delete n.tremolo;validate(n);const a=cleanAnnotation(n.annotation);if(Object.keys(a).length)n.annotation=a;else delete n.annotation;return n;});
    this.next=Math.max(serial,Number.isInteger(data.nextNoteId)&&data.nextNoteId>=0&&data.nextNoteId<1e9?data.nextNoteId:0,...this.notes.map(n=>Number(n._id.slice(1))+1));
    this.measures=Math.max(1, Number.isInteger(data.measures)?Math.min(9999,data.measures):0,...this.notes.map(n=>n.measure));
    this.reviewed=new Set((data.reviewedMeasures||[]).filter(n=>Number.isInteger(n)&&n>=1&&n<=this.measures));
    this.measureNotes=cleanMeasureNotes(data.measureNotes,this.measures);
    const rangeIds=new Set();this.ranges=(Array.isArray(data.performanceRanges)?data.performanceRanges:[]).slice(0,1000).map((r,i)=>{
      let id=typeof r?.id==="string"&&/^r\d{1,9}$/.test(r.id)?r.id:"r"+i;
      while(rangeIds.has(id))id="r"+(Number(id.slice(1))+1);
      rangeIds.add(id);return cleanRange(r,this.notes,id);
    }).filter(Boolean);
    this.nextRange=Math.max(Number.isInteger(data.nextRangeId)&&data.nextRangeId>=0&&data.nextRangeId<1e9?data.nextRangeId:0,...this.ranges.map(r=>Number(r.id.slice(1))+1));
    this.notationSlurs=(Array.isArray(data.notationSlurs)?data.notationSlurs:recognizedSlurs(this.notes)).filter(r=>slurValid(r,this.notes)).map(r=>({start:r.start,end:r.end}));
    this.beamLinks=cleanBeamLinks(Array.isArray(data.beamLinks)?data.beamLinks:recognizedBeams(this.notes,this.headers),this.notes,this.headers);
    this.sessions=Array.isArray(data.practiceSessions)?data.practiceSessions.slice(0,20).map(cleanSession).filter(Boolean):[];this.undoStack=[];this.redoStack=[];
  }
  snapshot(){return {notes:clone(this.notes),reviewed:[...this.reviewed],measures:this.measures,measureNotes:clone(this.measureNotes),ranges:clone(this.ranges),notationSlurs:clone(this.notationSlurs),beamLinks:clone(this.beamLinks)};}
  restore(s){this.notes=s.notes;this.reviewed=new Set(s.reviewed);this.measures=s.measures;this.measureNotes=s.measureNotes;this.ranges=s.ranges;this.notationSlurs=s.notationSlurs;this.beamLinks=s.beamLinks;}
  commit(notes,affected){
    this.undoStack.push(this.snapshot()); if(this.undoStack.length>100)this.undoStack.shift();
    // Beam/slur anchors belong to a rhythmic event; if one head is deleted
    // or moved out of a chord, prefer a surviving head at the original slot.
    const before=new Map(this.notes.map(n=>[n._id,n])),after=new Map(notes.map(n=>[n._id,n]));
    const matches=(a,b)=>a&&b&&a.measure===b.measure&&a.staff===b.staff&&a.voice===b.voice&&a.grace===b.grace&&Math.abs(a.onset-b.onset)<1e-6;
    const replacement=id=>{
      const old=before.get(id),now=after.get(id);if(!old)return id;
      if(matches(old,now))return id;
      const group=this.chordMembers(id),survivor=group.find(n=>n._id!==id&&matches(old,after.get(n._id)));
      return survivor?._id||id;
    };
    const survivingLinks=this.beamLinks.map(r=>({...r,start:replacement(r.start),end:replacement(r.end)}));
    const slurs=this.notationSlurs.map(r=>({start:replacement(r.start),end:replacement(r.end)}));
    const invalidated=this.notationSlurs.filter((r,i)=>!slurValid(slurs[i],notes)||r.start!==slurs[i].start||r.end!==slurs[i].end).flatMap(r=>this.notationSlurMeasures(r));
    const beamAffected=affected.length?this.allBeamGroups().filter(g=>g.notes.some(n=>affected.includes(n.measure))).flatMap(g=>g.notes.map(n=>n.measure)):[];
    this.redoStack=[]; const counts=new Map();for(const n of notes)if(n.chordId)counts.set(n.chordId,(counts.get(n.chordId)||0)+1);this.notes=notes.map(n=>{if(!n.grace&&n.chordId&&counts.get(n.chordId)===1){const x={...n};delete x.chordId;return x;}return n;}); for(const m of [...affected,...invalidated,...beamAffected])this.reviewed.delete(m);
    this.measures=Math.max(this.measures,...notes.map(n=>n.measure));this.ranges=this.ranges.filter(r=>rangeValid(r,notes));this.notationSlurs=slurs.filter((r,i)=>slurValid(r,notes)&&slurs.findIndex(x=>x.start===r.start&&x.end===r.end)===i);this.beamLinks=cleanBeamLinks(survivingLinks,notes,this.headers);
  }
  undo(){if(!this.undoStack.length)return;this.redoStack.push(this.snapshot());this.restore(this.undoStack.pop());}
  redo(){if(!this.redoStack.length)return;this.undoStack.push(this.snapshot());this.restore(this.redoStack.pop());}
  note(id){return this.notes.find(n=>n._id===id);}
  bar(m){return this.notes.filter(n=>n.measure===m).sort((a,b)=>a.staff-b.staff||a.onset-b.onset||(a.grace&&b.grace?serial(a)-serial(b):a.grace!==b.grace?(a.grace?-1:1):a.midi-b.midi));}
  header(m,staff,type){return this.headers.filter(h=>h.measure<=m&&h.staff===staff&&h.type===type).sort((a,b)=>b.measure-a.measure)[0]?.value||"";}
  simultaneous(id){
    const n=this.note(id);return n?this.bar(n.measure).filter(x=>Math.abs(x.onset-n.onset)<1e-6&&x.grace===n.grace):[];
  }
  chordMembers(id){
    const n=this.note(id);if(!n)return [];
    const candidates=this.simultaneous(id).filter(x=>Math.abs(x.duration-n.duration)<1e-6&&(n.chordId?x.chordId===n.chordId:!n.grace&&!x.chordId&&x.staff===n.staff&&x.voice===n.voice));
    // Same-pitch duplicates are ambiguous unless they were explicitly grouped.
    return candidates.length&&new Set(candidates.map(x=>x.midi)).size===candidates.length?candidates:[n];
  }
  chordGroups(m){
    const seen=new Set(),groups=[];for(const n of this.bar(m)){if(seen.has(n._id))continue;const group=this.chordMembers(n._id);group.forEach(x=>seen.add(x._id));if(group.length>1)groups.push(group);}return groups;
  }
  freshChordId(){let i=this.next;while(this.notes.some(n=>n.chordId==="c"+i))i++;return "c"+i;}
  addHeads(id,pitches){
    const n=this.note(id);if(!n||!pitches.length)throw Error("请选择音符并输入音高。");
    const members=this.chordMembers(id),occupied=new Set(members.map(x=>x.midi));
    if(!n.grace&&!n.chordId&&this.simultaneous(id).some(x=>x._id!==id&&x.staff===n.staff&&x.voice===n.voice&&!members.includes(x)))throw Error("该声部同拍有冲突的音符，请先校对时值或拆分声部。");
    for(const p of pitches){if(occupied.has(p.midi))throw Error("该组已有这个音高；若是独立声部，请先拆分声部。");occupied.add(p.midi);}
    const chordId=n.chordId||(n.grace?this.freshChordId():null),ids=new Set(members.map(x=>x._id));
    const added=pitches.map(p=>{const x={...n,...p,_id:"n"+this.next++,tieOpen:false,tieClose:false};delete x.token;delete x.originalToken;delete x.annotation;if(chordId)x.chordId=chordId;validate(x);return x;});
    const base=chordId?this.notes.map(x=>ids.has(x._id)?{...x,chordId}:x):this.notes;
    this.commit([...base,...added],[n.measure]);return added.at(-1)._id;
  }
  updateGroup(id,patch,{shiftFollowing=false}={}){
    const n=this.note(id),group=this.chordMembers(id);if(!n)return;
    const ids=new Set(group.map(x=>x._id));const chordId=patch.grace&&group.length>1?(n.chordId||this.freshChordId()):null;const changed=group.map(x=>edited(x,chordId?{...patch,chordId}:patch));
    if(group.every(x=>Object.keys(patch).every(k=>x[k]===patch[k])))return;
    const delta=changed[0].duration-group[0].duration,lane=new Set(group.map(x=>x.staff+"/"+x.voice));
    const map=new Map(changed.map(x=>[x._id,x]));
    const notes=this.notes.map(x=>map.get(x._id)||(shiftFollowing&&delta&&!n.grace&&x.measure===n.measure&&lane.has(x.staff+"/"+x.voice)&&x.onset>n.onset+1e-6?edited(x,{onset:x.onset+delta}):x));
    this.commit(notes,[...group.map(x=>x.measure),...changed.map(x=>x.measure)]);
  }
  transposeGroup(id,delta){
    const group=this.chordMembers(id),ids=new Set(group.map(n=>n._id));
    if(!group.length)return;
    const notes=this.notes.map(n=>ids.has(n._id)?edited(n,{midi:n.midi+delta}):n);
    this.commit(notes,group.map(n=>n.measure));
  }
  duplicateGroup(id,onset){
    const n=this.note(id),group=this.chordMembers(id);if(!n)return;
    if(n.grace)throw Error("装饰音请使用同组添加或独立添加。");
    const chordId=n.chordId?this.freshChordId():null;
    const added=group.map(x=>{const copy={...x,_id:"n"+this.next++,onset:onset??x.onset+x.duration,onsetFraction:beatFraction(onset??x.onset+x.duration),spelling:pitchInfo(x).spelling,tieOpen:false,tieClose:false};delete copy.token;delete copy.originalToken;delete copy.annotation;if(chordId)copy.chordId=chordId;validate(copy);return copy;});
    // Do not silently merge with occupied events; choose a location explicitly.
    if(added.some(a=>this.notes.some(b=>a.measure===b.measure&&a.staff===b.staff&&a.voice===b.voice&&!b.grace&&a.onset<b.onset+b.duration-1e-6&&b.onset<a.onset+a.duration-1e-6)))throw Error("后一拍已有同声部音符，请先腾出位置或调整拍位置。");
    this.commit([...this.notes,...added],[n.measure]);return added[0]._id;
  }
  removeMany(ids){const set=new Set(ids),affected=this.notes.filter(n=>set.has(n._id)).map(n=>n.measure);if(affected.length)this.commit(this.notes.filter(n=>!set.has(n._id)),affected);}
  splitHead(id){
    const n=this.note(id);if(!n)return;
    let voice=1;while(this.notes.some(x=>x.measure===n.measure&&x.staff===n.staff&&x.voice===String(voice)))voice++;
    const next=edited(n,{voice:String(voice)});delete next.chordId;delete next.arpeggio;
    this.commit(this.notes.map(x=>x._id===id?next:x),[n.measure]);
  }
  mergeHead(id,targetId){
    const n=this.note(id),t=this.note(targetId);if(!n||!t||n===t||n.measure!==t.measure||Math.abs(n.onset-t.onset)>1e-6||n.grace!==t.grace)throw Error("请选择同一拍位置的目标音。");
    const group=this.chordMembers(targetId);if(group.some(x=>x.midi===n.midi))throw Error("目标组已有相同音高。");
    const cross=group.some(x=>x.staff!==n.staff),explicit=t.chordId||((cross||t.grace)?this.freshChordId():null);
    const ids=new Set(group.map(x=>x._id));
    const notes=this.notes.map(x=>{if(x._id===id){const next=edited(x,{voice:t.voice,duration:t.duration,stemDirection:t.stemDirection});delete next.chordId;if(explicit)next.chordId=explicit;return next;}return explicit&&ids.has(x._id)?{...x,chordId:explicit}:x;});
    this.commit(notes,[n.measure]);
  }
  update(id,patch,{shiftFollowing=false}={}){
    const n=this.note(id);if(!n)return;
    if("beamHookDirection" in patch&&Object.keys(patch).length===1){
      const event=beamTopology(this.notes,this.headers).byNote.get(id),ids=new Set(event.notes.map(x=>x._id));
      if(event.notes.every(x=>x.beamHookDirection===patch.beamHookDirection))return;
      this.commit(this.notes.map(x=>ids.has(x._id)?edited(x,patch):x),[n.measure]);return;
    }
    if(("beamMixed" in patch||"beamFan" in patch)&&Object.keys(patch).length===1){
      const group=this.beamGroup(id),ids=new Set(group.map(x=>x._id));
      if(group.every(x=>Object.keys(patch).every(k=>x[k]===patch[k])))return;
      this.commit(this.notes.map(x=>ids.has(x._id)?edited(x,patch):x),group.map(x=>x.measure));return;
    }
    if("stemDirection" in patch && Object.keys(patch).length===1){
      const info=this.beamGroupInfo(id),group=info?.mixed?this.chordMembers(id):info?this.beamGroup(id):this.chordMembers(id);if(group.every(x=>x.stemDirection===patch.stemDirection))return;
      const ids=new Set(group.map(x=>x._id));
      this.commit(this.notes.map(x=>ids.has(x._id)?edited(x,patch):x),group.map(x=>x.measure));return;
    }
    if(Object.keys(patch).some(k=>["duration","onset","measure","grace","arpeggio","tremolo","staff","voice"].includes(k))&&this.chordMembers(id).length>1){this.updateGroup(id,patch,{shiftFollowing});return;}
    if(!Object.keys(patch).some(k=>n[k]!==patch[k]))return;
    const next=edited(n,patch),delta=next.duration-n.duration;
    const notes=this.notes.map(e=>e._id===id?next:shiftFollowing&&delta&&e.measure===n.measure&&e.staff===n.staff&&e.voice===n.voice&&e.onset>n.onset?edited(e,{onset:e.onset+delta}):e);
    this.commit(notes,[n.measure,next.measure]);
  }
  add(note){while(this.note("n"+this.next))this.next++;const n={voice:"1",grace:false,tieOpen:false,tieClose:false,stemDirection:"auto",beamHookDirection:"auto",beamHookLevels:{},beamMixed:false,beamFan:"none",...note,_id:"n"+this.next++};validate(n);const a=cleanAnnotation(n.annotation);if(Object.keys(a).length)n.annotation=a;else delete n.annotation;n.onsetFraction=beatFraction(n.onset);n.durationFraction=beatFraction(n.duration);this.commit([...this.notes,n],[n.measure]);return n._id;}
  remove(id){const n=this.note(id);if(n)this.commit(this.notes.filter(e=>e._id!==id),[n.measure]);}
  annotate(id,patch){
    const n=this.note(id);if(!n)return;
    const annotation=cleanAnnotation({...n.annotation,...patch});
    if(JSON.stringify(annotation)===JSON.stringify(n.annotation||{}))return;
    const next={...n};
    if(Object.keys(annotation).length)next.annotation=annotation;else delete next.annotation;
    this.commit(this.notes.map(e=>e._id===id?next:e),[]);
  }
  measureNote(m,value){
    if(!Number.isInteger(m)||m<1||m>this.measures)return;
    const text=String(value??"").trim().slice(0,2000);
    if((this.measureNotes[m]||"")===text)return;
    this.commit(this.notes,[]);
    this.measureNotes={...this.measureNotes};
    if(text)this.measureNotes[m]=text;else delete this.measureNotes[m];
  }
  beamNeighbor(id,offset){
    const n=this.note(id);if(!n)return null;
    const topology=beamTopology(this.notes,this.headers),canonical=topology.byNote.get(id)?.note._id;
    const existing=this.beamLinks.find(r=>offset<0?r.end===canonical:r.start===canonical);
    const pair=existing?(existing.kind?specialPair(topology,this.notes,existing.start,existing.end,existing.kind):topology.pairs.get(beamKey(existing.start,existing.end))):[...topology.pairs.values()].find(({a,b})=>offset<0?b._id===canonical:a._id===canonical);
    if(!pair)return null;
    const {a,b,max,kind}=pair;
    if(!existing&&this.beamLinks.some(r=>r.start===a._id||r.end===b._id))return null;
    return {note:offset<0?a:b,start:a._id,end:b._id,max,levels:existing?.levels||0,kind};
  }
  allBeamGroups(){
    const {byNote}=beamTopology(this.notes,this.headers);
    const edges=this.beamLinks.filter(r=>byNote.has(r.start)&&byNote.has(r.end));
    const next=new Map(edges.map(r=>[r.start,r])),ends=new Set(edges.map(r=>r.end)),groups=[];
    for(const edge of edges){if(ends.has(edge.start))continue;const events=[byNote.get(edge.start)],links=[];let current=edge;
      while(current){links.push(current);events.push(byNote.get(current.end));current=next.get(current.end);}
      const notes=events.flatMap(e=>e.notes);
      groups.push({events,notes,links,mixed:notes.some(n=>n.beamMixed)||new Set(notes.map(n=>n.staff)).size>1,fan:notes.find(n=>n.beamFan&&n.beamFan!=="none")?.beamFan||"none"});
    }
    return groups;
  }
  beamGroups(m,staff){return this.allBeamGroups().filter(g=>g.notes.some(n=>n.measure===m&&n.staff===staff));}
  beamGroupInfo(id){return this.allBeamGroups().find(g=>g.notes.some(n=>n._id===id));}
  beamGroup(id){const n=this.note(id);return n?this.beamGroupInfo(id)?.notes||[n]:[];}
  beamHookLevels(id){const n=this.note(id);if(!n)return [];const l=this.beamNeighbor(id,-1),r=this.beamNeighbor(id,1);const low=Math.max(l?.levels||0,r?.levels||0);return l?.levels&&r?.levels?Array.from({length:Math.max(0,flagCount(n)-low)},(_,i)=>low+i+1):[];}
  beamHookEditable(id){return this.beamHookLevels(id).length>0;}
  setBeamHookLevel(id,level,direction){
    if(!this.beamHookLevels(id).includes(level)||!["auto","left","right"].includes(direction))throw Error("该层没有可调整的内部短符梁。");
    const event=beamTopology(this.notes,this.headers).byNote.get(id),ids=new Set(event.notes.map(n=>n._id));
    const notes=this.notes.map(n=>{if(!ids.has(n._id))return n;const beamHookLevels=cleanHookLevels(n.beamHookLevels);if(direction==="auto")delete beamHookLevels[level];else beamHookLevels[level]=direction;return edited(n,{beamHookLevels});});
    this.commit(notes,event.notes.map(n=>n.measure));
  }
  beamGroupDirection(id){const n=this.note(id),g=this.beamGroupInfo(id);return g&&!g.mixed?beamDirection(g):n?.stemDirection||"auto";}
  specialBeamCandidate(start,end,kind){
    const topology=beamTopology(this.notes,this.headers);return specialPair(topology,this.notes,start,end,kind);
  }
  setBeam(start,end,levels,kind){
    const a=this.note(start),topology=a&&beamTopology(this.notes,this.headers);
    start=topology?.byNote.get(start)?.note._id;end=topology?.byNote.get(end)?.note._id;
    const old=this.beamLinks.find(r=>r.start===start&&r.end===end);kind=kind||old?.kind;
    const pair=kind?specialPair(topology,this.notes,start,end,kind):topology?.pairs.get(beamKey(start,end));
    if(!pair||!Number.isInteger(levels)||levels<0||levels>pair.max)throw Error("连接不合法：请检查声部、拍位置、时值及是否存在中间音符。");
    if((old?.levels||0)===levels)return;
    if(levels&&this.beamLinks.some(r=>r!==old&&(r.start===start||r.end===end)))throw Error("该音符已有同方向连接，请先断开原连接。");
    this.commit(this.notes,[pair.a.measure,pair.b.measure]);
    this.beamLinks=this.beamLinks.filter(r=>!(r.start===start&&r.end===end));
    if(levels)this.beamLinks.push({start,end,levels,...(kind?{kind}:{}),...(kind==="rest"?{restDuration:pair.gap}:{})});
  }
  notationSlurMeasures(r){const a=this.note(r.start),b=this.note(r.end);return a&&b?Array.from({length:b.measure-a.measure+1},(_,i)=>a.measure+i):[];}
  addNotationSlur(start,end){
    const r={start,end};if(!slurValid(r,this.notes))throw Error("请选择同一声部中先后两个音符作为连线起止点。");
    if(this.notationSlurs.some(x=>x.start===start&&x.end===end))return;
    this.commit(this.notes,this.notationSlurMeasures(r));this.notationSlurs=[...this.notationSlurs,r];
  }
  removeNotationSlur(start,end){const r=this.notationSlurs.find(x=>x.start===start&&x.end===end);if(!r)return;this.commit(this.notes,this.notationSlurMeasures(r));this.notationSlurs=this.notationSlurs.filter(x=>x.start!==r.start||x.end!==r.end);}
  rangeNotes(r){
    const a=this.note(r.start),b=this.note(r.end);if(!a||!b)return [];
    return this.notes.filter(n=>order(n,a)>=0&&order(n,b)<=0&&(r.type!=="slur"||(a.staff===n.staff&&a.voice===n.voice))).sort(order);
  }
  addRange(raw,editId=null){
    if(!editId&&this.ranges.length>=1000)throw Error("标记已达上限。");
    if(!rangeValid(raw,this.notes))throw Error("请选择顺序正确的起止音符；连弓必须为同一声部的不同拍位置。");
    if(raw.type==="crescendo"&&Number(raw.from)>=Number(raw.to)||raw.type==="diminuendo"&&Number(raw.from)<=Number(raw.to)||raw.type==="slur"&&Number(raw.from)===Number(raw.to))throw Error("请检查起止力度或弓的位置。");
    while(this.ranges.some(r=>r.id==="r"+this.nextRange))this.nextRange++;
    const range=cleanRange(raw,this.notes,editId||"r"+this.nextRange++);
    const ids=new Set(this.rangeNotes(range).map(n=>n._id));
    if(range.type!=="phrase"&&this.ranges.some(r=>r.id!==editId&&r.type!=="phrase"&&(r.type==="slur")===(range.type==="slur")&&this.rangeNotes(r).some(n=>ids.has(n._id))))throw Error("同类运弓或力度区间不可重叠。请先删除原有标记。");
    this.commit(this.notes,[]);this.ranges=editId?this.ranges.map(r=>r.id===editId?range:r):[...this.ranges,range];return range.id;
  }
  removeRange(id){if(!this.ranges.some(r=>r.id===id))return;this.commit(this.notes,[]);this.ranges=this.ranges.filter(r=>r.id!==id);}
  bowTravel(id){
    const n=this.note(id);if(!n)return null;
    const a=n.annotation||{};
    if(a.bowFrom!=null&&a.bowTo!=null)return {from:a.bowFrom,to:a.bowTo,manual:true};
    const range=this.ranges.find(r=>r.type==="slur"&&this.rangeNotes(r).some(x=>x._id===id));
    if(!range)return null;
    const notes=this.rangeNotes(range),slots=new Map();
    for(const x of notes){const k=x.measure+"/"+x.onset;slots.set(k,Math.max(slots.get(k)||0,x.duration));}
    const total=[...slots.values()].reduce((a,b)=>a+b,0)||1;
    let elapsed=0;for(const [key,d] of slots){if(key===n.measure+"/"+n.onset)return {from:range.from+(range.to-range.from)*elapsed/total,to:range.from+(range.to-range.from)*(elapsed+d)/total,manual:false};elapsed+=d;}
    return null;
  }
  addSession(session){const data=cleanSession(session);if(data)this.sessions=[data,...this.sessions].slice(0,20);}
  removeSession(id){this.sessions=this.sessions.filter(s=>s.id!==id);}
  mark(m,value){if(value)this.reviewed.add(m);else this.reviewed.delete(m);}
  warnings(m){
    const bar=this.bar(m), seen=new Set(), warnings=[];
    for(const n of bar){
      const k=[n.staff,n.onset,n.midi].join("/");
      if(seen.has(k))warnings.push("同拍同音："+pitchInfo(n)?.name+"，检查是否重复识别（也可能是合法的声部同度）。");
      seen.add(k);
      const total=meterLength(this.header(m,n.staff,"meter"));
      if(total!==null && !n.grace && n.onset+n.duration>total+1e-6) warnings.push("音符超出拍号规定的小节长度："+pitchInfo(n)?.name);
    }
    const lanes=new Map();
    for(const n of bar.filter(n=>!n.grace)){const k=n.staff+"/"+n.voice;const a=lanes.get(k)||[];a.push(n);lanes.set(k,a);}
    for(const a of lanes.values()){
      const slots=new Map();for(const n of a){const k=n.onset,slot=slots.get(k)||[];slot.push(n);slots.set(k,slot);}
      let end=-Infinity;for(const [onset,slot] of [...slots].sort((a,b)=>a[0]-b[0])){
        if(slot.some(n=>Math.abs(n.duration-slot[0].duration)>1e-6))warnings.push("同声部同拍时值不一致：请统一时值或拆分声部。");
        if(onset<end-1e-6)warnings.push("同声部音符时值相互重叠：请检查拍位置或拆分声部。");
        end=Math.max(end,...slot.map(n=>onset+n.duration));
      }
    }
    return [...new Set(warnings)];
  }
  export(){return {...this.source,format:"xianjian-score-v2",reviewed:this.reviewed.size===this.measures,reviewedScope:"note-events",reviewedMeasures:[...this.reviewed].sort((a,b)=>a-b),measures:this.measures,headers:this.headers,measureNotes:{...this.measureNotes},nextNoteId:this.next,nextRangeId:this.nextRange,performanceRanges:clone(this.ranges),notationSlurs:clone(this.notationSlurs),beamLinks:clone(this.beamLinks),practiceSessions:clone(this.sessions),events:this.notes.map(({_id,...n})=>({...n,noteId:_id})).sort((a,b)=>a.measure-b.measure||a.staff-b.staff||a.onset-b.onset),originalKern:this.source.originalKern||this.source.kern||""};}
}
