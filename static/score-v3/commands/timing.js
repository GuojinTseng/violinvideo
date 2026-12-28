// Trial timing changes on a disposable score/index, with no implicit writes.
import {buildReadIndex} from "../indexes/read-index.js";
import {createIdAllocator} from "../domain/document.js";
import {relationTargets} from "../domain/references.js";
import {beamFragments} from "./removal.js";
import {validRelation} from "./relations.js";
import {add,subtract,compare,ZERO} from "../fraction.js";
const own=(t,id)=>Object.hasOwn(t,id);
const uniq=a=>[...new Set(a)];
const eq=(a,b)=>compare(a,b)===0;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const blocked=(message,extra={})=>({status:"blocked",message,...extra});
const change=(kind,id,before,after)=>({kind,id,before,after});
const min=(a,b)=>compare(a,b)<0?a:b,max=(a,b)=>compare(a,b)>0?a:b;
const overlap=(p,d,q,e)=>{const a=max(p,q),b=min(add(p,d),add(q,e));return compare(b,a)>0?subtract(b,a):ZERO;};
const position=(base,target)=>{
  const s=base.document.score;
  return own(s.measures,target)?target:base.index.positionOf(own(s.heads,target)?s.heads[target].event:target)?.measure;
};
export function checkTimingTrial(base,trial,changedIds,{deletedIds=[]}={}){
  const warnings=[],s=trial.document.score,after=trial.index,before=base.index,old=base.document.score;
  for(const id of changedIds){
    const e=s.events[id],p=after.positionOf(id),d=after.durationOf(id);
    if(!e||e.position.kind!=="time"||!p?.offset||!d)return blocked("Proposed event timing unknown");
    const end=add(p.offset,d),limit=s.measures[p.measure].length;
    if(compare(end,{num:"128",den:"1"})>0||limit!==null&&compare(end,limit)>0)return blocked("Proposed event exceeds measure length or editing budget");
    if(limit===null)warnings.push({code:"unknown-measure-length",measureId:p.measure});
    for(const other of after.eventsInMeasure(p.measure,e.voice)){
      if(other===id||deletedIds.includes(other)||s.events[other].position.kind==="grace")continue;
      const q=after.positionOf(other),od=after.durationOf(other);
      if(!q?.offset||!od)return blocked("Unknown timing in destination voice",{eventIds:[other]});
      const a=overlap(p.offset,d,q.offset,od),bp=before.positionOf(id),bq=before.positionOf(other);
      const prior=own(old.events,id)&&own(old.events,other)&&bp?.measure===bq?.measure&&bp?.offset&&bq?.offset&&before.durationOf(id)&&before.durationOf(other)?
        overlap(bp.offset,before.durationOf(id),bq.offset,before.durationOf(other)):ZERO;
      if(compare(a,prior)>0)return blocked("Proposed edit introduces or increases same-voice overlap",
        {code:"same-voice-overlap",eventIds:[id,other]});
    }
  }
  return {status:"valid",warnings};
}
export const trialFor=doc=>({document:doc,index:buildReadIndex(doc)});

// Shared safe isolation for timing and structure changes. Retain the exact
// original object and evidence, add only verifiable replacement beam runs.
export function archiveDependencies(base,trial,ids,{nextId=base.document.identity.nextId,removed=[],reason="Rhythm changed; relationship needs review"}={}){
  const doc=base.document,allocator=createIdAllocator({...doc,identity:{...doc.identity,nextId}}),changes=[],affected=new Set(),warnings=[],relationIds=[],lost=new Set();
  const allocate=()=>{const a=allocator.allocate();nextId=a.nextId;return a.id;};
  try{
    for(const id of uniq(ids)){
      const r=doc.score.relations[id],targets=uniq(relationTargets(r)),replacements=[];
      for(const t of targets){const p=position(base,t),q=position(trial,t);if(p)affected.add(p);if(q)affected.add(q);}
      if(r.kind==="beam"){
        const pieces=beamFragments(trial,r,new Set(removed));
        if(pieces.length===1&&same(pieces[0],r))continue;
        for(const piece of pieces){const rid=allocate();changes.push(change("relation",rid,null,piece));replacements.push(rid);}
      }else if(["tie","slur"].includes(r.kind)&&!validRelation(trial,r,id))continue;
      changes.push(change("relation",id,r,null),change("pending",id,null,{reason,formerTargets:targets,
        raw:{kind:"relation",value:r,...(replacements.length?{replacementIds:replacements}:{})}}));
      changes.push(change("issue",allocate(),null,{rule:"command.rhythm-dependency",level:"review",targets:uniq([id,...targets,...replacements]),
        regions:uniq([id,...targets].flatMap(t=>base.index.regionsFor(t))),state:"open",reason,revision:doc.revision+1}));
      relationIds.push(id,...replacements);lost.add(id);warnings.push(reason+" ("+id+")");
    }
    for(const [id,a] of Object.entries(doc.practice.annotations))if(a.state==="active"&&a.targets.some(t=>lost.has(t)))
      changes.push(change("annotation",id,a,{...a,state:"detached"}));
    return {status:"planned",changes,affectedMeasures:[...affected],relationIds,warnings,nextId};
  }catch(error){return blocked("Dependency trial failed: "+String(error?.message??error));}
}

