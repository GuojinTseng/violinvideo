// S4 explicit structural editing. No implicit note fill, renumbering, or
// reconstruction. All changes use the existing verified command journal.
import {createIdAllocator} from "../domain/document.js";
import {anchorTarget,relationTargets} from "../domain/references.js";
import {buildReadIndex} from "../indexes/read-index.js";
import {add,compare,subtract,ZERO} from "../fraction.js";
import {normalizedOffset,normalizedDuration,checkPlacement} from "./rhythm.js";
import {validRelation} from "./relations.js";
import {beamFragments} from "./removal.js";
const own=(o,k)=>Object.hasOwn(o,k),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const eq=(a,b)=>compare(a,b)===0,uniq=a=>[...new Set(a)],blocked=(message,extra={})=>({status:"blocked",message,...extra});
const keys=(o,k)=>o&&typeof o==="object"&&same(Object.keys(o).sort(),k.split(" ").sort());
const id=x=>typeof x==="string"&&x.length>0;
const mode=x=>["regular","pickup","irregular","unknown"].includes(x);
const label=x=>typeof x==="string"&&x.length<=256;
function measureFields(c){
  const length=c.length===null?null:normalizedOffset(c.length);
  if(!label(c.label)||!mode(c.mode)||c.length!==null&&(!length||length.num==="0"))return null;
  return {label:c.label,length,mode:c.mode};
}
export function normalizeMeasureCommand(c){
  if(!c)return null;
  if(c.kind==="insertMeasure"&&keys(c,"kind afterId label length mode")&&(c.afterId===null||id(c.afterId))){
    const fields=measureFields(c);return fields?{kind:c.kind,afterId:c.afterId,...fields}:null;
  }
  if(c.kind==="setMeasure"&&keys(c,"kind measureId label length mode")&&id(c.measureId)){
    const fields=measureFields(c);return fields?{kind:c.kind,measureId:c.measureId,...fields}:null;
  }
  if(c.kind==="deleteMeasure"&&keys(c,"kind measureId")&&id(c.measureId))return {kind:c.kind,measureId:c.measureId};
  if(c.kind==="moveMeasure"&&keys(c,"kind measureId afterId")&&id(c.measureId)&&(c.afterId===null||id(c.afterId)))
    return {kind:c.kind,measureId:c.measureId,afterId:c.afterId};
  if(c.kind==="splitMeasure"&&keys(c,"kind measureId cut rightLabel leftMode rightMode")&&id(c.measureId)&&label(c.rightLabel)&&mode(c.leftMode)&&mode(c.rightMode)){
    const cut=normalizedOffset(c.cut);if(cut?.num!=="0"&&cut)return {kind:c.kind,measureId:c.measureId,cut,rightLabel:c.rightLabel,leftMode:c.leftMode,rightMode:c.rightMode};
  }
  if(c.kind==="mergeMeasures"&&keys(c,"kind firstId secondId mode")&&id(c.firstId)&&id(c.secondId)&&mode(c.mode))
    return {kind:c.kind,firstId:c.firstId,secondId:c.secondId,mode:c.mode};
  if(c.kind==="addMeasureRest"&&keys(c,"kind measureId voiceId staffId")&&[c.measureId,c.voiceId,c.staffId].every(id))
    return {kind:c.kind,measureId:c.measureId,voiceId:c.voiceId,staffId:c.staffId};
  if(c.kind==="groupMeasureRests"&&keys(c,"kind measureIds voiceId")&&id(c.voiceId)&&Array.isArray(c.measureIds)&&c.measureIds.length>=2&&c.measureIds.length<=128&&c.measureIds.every(id)&&uniq(c.measureIds).length===c.measureIds.length)
    return {kind:c.kind,measureIds:c.measureIds,voiceId:c.voiceId};
  if(c.kind==="ungroupMeasureRests"&&keys(c,"kind relationId")&&id(c.relationId))return {kind:c.kind,relationId:c.relationId};
  if(c.kind==="resizeMeasureRest"&&keys(c,"kind eventId duration")&&id(c.eventId)){
    const duration=normalizedDuration(c.duration);if(duration)return {kind:c.kind,eventId:c.eventId,duration};
  }
  return null;
}
function makePlan(base){
  const doc=base.document,trial=structuredClone(doc),s=trial.score,allocator=createIdAllocator(doc),changes=[],warnings=[],affected=new Set();
  let nextId=doc.identity.nextId;
  const alloc=()=>{const a=allocator.allocate();nextId=a.nextId;return a.id;};
  const tables={measure:s.measures,event:s.events,mark:s.marks,relation:s.relations,annotation:trial.practice.annotations,issue:trial.review.issues};
  function set(kind,id,after){
    const t=tables[kind],before=own(t,id)?t[id]:null;
    if(same(before,after))return;
    changes.push({kind,id,before,after});if(after===null)delete t[id];else t[id]=after;
  }
  function order(after){
    if(same(s.measureOrder,after))return;
    changes.push({kind:"measureOrder",id:"measureOrder",before:s.measureOrder,after});s.measureOrder=after;
  }
  function detach(target){
    for(const [aid,a] of Object.entries(trial.practice.annotations))if(a.state==="active"&&a.targets.includes(target)){
      set("annotation",aid,{...a,state:"detached"});warnings.push("Personal annotation retained but detached: "+aid);
    }
  }
  return {trial,s,alloc,set,order,detach,warnings,affected,changes,result:()=>changes.length?{status:"planned",changes,warnings,affectedMeasures:[...affected],relationIds:changes.filter(c=>c.kind==="relation").map(c=>c.id),nextId}:{status:"unchanged"}};
}
const navigation=r=>["repeat","ending","jump","multiRest"].includes(r.kind);
const contextMark=m=>["clef","key","meter","navigation"].includes(m.value.kind);
const anchorsFor=r=>r.kind==="grace"?[r.main]:r.start&&r.end?[r.start,r.end]:[];
function targetMeasure(base,t){
  const s=base.document.score;
  return own(s.measures,t)?t:base.index.positionOf(s.heads[t]?.event??t)?.measure;
}
// Navigation ranges are not inferred; order edits across their scope are
// blocked, even when neither endpoint is the edited bar.
function protectedNavigation(base,affected){
  const s=base.document.score,index=base.index,ord=m=>index.measureOrdinal(m),ords=[...affected].map(ord).filter(n=>n!==null);
  if(!ords.length)return [];
  return Object.entries(s.relations).filter(([,r])=>{
    if(!navigation(r))return false;
    const nodes=relationTargets(r).map(t=>targetMeasure(base,t)).map(ord).filter(n=>n!==null);
    return nodes.length===0||ords.some(n=>n>=Math.min(...nodes)&&n<=Math.max(...nodes));
  }).map(([id])=>id);
}
function protectOrder(base,p){
  const s=base.document.score,n={document:p.trial,index:buildReadIndex(p.trial)},affected=p.affected;
  for(const [rid,r] of Object.entries(s.relations)){
    if(!own(n.document.score.relations,rid))continue;
    const touched=relationTargets(r).some(t=>affected.has(targetMeasure(base,t)));
    const a=n.document.score.relations[rid];
    if(r.kind==="tie"||r.kind==="slur"&&r.start.kind==="event"&&r.end.kind==="event"){
      if(!validRelation(base,r,rid)&&validRelation(n,a,rid))return blocked("Measure operation would break an existing tie or slur",{relationIds:[rid]});
      if(touched&&validRelation(base,r,rid))return blocked("Existing unverified relation requires explicit repair",{relationIds:[rid]});
    }else if(r.kind==="beam"){
      const good=b=>{const pieces=beamFragments(b,r,new Set());return pieces.length===1&&same(pieces[0],r);};
      if(good(base)&&!good(n))return blocked("Measure operation would break an existing beam",{relationIds:[rid]});
      if(touched&&!good(base))return blocked("Ambiguous beam requires explicit structural review",{relationIds:[rid]});
    }else if(touched&&!same(r,a))return blocked("Complex relation anchor requires explicit repair",{relationIds:[rid]});
    else if(touched)return blocked("Complex relation scope requires explicit review",{relationIds:[rid]});
  }
  return null;
}
function restPlan(base,c,p){
  const {document:{score:s},index}=base;
  if(c.kind==="addMeasureRest"){
    const {measureId:m,staffId,voiceId}=c;
    if(!own(s.measures,m)||!own(s.staves,staffId)||!own(s.voices,voiceId)||s.staves[staffId].part!==s.voices[voiceId].part)return blocked("Unknown or incompatible measure, staff or voice");
    if(s.measures[m].length===null)return blocked("Whole-measure rest requires explicit known measure length");
    if(index.eventsInMeasure(m,voiceId).length)return blocked("Whole-measure rest requires an empty voice in that measure");
    if(index.relationsFor(m).some(r=>s.relations[r].kind==="multiRest"))return blocked("Multi-measure rest scope requires dedicated editing");
    p.set("event",p.alloc(),{kind:"rest",staff:staffId,voice:voiceId,position:{kind:"time",measure:m,offset:ZERO,side:"after"},duration:{kind:"measure"}});p.affected.add(m);
  }else{
    const e=s.events[c.eventId];
    if(!e||e.kind!=="rest"||e.duration.kind!=="measure"||e.position.kind!=="time")return blocked("Only an explicit whole-measure rest can be resized");
    const m=e.position.measure;
    if(index.relationsFor(c.eventId).length||index.relationsFor(m).some(r=>s.relations[r].kind==="multiRest"))return blocked("Linked rest requires explicit relation repair");
    const edited={...e,duration:c.duration},d=index.durationOf(c.eventId);
    if(d===null)return blocked("Whole-measure rest length is unknown; set measure length first");
    const check=checkPlacement(base,edited,{id:c.eventId,before:index.positionOf(c.eventId),beforeDuration:d});
    if(check.status!=="valid")return check;
    p.set("event",c.eventId,edited);p.affected.add(m);p.warnings.push(...check.warnings,"Remaining measure time is unknown, not an inferred rest");
  }
  return p.result();
}
function groupRests(base,c,p){
  const {document:{score:s},index}=base;
  if(c.kind==="ungroupMeasureRests"){
    const r=s.relations[c.relationId];
    if(!r||r.kind!=="multiRest")return blocked("Unknown multi-measure rest group");
    p.set("relation",c.relationId,null);p.detach(c.relationId);
    r.measures.forEach(m=>p.affected.add(m));p.warnings.push("Only group display removed; individual measures and explicit rest events retained");
  }else{
    if(!own(s.voices,c.voiceId))return blocked("Unknown voice");
    const first=index.measureOrdinal(c.measureIds[0]);
    if(first===null||c.measureIds.some((m,i)=>index.measureOrdinal(m)!==first+i))return blocked("Multi-measure rest requires explicitly ordered consecutive measures");
    for(const m of c.measureIds){
      const events=index.eventsInMeasure(m,c.voiceId);
      if(events.length!==1||s.measures[m].length===null||s.events[events[0]].kind!=="rest"||s.events[events[0]].duration.kind!=="measure")return blocked("Each actual measure must already have an explicit whole-measure rest in this voice",{measureId:m});
      if(index.relationsFor(m).some(id=>s.relations[id].kind==="multiRest")||index.relationsFor(events[0]).length)return blocked("Existing rest relation must be resolved first",{measureId:m});
    }
    const interior=new Set(c.measureIds.slice(1)),context=Object.entries(s.marks).filter(([,m])=>["clef","key","meter","tempo","navigation","barline"].includes(m.value.kind)&&interior.has(anchorTarget(m.anchor)));
    if(context.length)return blocked("Multi-rest display cannot conceal an explicit interior notation change",{markIds:context.map(([id])=>id)});
    const nav=protectedNavigation(base,new Set(c.measureIds));if(nav.length)return blocked("Rest range intersects navigation scope",{relationIds:nav});
    p.set("relation",p.alloc(),{kind:"multiRest",scope:{kind:"voice",id:c.voiceId},measures:c.measureIds});c.measureIds.forEach(m=>p.affected.add(m));
    p.warnings.push("Display group only; actual measure identities and explicit whole-measure rest events remain independent");
  }
  return p.result();
}
export const isMeasureCommand=c=>["insertMeasure","setMeasure","deleteMeasure","moveMeasure","splitMeasure","mergeMeasures","addMeasureRest","resizeMeasureRest","groupMeasureRests","ungroupMeasureRests"].includes(c?.kind);
export function planMeasureChange(base,c){
  try{
    const {document:{score:s},index}=base,p=makePlan(base),order=s.measureOrder;
    const around=(a,i)=>a.slice(Math.max(0,i-1),i+2).forEach(x=>p.affected.add(x));
    const events=m=>index.eventsInMeasure(m),has=m=>own(s.measures,m);
    if(c.kind==="groupMeasureRests"||c.kind==="ungroupMeasureRests")return groupRests(base,c,p);
    if(c.kind==="addMeasureRest"||c.kind==="resizeMeasureRest")return restPlan(base,c,p);
    if(c.kind==="insertMeasure"){
      if(c.afterId!==null&&!has(c.afterId))return blocked("Insertion anchor missing");
      const i=c.afterId===null?0:order.indexOf(c.afterId)+1,m=p.alloc();
      p.set("measure",m,{label:c.label,length:c.length,mode:c.mode});p.order([...order.slice(0,i),m,...order.slice(i)]);around(order,i);p.affected.add(m);
    }else if(c.kind==="setMeasure"){
      const m=c.measureId;if(!has(m))return blocked("Unknown measure");
      const old=s.measures[m],changingLength=!same(old.length,c.length);
      p.affected.add(m);
      if(changingLength){
        for(const eid of events(m)){
          const e=s.events[eid],pos=index.positionOf(eid),d=index.durationOf(eid);
          if(e.duration.kind==="measure"&&index.eventsInMeasure(m,e.voice).some(other=>other!==eid))return blocked("Whole-measure rest overlaps other events in its voice",{eventIds:[eid]});
          if(e.duration.kind==="measure"&&old.length!==null)return blocked("Explicit whole-measure rest would change duration; resize or remove it first",{eventIds:[eid]});
          if(c.length!==null&&e.duration.kind!=="measure"&&(!pos.offset||!d||compare(add(pos.offset,d),c.length)>0))return blocked("Declared length would truncate an existing event",{eventIds:[eid]});
        }
        for(const [id,mark] of Object.entries(s.marks))if(mark.anchor.kind==="time"&&mark.anchor.measure===m&&c.length!==null&&compare(mark.anchor.offset,c.length)>0)return blocked("Declared length would truncate a time mark",{markIds:[id]});
      }
      p.set("measure",m,{label:c.label,length:c.length,mode:c.mode});
    }else if(c.kind==="deleteMeasure"){
      const m=c.measureId;if(!has(m)||order.length===1)return blocked("Unknown measure or last remaining measure");
      if(events(m).length)return blocked("Nonempty measure must be cleared explicitly before deletion",{eventIds:events(m)});
      const marks=Object.keys(s.marks).filter(id=>anchorTarget(s.marks[id].anchor)===m);
      if(marks.length)return blocked("Measure has anchored marks; remove or relocate explicitly",{markIds:marks});
      if(index.relationsFor(m).length)return blocked("Measure has structural relations",{relationIds:index.relationsFor(m)});
      around(order,order.indexOf(m));p.detach(m);p.set("measure",m,null);p.order(order.filter(x=>x!==m));
    }else if(c.kind==="moveMeasure"){
      const m=c.measureId;if(!has(m)||c.afterId===m||c.afterId!==null&&!has(c.afterId))return blocked("Invalid measure move");
      const old=order.indexOf(m),without=order.filter(x=>x!==m),i=c.afterId===null?0:without.indexOf(c.afterId)+1,next=[...without.slice(0,i),m,...without.slice(i)];
      if(same(order,next))return {status:"unchanged"};
      order.slice(Math.min(old,i),Math.max(old,i)+1).forEach(x=>p.affected.add(x));around(order,old);around(next,i);
      const headers=Object.entries(s.marks).filter(([,v])=>contextMark(v)&&p.affected.has(anchorTarget(v.anchor)));
      if(headers.length)return blocked("Move crosses explicit notation context; relocate context explicitly first",{markIds:headers.map(([id])=>id)});
      p.order(next);
    }else if(c.kind==="splitMeasure"||c.kind==="mergeMeasures"){
      const splitting=c.kind==="splitMeasure",m=splitting?c.measureId:c.firstId,other=splitting?null:c.secondId;
      if(!has(m)||(!splitting&&(!has(other)||order.indexOf(other)!==order.indexOf(m)+1)))return blocked("Measure or adjacent pair missing");
      const old=s.measures[m],length=old.length;
      if(length===null||(!splitting&&s.measures[other].length===null))return blocked("Split/merge requires known actual lengths; no regular length inferred");
      const cut=splitting?c.cut:length;
      if(splitting&&(compare(cut,ZERO)<=0||compare(cut,length)>=0))return blocked("Cut must be strictly inside the measure");
      const subjects=splitting?[m]:[m,other],ids=subjects.flatMap(events);
      const crossings=[];
      for(const eid of ids){
        const e=s.events[eid],pos=index.positionOf(eid),d=index.durationOf(eid);
        if(e.position.kind!=="time"||e.duration.kind==="measure"||!pos.offset||!d||compare(add(pos.offset,d),s.measures[pos.measure].length)>0)
          crossings.push(eid);
        else if(splitting&&compare(pos.offset,cut)<0&&compare(add(pos.offset,d),cut)>0)crossings.push(eid);
      }
      if(crossings.length)return blocked("Cut crosses a long event, whole-measure rest, grace group or unknown timing; explicit repair required",{eventIds:crossings});
      // Tuplet boundary changes need their own membership editor.
      const groups=uniq(ids.flatMap(e=>index.relationsFor(e))).filter(r=>["tuplet","grace"].includes(s.relations[r].kind));
      if(groups.length)return blocked("Tuplet/grace group requires dedicated structural editing",{relationIds:groups});
      for(const x of subjects)p.affected.add(x);
      const newId=splitting?p.alloc():m;
      if(splitting){
        p.set("measure",m,{...old,length:cut,mode:c.leftMode});
        p.set("measure",newId,{label:c.rightLabel,length:subtract(length,cut),mode:c.rightMode});
        const i=order.indexOf(m)+1;p.order([...order.slice(0,i),newId,...order.slice(i)]);p.affected.add(newId);
      }else{
        const merged=add(length,s.measures[other].length);if(!normalizedOffset(merged))return blocked("Merged length exceeds editing budget");
        p.set("measure",m,{...old,length:merged,mode:c.mode});p.detach(other);p.set("measure",other,null);p.order(order.filter(x=>x!==other));
      }
      function remap(a){
        if(splitting&&a.measure===m){
          if(a.kind==="boundary")return a.side==="right"?{...a,measure:newId}:a;
          if(a.kind==="time"&&compare(a.offset,cut)>=0)return {...a,measure:newId,offset:subtract(a.offset,cut)};
        }else if(!splitting&&a.measure===other){
          if(a.kind==="boundary")return a.side==="right"?{...a,measure:m}:null;
          if(a.kind==="time")return {...a,measure:m,offset:add(cut,a.offset)};
        }else if(!splitting&&a.kind==="boundary"&&a.measure===m&&a.side==="right")return null;
        return a;
      }
      for(const eid of ids){const e=s.events[eid],pos=remap(e.position);if(!same(pos,e.position))p.set("event",eid,{...e,position:pos});}
      for(const [mid,mark] of Object.entries(s.marks)){
        const anchor=remap(mark.anchor);
        if(!anchor)return blocked("Internal boundary mark would lose its anchor; remove or relocate it first",{markIds:[mid]});
        if(!same(anchor,mark.anchor))p.set("mark",mid,{...mark,anchor});
      }
      // For now retain event/head-anchored relations, block changed time and
      // boundary anchors rather than infer new semantic endpoints.
      const anchored=Object.entries(s.relations).filter(([,r])=>anchorsFor(r).some(a=>!same(a,remap(a))));
      if(anchored.length)return blocked("Timed or boundary relation needs explicit anchor repair",{relationIds:anchored.map(([id])=>id)});
      const reason="Barline changed: accidental display and local meter require review; absolute pitch and declared durations remain unchanged";
      p.warnings.push(reason);
      if(ids.some(e=>s.events[e].kind==="noteGroup")){
        const targets=uniq([m,splitting?newId:other]);
        p.set("issue",p.alloc(),{rule:"command.measure-accidental",level:"review",targets,regions:uniq(targets.flatMap(t=>index.regionsFor(t))),state:"open",reason,revision:base.document.revision+1});
      }
    }else return blocked("Unsupported measure operation");
    if(!p.changes.length)return {status:"unchanged"};
    const nav=protectedNavigation(base,p.affected);
    if(nav.length)return blocked("Operation intersects navigation or multi-measure-rest scope",{relationIds:nav});
    const relationGuard=protectOrder(base,p);if(relationGuard)return relationGuard;
    return p.result();
  }catch(error){return blocked("Measure operation rejected: "+String(error?.message??error));}
}
