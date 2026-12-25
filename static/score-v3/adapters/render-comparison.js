// Development-only, one-way rendering bridge. No model or writable V2
// object escapes this module. The old renderer receives disposable copies.
import {ScoreEditor,pitchInfo,cleanAnnotation} from "../../score-editor.js";
import {staffSVG,scoreSystemSVG} from "../../score.js";
import {migrateLegacy,projectLegacyReadOnly,inspectImport} from "./legacy-migration.js";
import {timing,fkey,headerValue} from "./legacy-fields.js";

const clone=x=>structuredClone(x);
const count=svg=>(svg.match(/class="score-svg-note /g)||[]).length;
const passive=svg=>svg.replace(/ tabindex="0" role="button"/g,"");
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const edge=(a,b,level)=>JSON.stringify([a,b,level??null]);

export async function createRenderComparison(raw,schema){
  const migrated=await migrateLegacy(raw,schema);
  if(migrated.status!=="ready")return {status:"blocked",message:migrated.diagnostics?.[0]?.message??"Unsupported source"};
  const {document:doc,report}=migrated,inspection=inspectImport(raw);
  const view=projectLegacyReadOnly(doc,report),s=doc.score,issues=[];
  const issue=(id,reason)=>issues.push({id,reason});
  let old;
  try{old=new ScoreEditor(clone(inspection.data));}
  catch(e){return {status:"blocked",message:"Legacy renderer cannot open source: "+e.message};}
  const mapping=new Map(),events=[],eventIds=new Map(),rows=[];
  const projectedByHead=new Map(view.events.map(n=>[n.headId,n]));
  for(const [i,n] of view.events.entries()){
    if(n.midi===null||n.spelling===null||n.onset===null||n.duration===null||n.onset<0||n.onset>128||n.duration>128||(!n.grace&&n.duration<=0)){
      issue(n.headId,"旧绘谱器无法显示该符头；V3 原数据保留");continue;
    }
    const id="n"+i, e=s.events[n.eventId];
    if(!eventIds.has(n.eventId))eventIds.set(n.eventId,"c"+eventIds.size);
    const copy={...n,noteId:id,chordId:eventIds.get(n.eventId),stemDirection:e.stem??"auto",tieOpen:false,tieClose:false};
    // Derive a duration-only reciprocal for the old flag renderer, without
    // copying an old recognition token (which may disagree with V3).
    if(e.duration.kind==="written"){
      const {num,den}=e.duration.base,reciprocal=4n*BigInt(den),divisor=BigInt(num);
      if(reciprocal%divisor===0n&&reciprocal/divisor<=1024n&&e.duration.dots<=3)
        copy.token=String(reciprocal/divisor)+".".repeat(e.duration.dots);
      else issue(n.eventId,"书写时值超出旧绘谱器精确支持范围");
    }
    if(n.grace)issue(n.eventId,"装饰音的主音锚定及书写样式需要核对");
    if(s.heads[n.headId].shape!=="normal")issue(n.headId,"特殊符头形状未显示");
    mapping.set(n.headId,id);events.push(copy);
  }
  const copies=new Map(events.map(e=>[e.noteId,e]));
  const members=new Map();
  for(const e of events){if(!members.has(e.eventId))members.set(e.eventId,[]);members.get(e.eventId).push(e);}
  const beamLinks=view.beamLinks.filter(r=>mapping.has(r.start)&&mapping.has(r.end)).map(r=>({start:mapping.get(r.start),end:mapping.get(r.end),levels:r.levels,...(r.kind?{kind:r.kind}:{}),...(r.restDuration===undefined?{}:{restDuration:r.restDuration})}));
  const notationSlurs=view.notationSlurs.filter(r=>mapping.has(r.start)&&mapping.has(r.end)).map(r=>({start:mapping.get(r.start),end:mapping.get(r.end)}));
  for(const [id,r] of Object.entries(s.relations)){
    if(r.kind==="beam"){
      for(const member of r.members)for(const e of members.get(member)??[]){
        e.beamFan=r.fan??"none";e.beamMixed=!!r.mixed;
        e.beamHookLevels=Object.fromEntries((r.hooks??[]).filter(h=>h.event===member).map(h=>[h.level,h.side]));
      }
    }else if(r.kind==="tie"){
      const a=copies.get(mapping.get(r.start.id)),b=copies.get(mapping.get(r.end.id));
      // Legacy flags cannot distinguish arbitrary endpoints. Only display a
      // same-staff same-bar unique pair; never synthesize missing endpoints.
      if(a&&b&&a.measure===b.measure&&a.staff===b.staff&&a.voice===b.voice&&a.midi===b.midi&&a.onset<b.onset&&
        events.filter(x=>x.measure===a.measure&&x.staff===a.staff&&x.voice===a.voice&&x.midi===a.midi&&x.onset===b.onset).length===1){
        a.tieOpen=true;b.tieClose=true;
      }else issue(id,"延音线端点超出旧绘谱器安全表达能力");
    }else if(r.kind==="slur"&&r.direction!=="auto")issue(id,"连音线方向未显示");
  }
  const headers=view.headers.map(({measure,staff,type,value})=>({measure,staff,type,value}));
  for(const [id,m] of Object.entries(s.marks)){
    const v=m.value;
    if(m.anchor.kind==="event"&&["arpeggio","tremolo"].includes(v.kind)){
      for(const e of members.get(m.anchor.id)??[])e[v.kind]=v.kind==="arpeggio"?v.symbol:v.strokes;
    }else if(!view.headers.some(h=>h.id===id))issue(id,"记号保留在 V3，未通过旧绘谱器显示");
  }
  const measureNotes={},performanceRanges=[];
  for(const [id,a] of Object.entries(doc.practice.annotations)){
    if(a.state!=="active"){issue(id,"练习记录失联，仅保留原数据");continue;}
    const v=a.payload;
    if(v.kind==="legacy-note"&&a.targets.length===1&&mapping.has(a.targets[0])){
      const e=copies.get(mapping.get(a.targets[0]));
      if(e.annotation){issue(id,"多个练习标注无法安全合并");continue;}
      e.annotation=cleanAnnotation(v.value);
      if(!same(e.annotation,v.value))issue(id,"部分个人标注字段超出旧显示格式");
    }else if(v.kind==="legacy-measure"&&a.targets.length===1&&typeof v.value==="string"){
      const m=s.measureOrder.indexOf(a.targets[0])+1;
      if(m>0)measureNotes[m]=v.value;else issue(id,"小节笔记目标无法显示");
    }else if(v.kind==="legacy-range"&&a.targets.length===2&&a.targets.every(t=>mapping.has(t))){
      performanceRanges.push({...clone(v.value),id:"r"+performanceRanges.length,start:mapping.get(a.targets[0]),end:mapping.get(a.targets[1])});
    }else issue(id,"练习记录仅保留在 V3");
  }
  for(const [i] of doc.practice.sessions.entries())issue("session:"+i,"历史练习会话仅作为档案，不附着到新符头");
  for(const x of view.pending)issue(x.id,x.reason);
  for(const x of view.issues)if(!issues.some(y=>y.id===x.id)&&!["arpeggio","tremolo"].includes(s.marks[x.id]?.value?.kind))issue(x.id,x.reason);
  let next;
  try{next=new ScoreEditor({events,headers,measures:view.measures,beamLinks,notationSlurs,measureNotes,performanceRanges,reviewedMeasures:view.reviewedMeasures});}
  catch(e){return {status:"blocked",message:"V3 projection cannot enter legacy renderer: "+e.message};}
  const reverse=new Map([...mapping].map(([k,v])=>[v,k]));
  const expectedBeam=new Set(beamLinks.map(r=>edge(r.start,r.end,r.levels)));
  const actualBeam=new Set(next.beamLinks.map(r=>edge(r.start,r.end,r.levels)));
  for(const r of beamLinks)if(!actualBeam.has(edge(r.start,r.end,r.levels)))issue(reverse.get(r.start),"旧绘谱器拒绝此符梁边");
  for(const r of next.beamLinks)if(!expectedBeam.has(edge(r.start,r.end,r.levels)))issue(reverse.get(r.start),"旧绘谱器改变符梁边");
  for(const r of notationSlurs)if(!next.notationSlurs.some(x=>x.start===r.start&&x.end===r.end))issue(reverse.get(r.start),"旧绘谱器拒绝此连音线");
  // Compare original input order via the migration report, not visual order.
  for(const row of report.notes){
    const src=old.notes[row.index],n=projectedByHead.get(row.head),dest=next.note(mapping.get(row.head));
    const fields=[];
    if(!src||!n||!dest)fields.push("未映射");
    else{
      const key=old.header(src.measure,src.staff,"key");
      if(src.midi!==dest.midi)fields.push("音高");
      if(pitchInfo(src,key).spelling!==pitchInfo(dest,next.header(dest.measure,dest.staff,"key")).spelling)fields.push("音名拼写");
      if(src.measure!==dest.measure||src.staff!==dest.staff||src.voice!==dest.voice)fields.push("位置/声部");
      if(src.onset!==dest.onset||fkey(timing(src,"onset",()=>{}))!==n.onsetFraction)fields.push("起拍");
      if(src.duration!==dest.duration||fkey(timing(src,"duration",()=>{}))!==n.durationFraction)fields.push("时值");
      if(src.stemDirection!==dest.stemDirection)fields.push("符干");
      if(!!src.tieOpen!==!!dest.tieOpen||!!src.tieClose!==!!dest.tieClose)fields.push("延音标志");
      if(!same(src.annotation??{},dest.annotation??{}))fields.push("个人标注");
    }
    rows.push({index:row.index,oldId:row.noteId,newId:row.head??null,measure:row.measure,fields});
  }
  // Compare normalized endpoints by original input-index identity. Counts
  // alone cannot detect a dropped edge plus a different newly drawn edge.
  const oldToNew=new Map(report.notes.filter(r=>r.head&&old.notes[r.index]&&mapping.has(r.head)).map(r=>[old.notes[r.index]._id,mapping.get(r.head)]));
  const compareEdges=(before,after,label,levels=false)=>{
    const wanted=new Set(before.map(r=>edge(oldToNew.get(r.start),oldToNew.get(r.end),levels?r.levels:null)));
    const observed=new Set(after.map(r=>edge(r.start,r.end,levels?r.levels:null)));
    for(const r of before)if(!observed.has(edge(oldToNew.get(r.start),oldToNew.get(r.end),levels?r.levels:null)))issue(r.start,label+" 原版连接未在 V3 显示");
    for(const r of after)if(!wanted.has(edge(r.start,r.end,levels?r.levels:null)))issue(reverse.get(r.start),label+" V3 显示连接与原版不同");
  };
  compareEdges(old.beamLinks,next.beamLinks,"符梁",true);
  compareEdges(old.notationSlurs,next.notationSlurs,"连音线");
  for(const r of old.ranges)if(!next.ranges.some(x=>x.start===oldToNew.get(r.start)&&x.end===oldToNew.get(r.end)&&x.type===r.type))issue(r.id,"原版练习范围未在 V3 显示");
  if(!same(old.measureNotes,next.measureNotes))issue("measureNotes","小节笔记显示不同");
  const originalReviewed=[...old.reviewed].sort((a,b)=>a-b),newReviewed=[...next.reviewed].sort((a,b)=>a-b);
  if(!same(originalReviewed,newReviewed))issue("review","节奏确认范围不同；以 V3 明确保留的范围为准");
  const staves=[...new Set(Object.values(s.staves).map(x=>x.order))].sort((a,b)=>a-b);
  // Effective headers are compared at each change slot, not by raw
  // serialization (an optional leading M in a meter is semantically equal).
  const slots=new Map([...old.headers,...next.headers].map(h=>[JSON.stringify([h.measure,h.staff,h.type]),h]));
  for(const {measure,staff,type} of slots.values()){
    const normalized=e=>{const value=e.header(measure,staff,type);return value?headerValue({type,value})??value:null;};
    if(!same(normalized(old),normalized(next)))issue(measure+"/"+staff+"/"+type,"谱表头显示信息不同");
  }
  const render=(e,m)=>passive(staves.length>1?scoreSystemSVG(e,m,staves,null,true):staffSVG(e,m,staves[0],null,true));
  return Object.freeze({status:"ready",measures:view.measures,summary:{oldHeads:old.notes.length,newHeads:next.notes.length,matchingHeads:rows.filter(r=>!r.fields.length).length,oldBeams:old.beamLinks.length,newBeams:next.beamLinks.length,oldSlurs:old.notationSlurs.length,newSlurs:next.notationSlurs.length,oldRhythmClaims:old.reviewed.size,newRhythmClaims:next.reviewed.size},rows,issues,migrationIssues:report.issues.map(x=>({id:x.id,code:x.code,reason:x.message})),
    renderMeasure(m){
      if(!Number.isInteger(m)||m<1||m>view.measures)throw RangeError("Invalid measure");
      const before=render(old,m),after=render(next,m);
      return {before,after,beforeHeads:count(before),afterHeads:count(after),rows:rows.filter(r=>r.measure===m)};
    }});
}