export function planLinkedTiming(base,command,edited){
  try{
    const {document:doc,index}=base,s=doc.score,id=command.eventId,old=s.events[id],copy=structuredClone(doc);
    const changed=[id];copy.score.events[id]=edited;
    // Shift is explicit and stays in this measure/voice. Grace follows its
    // main anchor through the derived index, not by rewriting its members.
    if(command.shiftFollowing){
      if(command.kind!=="changeDuration")return blocked("Following shift belongs to duration edits");
      const initial=trialFor(copy),oldD=index.durationOf(id),newD=initial.index.durationOf(id),oldEnd=add(old.position.offset,oldD);
      for(const other of eq(oldD,newD)?[]:index.eventsInMeasure(old.position.measure,old.voice)){
        if(other===id||s.events[other].position.kind!=="time"||compare(index.positionOf(other).offset,oldEnd)<0)continue;
        const p=s.events[other].position,offset=compare(newD,oldD)>=0?add(p.offset,subtract(newD,oldD)):subtract(p.offset,subtract(oldD,newD));
        copy.score.events[other]={...s.events[other],position:{...p,offset}};changed.push(other);
      }
    }
    const trial=trialFor(copy),affected=new Set(),relations=new Set(),guards=[];
    for(const eid of changed){
      const a=index.positionOf(eid).measure,b=trial.index.positionOf(eid).measure;affected.add(a);affected.add(b);
      for(const m of [a,b])if(index.relationsFor(m).some(r=>s.relations[r].kind==="multiRest"))return blocked("Multi-rest scope requires structural editing");
      for(const t of [eid,...index.headsFor(eid)])for(const rid of index.relationsFor(t))relations.add(rid);
    }
    // Tuplet membership and effective duration must stay intact. Moving
    // entire unambiguously shifted runs is supported, resizing is explicit.
    const leafIds=r=>r.members.flatMap(m=>m.kind==="event"?[m.id]:leafIds(s.relations[m.id]));
    const tuplets=[...relations].filter(r=>s.relations[r].kind==="tuplet");
    for(let i=0;i<tuplets.length;i++)for(const r of index.relationsFor(tuplets[i]))if(s.relations[r].kind==="tuplet"&&!tuplets.includes(r))tuplets.push(r);
    for(const rid of tuplets){
      const ids=leafIds(s.relations[rid]),first=ids[0],p=index.positionOf(first),q=trial.index.positionOf(first);
      const compatible=ids.every(eid=>{
        const a=index.positionOf(eid),b=trial.index.positionOf(eid);
        return a.measure===p.measure&&b.measure===q.measure&&a.offset&&b.offset&&
          eq(add(a.offset,q.offset),add(b.offset,p.offset))&&eq(index.durationOf(eid),trial.index.durationOf(eid));
      });
      if(!compatible)guards.push(rid);
      ids.forEach(eid=>{affected.add(index.positionOf(eid).measure);affected.add(trial.index.positionOf(eid).measure);});
    }
    if(guards.length)return blocked("Tuplet resize or partial displacement requires an explicit group operation",{relationIds:guards});
    for(const rid of [...relations])if(s.relations[rid].kind==="grace"){
      const group=s.relations[rid],members=new Set(group.members);
      for(const eid of members){
        affected.add(index.positionOf(eid).measure);affected.add(trial.index.positionOf(eid).measure);
        for(const t of [eid,...index.headsFor(eid)])for(const dep of index.relationsFor(t)){
          if(dep===rid)continue;
          const r=s.relations[dep];
          if(r.kind==="beam"&&r.members.every(m=>members.has(m)))continue;
          return blocked("Grace group has external dependencies; explicit repair required",{relationIds:[rid,dep]});
        }
      }
    }
    const placement=checkTimingTrial(base,trial,changed);
    if(placement.status!=="valid")return placement;
    const repairIds=[...relations].filter(r=>!["grace","tuplet"].includes(s.relations[r].kind));
    const repair=archiveDependencies(base,trial,repairIds);
    if(repair.status!=="planned")return repair;
    if(command.dependencyPolicy!=="repair"&&repair.changes.length)return blocked("Connected event requires explicit dependency repair",{relationIds:repair.relationIds});
    return {status:"planned",changes:[...changed.map(eid=>change("event",eid,s.events[eid],copy.score.events[eid])),...repair.changes],
      affectedMeasures:uniq([...affected,...repair.affectedMeasures]),relationIds:uniq([...relations,...repair.relationIds]),
      warnings:[...placement.warnings,...repair.warnings],nextId:repair.nextId};
  }catch(error){return blocked("Linked timing trial failed: "+String(error?.message??error));}
}
