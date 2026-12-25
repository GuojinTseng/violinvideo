// Explicit notation changes: never infer a missing note, a silent gap, or
// a relation endpoint. All operations share the existing snapshot journal.
import {createIdAllocator} from "../domain/document.js";
import {anchorTarget,relationTargets} from "../domain/references.js";
import {add,compare,multiply,durationValue,ZERO} from "../fraction.js";
import {normalizedDuration,normalizedOffset} from "./rhythm.js";
import {validRelation} from "./relations.js";
import {buildReadIndex} from "../indexes/read-index.js";
const own=(o,k)=>Object.hasOwn(o,k),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),unique=a=>[...new Set(a)];
const blocked=(message,extra={})=>({status:"blocked",message,...extra});
const keys=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&same(Object.keys(o).sort(),k.split(" ").sort());
const id=x=>typeof x==="string"&&x.length>0&&x.length<=96;
const nullable=x=>x===null||id(x);
const ids=(a,min=1)=>Array.isArray(a)&&a.length>=min&&a.length<=128&&a.every(id)&&unique(a).length===a.length;
const direction=x=>["auto","up","down"].includes(x);
const integer=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;
const oneOf=(x,a)=>a.includes(x);
function anchor(v){
  if(keys(v,"kind id")&&["event","head"].includes(v.kind)&&id(v.id))return {kind:v.kind,id:v.id};
  if(keys(v,"kind measure offset side")&&v.kind==="time"&&id(v.measure)&&normalizedOffset(v.offset)&&["before","after"].includes(v.side))
    return {kind:"time",measure:v.measure,offset:normalizedOffset(v.offset),side:v.side};
  return null;
}
function scope(v){
  if(keys(v,"kind")&&v.kind==="score")return {kind:"score"};
  if(keys(v,"kind id")&&oneOf(v.kind,["staff","part","voice"])&&id(v.id))return {kind:v.kind,id:v.id};
  return null;
}
function notationValue(v){
  if(v?.kind==="tempo"&&keys(v,"kind unit bpm")){
    const unit=normalizedOffset(v.unit);
    // BPM may exceed the 128-quarter-note editing budget. Normalize it
    // separately as a positive exact fraction, bounded to 400.
    const tempo=normalizedDuration({kind:"exact",value:v.bpm});
    const quick=v.bpm?.den==="1"&&/^[1-9][0-9]{0,2}$/.test(v.bpm?.num)&&Number(v.bpm.num)<=400&&keys(v.bpm,"den num");
    if(unit?.num!=="0"&&unit&&(tempo||quick))return {kind:"tempo",unit,bpm:tempo?.value??{num:v.bpm.num,den:v.bpm.den}};
  }
  if(v?.kind==="tremolo"&&keys(v,"kind strokes")&&integer(v.strokes,1,4))return {kind:v.kind,strokes:v.strokes};
  if(!keys(v,"kind symbol")||typeof v.symbol!=="string")return null;
  const allowed={bow:["up","down"],fingering:["0","1","2","3","4"],articulation:["accent","marcato","staccato","staccatissimo","tenuto","portato","fermata"],
    dynamic:["ppp","pp","p","mp","mf","f","ff","fff","sfz","fp"],ornament:["trill","mordent","turn","harmonic"],arpeggio:["up","down","plain"]};
  if(own(allowed,v.kind)&&allowed[v.kind].includes(v.symbol)||v.kind==="text"&&v.symbol.length>0&&v.symbol.length<=256)return {kind:v.kind,symbol:v.symbol};
  return null;
}
export const isNotationCommand=c=>["setBeam","removeNotationRelation","setArc","setGraceGroup","setTuplet","removeTuplet","setStem","setHeadNotation","setNotationMark","removeNotationMark","setPracticeText","removePracticeText"].includes(c?.kind);
export function normalizeNotationCommand(c){
  if(c?.kind==="setBeam"&&keys(c,"kind relationId members levels hooks fan mixed")&&nullable(c.relationId)&&ids(c.members,2)&&Array.isArray(c.levels)&&c.levels.length===c.members.length-1&&c.levels.every(n=>integer(n,1,5))&&
    Array.isArray(c.hooks)&&c.hooks.length<=c.members.length*5&&c.hooks.every(h=>keys(h,"event level side")&&id(h.event)&&integer(h.level,2,5)&&oneOf(h.side,["left","right"]))&&oneOf(c.fan,["none","accelerate","decelerate"])&&typeof c.mixed==="boolean")
    return {kind:c.kind,relationId:c.relationId,members:[...c.members],levels:[...c.levels],hooks:c.hooks.map(h=>({event:h.event,level:h.level,side:h.side})),fan:c.fan,mixed:c.mixed};
  if(c?.kind==="setArc"&&keys(c,"kind relationId relationKind startId endId direction")&&nullable(c.relationId)&&oneOf(c.relationKind,["tie","slur"])&&id(c.startId)&&id(c.endId)&&direction(c.direction)&&(c.relationKind!=="tie"||c.direction==="auto"))
    return {kind:c.kind,relationId:c.relationId,relationKind:c.relationKind,startId:c.startId,endId:c.endId,direction:c.direction};
  if(c?.kind==="setGraceGroup"&&keys(c,"kind relationId mainEventId members side style")&&id(c.relationId)&&id(c.mainEventId)&&ids(c.members)&&oneOf(c.side,["before","after"])&&oneOf(c.style,["slashed","plain","unknown"]))
    return {kind:c.kind,relationId:c.relationId,mainEventId:c.mainEventId,members:[...c.members],side:c.side,style:c.style};
  if(c?.kind==="setTuplet"&&keys(c,"kind relationId members actual normal unit bracket number direction writtenDurations")&&nullable(c.relationId)&&ids(c.members,2)&&integer(c.actual,2,32)&&integer(c.normal,1,32)&&c.actual!==c.normal&&
    normalizedOffset(c.unit)?.num!=="0"&&normalizedOffset(c.unit)&&oneOf(c.bracket,["auto","show","hide"])&&oneOf(c.number,["auto","ratio","hide"])&&direction(c.direction)&&Array.isArray(c.writtenDurations)&&c.writtenDurations.length===c.members.length){
    const writtenDurations=c.writtenDurations.map(normalizedDuration);if(writtenDurations.every(d=>d?.kind==="written"))return {kind:c.kind,relationId:c.relationId,members:[...c.members],actual:c.actual,normal:c.normal,unit:normalizedOffset(c.unit),bracket:c.bracket,number:c.number,direction:c.direction,writtenDurations};
  }
  if(oneOf(c?.kind,["removeNotationRelation","removeTuplet"])&&keys(c,"kind relationId")&&id(c.relationId))return {kind:c.kind,relationId:c.relationId};
  if(c?.kind==="setStem"&&keys(c,"kind eventId direction")&&id(c.eventId)&&direction(c.direction))return {kind:c.kind,eventId:c.eventId,direction:c.direction};
  if(c?.kind==="setHeadNotation"&&keys(c,"kind headId display shape")&&id(c.headId)&&oneOf(c.display,["auto","explicit","cautionary","hidden"])&&oneOf(c.shape,["normal","diamond"]))return {kind:c.kind,headId:c.headId,display:c.display,shape:c.shape};
  if(c?.kind==="setNotationMark"&&keys(c,"kind markId anchor scope value")&&nullable(c.markId)){
    const a=anchor(c.anchor),s=scope(c.scope),value=notationValue(c.value);if(a&&s&&value)return {kind:c.kind,markId:c.markId,anchor:a,scope:s,value};
  }
  if(c?.kind==="removeNotationMark"&&keys(c,"kind markId")&&id(c.markId))return {kind:c.kind,markId:c.markId};
  if(c?.kind==="setPracticeText"&&keys(c,"kind annotationId targets text")&&nullable(c.annotationId)&&ids(c.targets)&&typeof c.text==="string"&&c.text.length>0&&c.text.length<=4096)
    return {kind:c.kind,annotationId:c.annotationId,targets:[...c.targets],text:c.text};
  if(c?.kind==="removePracticeText"&&keys(c,"kind annotationId")&&id(c.annotationId))return {kind:c.kind,annotationId:c.annotationId};
  return null;
}
export function beamFlags(e){
  const d=e?.duration;
  if(d?.kind!=="written"||d.base.num!=="1")return 0;
  const n=BigInt(d.base.den);
  return n>0n&&(n&(n-1n))===0n?Math.min(64,n.toString(2).length-1):0;
}
function adjacent(base,a,b){
  const {document:{score:s},index}=base,p=index.positionOf(a),q=index.positionOf(b),d=index.durationOf(a);
  if(!p?.offset||!q?.offset||!d)return false;
  const end=add(p.offset,d);
  return p.measure===q.measure?compare(end,q.offset)===0:index.measureOrdinal(q.measure)===index.measureOrdinal(p.measure)+1&&s.measures[p.measure].length!==null&&compare(end,s.measures[p.measure].length)===0&&q.offset.num==="0";
}
export function validateBeam(base,r,ignore=null){
  const {document:{score:s},index}=base,events=r.members.map(id=>s.events[id]);
  if(events.some(e=>!e||e.duration.kind==="measure")||events[0]?.kind!=="noteGroup"||events.at(-1)?.kind!=="noteGroup")return "Beam requires live note endpoints";
  const part=s.staves[events[0].staff].part;
  if(events.some(e=>s.staves[e.staff].part!==part))return "Cross-part beams are not supported";
  const grace=events[0].position.kind==="grace";
  if(events.some(e=>(e.position.kind==="grace")!==grace))return "Normal and grace beams must remain separate";
  if(r.members.some(id=>index.relationsFor(id).some(x=>x!==ignore&&s.relations[x].kind==="beam")))return "Event already belongs to another beam";
  for(let i=0;i<r.levels.length;i++){
    const a=events[i],b=events[i+1],aid=r.members[i],bid=r.members[i+1],level=r.levels[i];
    if(a.kind==="noteGroup"&&beamFlags(a)<level||b.kind==="noteGroup"&&beamFlags(b)<level)return "Beam level exceeds written flags";
    if(grace){
      if(a.position.group!==b.position.group||index.positionOf(bid).graceOrder!==index.positionOf(aid).graceOrder+1||a.kind!=="noteGroup"||b.kind!=="noteGroup")return "Grace beam members must be adjacent in one group";
    }else{
      if(!adjacent(base,aid,bid))return "Beam gap requires explicit contiguous rest events; missing time is not a rest";
      if(a.voice!==b.voice&&a.staff===b.staff)return "Beam cannot cross voices on the same staff";
      if(a.voice!==b.voice&&(a.kind==="rest"||b.kind==="rest"))return "Cross-voice rest beam requires explicit repair";
      // Do not skip an intervening event from either affected lane.
      const p=index.positionOf(aid),q=index.positionOf(bid);
      if(p.measure===q.measure&&unique([a.voice,b.voice]).some(v=>index.eventsInMeasure(p.measure,v).some(x=>x!==aid&&x!==bid&&s.events[x].position.kind==="time"&&compare(index.positionOf(x).offset,p.offset)>0&&compare(index.positionOf(x).offset,q.offset)<0)))return "Another event intervenes between beam endpoints";
    }
  }
  const used=new Set();
  for(const h of r.hooks){
    const i=r.members.indexOf(h.event),k=h.event+":"+h.level,edge=h.side==="left"?i-1:i;
    if(i<1||i>=events.length-1||used.has(k)||events[i].kind!=="noteGroup"||beamFlags(events[i])<h.level||edge<0||edge>=r.levels.length||h.level<=Math.max(r.levels[i-1]??0,r.levels[i]??0))return "Hook must be an unconnected written inner flag, with unique direction";
    used.add(k);
  }
  return null;
}
function eventOf(s,a){return a.kind==="head"?s.heads[a.id]?.event:a.kind==="event"?a.id:null;}
function markValid(base,m){
  const s=base.document.score,a=m.anchor,v=m.value,eid=eventOf(s,a),e=s.events[eid];
  if(m.scope.kind!=="score"&&!own(s[m.scope.kind==="staff"?"staves":m.scope.kind+"s"],m.scope.id))return false;
  if(v.kind==="tempo"){
    if(a.kind!=="time"||!own(s.measures,a.measure)||!["score","staff"].includes(m.scope.kind))return false;
    const len=s.measures[a.measure].length;return len===null||compare(a.offset,len)<0;
  }
  if(!e||e.kind!=="noteGroup"||a.kind==="head"&&!own(s.heads,a.id))return false;
  if(v.kind==="arpeggio"&&(a.kind!=="event"||base.index.headsFor(eid).length<2)||v.kind==="tremolo"&&a.kind!=="event"||v.kind==="fingering"&&a.kind!=="head")return false;
  if(m.scope.kind==="voice"&&m.scope.id!==e.voice||m.scope.kind==="staff"&&m.scope.id!==(a.kind==="head"?s.heads[a.id].staff??e.staff:e.staff)||m.scope.kind==="part"&&m.scope.id!==s.staves[e.staff].part)return false;
  return true;
}
export function planNotationChange(base,c){
  try{
    const doc=base.document,s=doc.score,index=base.index,trial=structuredClone(doc),t=trial.score,allocator=createIdAllocator(doc),changes=[],warnings=[],affected=new Set(),relationIds=new Set();
    let nextId=doc.identity.nextId;
    const alloc=()=>{const a=allocator.allocate();nextId=a.nextId;return a.id;};
    const tables={relation:t.relations,event:t.events,head:t.heads,mark:t.marks,annotation:trial.practice.annotations,pending:trial.pending,issue:trial.review.issues};
    const touch=target=>{const m=s.measures[target]?target:index.positionOf(s.heads[target]?.event??target)?.measure;if(m)affected.add(m);};
    const set=(kind,id,after)=>{
      const tab=tables[kind],before=own(tab,id)?tab[id]:null;
      if(same(before,after))return;
      changes.push({kind,id,before,after});if(after===null)delete tab[id];else tab[id]=after;
      if(kind==="relation"){relationIds.add(id);for(const r of [before,after])if(r)relationTargets(r).forEach(touch);}
      if(kind==="head"||kind==="event")touch(id);
      if(kind==="mark")for(const m of [before,after])if(m)touch(anchorTarget(m.anchor));
    };
    const detach=id=>{for(const [aid,a] of Object.entries(trial.practice.annotations))if(a.state==="active"&&a.targets.includes(id)){set("annotation",aid,{...a,state:"detached"});warnings.push("Personal annotation retained but detached: "+aid);}};
    const relationId=(rid,kind)=>rid===null?alloc():s.relations[rid]?.kind===kind?rid:null;
    if(c.kind==="setBeam"){
      const pending=c.relationId===null?null:doc.pending[c.relationId],raw=pending?.raw?.value;
      const repairable=pending&&(raw?.kind==="beam"||typeof raw?.start==="string"&&typeof raw?.end==="string"&&integer(raw?.levels,1,5))&&
        pending.formerTargets.filter(id=>own(s.events,id)).every(id=>c.members.includes(id));
      const rid=repairable?c.relationId:relationId(c.relationId,"beam");if(!rid)return blocked("Unknown beam or pending beam requires explicit original targets");
      const r={kind:"beam",members:c.members,levels:c.levels,hooks:c.hooks,fan:c.fan,mixed:c.mixed};
      const error=validateBeam(base,r,c.relationId);if(error)return blocked(error);
      if(repairable){
        set("pending",rid,null);
        for(const [iid,issue] of Object.entries(doc.review.issues))if(issue.state!=="resolved"&&issue.targets[0]===rid&&(issue.rule==="migration.pending"||issue.rule.startsWith("command.")))
          set("issue",iid,{...issue,state:"resolved",revision:doc.revision+1});
      }
      set("relation",rid,r);
      if(c.fan!=="none"||c.mixed||unique(c.members.map(id=>s.events[id].staff)).length>1)warnings.push("Complex beam geometry requires visual review; exact structure retained");
    }else if(c.kind==="setArc"){
      const rid=relationId(c.relationId,c.relationKind);if(!rid)return blocked("Unknown or incompatible arc");
      const old=s.relations[rid],kind=c.relationKind,a=kind==="tie"?"head":"event";
      if(old&&old.start.kind!==a||old&&old.end.kind!==a)return blocked("Nonstandard original anchor requires explicit repair");
      const r={kind,start:{kind:a,id:c.startId},end:{kind:a,id:c.endId},...(kind==="slur"?{direction:c.direction,...(old?.symbol===undefined?{}:{symbol:old.symbol})}:{})};
      const error=validRelation(base,r,c.relationId);if(error)return blocked(error);
      set("relation",rid,r);
    }else if(c.kind==="removeNotationRelation"){
      const r=s.relations[c.relationId];if(!r||!["beam","tie","slur","alternation","hairpin","octave"].includes(r.kind))return blocked("Only non-owning notation relation can be removed; use dedicated tuplet/grace command");
      set("relation",c.relationId,null);detach(c.relationId);
    }else if(c.kind==="setGraceGroup"){
      const r=s.relations[c.relationId],main=s.events[c.mainEventId];
      if(r?.kind!=="grace"||!main||main.kind!=="noteGroup"||main.position.kind!=="time"||!same([...r.members].sort(),[...c.members].sort()))return blocked("Explicit main event and unchanged grace membership required");
      if(c.members.some(id=>s.events[id]?.position.group!==c.relationId||s.events[id].voice!==main.voice))return blocked("Grace members must remain in their source voice");
      const before=index.positionOf(r.members[0]),after=index.positionOf(c.mainEventId);
      if(before?.measure!==after?.measure||!before.offset||!after.offset||compare(before.offset,after.offset)!==0)return blocked("Grace re-anchor must preserve original exact time");
      set("relation",c.relationId,{...r,main:{kind:"event",id:c.mainEventId},members:c.members,side:c.side,style:c.style});
      const next={document:trial,index:buildReadIndex(trial)};
      for(const rid of unique(c.members.flatMap(id=>index.relationsFor(id))))if(s.relations[rid].kind==="beam"&&validateBeam(next,s.relations[rid],rid))return blocked("Grace order conflicts with existing beam; detach or repair beam first",{relationIds:[rid]});
    }else if(c.kind==="setTuplet"||c.kind==="removeTuplet"){
      const removing=c.kind==="removeTuplet",old=c.relationId===null?null:s.relations[c.relationId],rid=removing?c.relationId:relationId(c.relationId,"tuplet");
      if(!rid||c.relationId!==null&&old?.kind!=="tuplet")return blocked("Unknown tuplet");
      const members=removing?old.members.map(x=>x.id):c.members;
      if(old&&(old.members.some(x=>x.kind!=="event")||index.relationsFor(rid).length||!same(old.members.map(x=>x.id),members)))return blocked("Nested tuplets or changed membership need dedicated editor");
      if(members.some(id=>!s.events[id]||s.events[id].position.kind!=="time"||s.events[id].duration.kind==="measure"||
        index.relationsFor(id).some(r=>r!==rid&&!["beam","tie","slur"].includes(s.relations[r].kind))))return blocked("Tuplet members must be ordinary independent events");
      const first=s.events[members[0]];
      if(members.some(id=>s.events[id].voice!==first.voice||s.events[id].position.measure!==first.position.measure)||members.slice(1).some((id,i)=>!adjacent(base,members[i],id)))return blocked("Tuplet members must be contiguous in one voice and measure");
      if(removing){
        if(members.some(id=>index.relationsFor(id).some(r=>s.relations[r].kind==="beam")))return blocked("Remove beam first to preserve written flag semantics");
        for(const id of members)set("event",id,{...s.events[id],duration:{kind:"exact",value:index.durationOf(id)}});
        set("relation",rid,null);detach(rid);warnings.push("Effective durations preserved as exact values; written tuplet notation removed");
      }else{
        const ratio={num:String(c.normal),den:String(c.actual)},sum=c.writtenDurations.reduce((n,d)=>add(n,durationValue(d)),ZERO);
        if(compare(sum,multiply(c.unit,{num:String(c.actual),den:"1"}))!==0)return blocked("Written members must sum to actual × unit");
        for(const [i,id] of members.entries()){
          if(compare(durationValue(c.writtenDurations[i],{ratios:[ratio]}),index.durationOf(id))!==0)return blocked("Tuplet must preserve each existing effective duration",{eventIds:[id]});
          set("event",id,{...s.events[id],duration:c.writtenDurations[i]});
        }
        set("relation",rid,{kind:"tuplet",members:members.map(id=>({kind:"event",id})),actual:c.actual,normal:c.normal,unit:c.unit,bracket:c.bracket,number:c.number,direction:c.direction});
        const next={document:trial,index:buildReadIndex(trial)};
        for(const b of unique(members.flatMap(id=>index.relationsFor(id))))if(s.relations[b].kind==="beam"&&validateBeam(next,s.relations[b],b))return blocked("Tuplet notation invalidates an existing beam",{relationIds:[b]});
      }
    }else if(c.kind==="setStem"){
      const e=s.events[c.eventId];if(e?.kind!=="noteGroup")return blocked("Stem belongs to a note group");
      set("event",c.eventId,{...e,stem:c.direction});
      if(index.relationsFor(c.eventId).some(id=>s.relations[id].kind==="beam"))warnings.push("Beam geometry requires visual review after stem direction change");
    }else if(c.kind==="setHeadNotation"){
      const h=s.heads[c.headId];if(!h)return blocked("Unknown head");
      set("head",c.headId,{...h,display:c.display,shape:c.shape});
    }else if(c.kind==="setNotationMark"){
      const m={anchor:c.anchor,scope:c.scope,value:c.value},old=s.marks[c.markId];
      if(c.markId!==null&&(!old||old.value.kind!==m.value.kind||!notationValue(old.value)))return blocked("Unknown or incompatible original mark");
      if(!markValid(base,m))return blocked("Mark anchor, scope, or notation type is incompatible");
      if(Object.entries(s.marks).some(([id,x])=>id!==c.markId&&x.value.kind===m.value.kind&&same(x.anchor,m.anchor)&&same(x.scope,m.scope)))return blocked("Same type of notation mark already exists at target");
      set("mark",c.markId??alloc(),m);
    }else if(c.kind==="removeNotationMark"){
      const m=s.marks[c.markId];if(!m||!notationValue(m.value))return blocked("Use dedicated editor for this mark");
      set("mark",c.markId,null);detach(c.markId);
    }else if(c.kind==="setPracticeText"||c.kind==="removePracticeText"){
      const old=doc.practice.annotations[c.annotationId],remove=c.kind==="removePracticeText";
      if(c.annotationId!==null&&old?.payload?.kind!=="practice-text")return blocked("Only explicit practice-text annotations editable here");
      if(remove)set("annotation",c.annotationId,null);
      else{
        if(c.targets.some(id=>!s.heads[id]&&!s.events[id]&&!s.measures[id]&&!s.relations[id]&&!s.marks[id]))return blocked("Practice note targets must be live score objects");
        set("annotation",c.annotationId??alloc(),{targets:c.targets,state:"active",payload:{kind:"practice-text",text:c.text}});
      }
      // Personal text must not invalidate original notation confirmations.
    }else return blocked("Unsupported notation command");
    return changes.length?{status:"planned",changes,affectedMeasures:[...affected],relationIds:[...relationIds],warnings,nextId}:{status:"unchanged"};
  }catch(error){return blocked("Notation operation rejected: "+String(error?.message??error));}
}
