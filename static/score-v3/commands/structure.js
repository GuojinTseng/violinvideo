// Structural edits of explicitly selected existing material only.
import {createIdAllocator} from "../domain/document.js";
import {relationTargets,anchorTarget} from "../domain/references.js";
import {add,subtract,compare,durationValue} from "../fraction.js";
import {trialFor,checkTimingTrial,archiveDependencies} from "./timing.js";
import {beamFragments} from "./removal.js";
import {validRelation} from "./relations.js";
const own=(t,id)=>Object.hasOwn(t,id),uniq=a=>[...new Set(a)],same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const blocked=(message,relationIds=[])=>({status:"blocked",message,relationIds});
const change=(kind,id,before,after)=>({kind,id,before,after});
const eq=(a,b)=>compare(a,b)===0;
const pitchKey=h=>JSON.stringify([h.step,h.octave,h.alter,h.staff??null,h.display,h.shape]);
const linked=(base,ids)=>uniq(ids.flatMap(id=>[id,...base.index.headsFor(id)].flatMap(t=>base.index.relationsFor(t))));
function guard(base,ids){
  const s=base.document.score;
  if(!ids.length||ids.some(id=>!own(s.events,id)||s.events[id].position.kind!=="time"||s.events[id].duration.kind==="measure"))return blocked("Only ordinary selected events are supported");
  const rel=linked(base,ids).filter(id=>["tuplet","grace"].includes(s.relations[id].kind));
  if(rel.length)return blocked("Tuplet or grace structure requires dedicated editing",rel);
  for(const id of ids)if(base.index.relationsFor(s.events[id].position.measure).some(r=>s.relations[r].kind==="multiRest"))return blocked("Multi-rest measure requires dedicated editing");
  return null;
}
function planner(base){
  const doc=base.document,allocator=createIdAllocator(doc),changes=[],warnings=[],sourceMap={},relationIds=[];
  let nextId=doc.identity.nextId;
  const alloc=()=>{const a=allocator.allocate();nextId=a.nextId;return a.id;};
  const trial=structuredClone(doc),tables={head:trial.score.heads,event:trial.score.events,relation:trial.score.relations,mark:trial.score.marks};
  function set(kind,id,before,after){
    changes.push(change(kind,id,before,after));
    if(tables[kind]){if(after===null)delete tables[kind][id];else tables[kind][id]=after;}
  }
  const newId=source=>{const id=alloc();if(source)sourceMap[source]=id;return id;};
  return {trial,changes,warnings,sourceMap,relationIds,alloc,newId,set,get nextId(){return nextId;},
    result:affectedMeasures=>({status:"planned",changes,warnings,sourceMap,relationIds,affectedMeasures:uniq(affectedMeasures),nextId})};
}
function copyRegion(base,c){
  const s=base.document.score,ids=c.eventIds,err=guard(base,ids);if(err)return err;
  if(!own(s.measures,c.measureId))return blocked("Unknown destination measure");
  const events=ids.map(id=>s.events[id]),measure=events[0].position.measure;
  if(events.some(e=>e.position.measure!==measure))return blocked("Copy selects a single source measure");
  if(base.index.relationsFor(c.measureId).some(r=>s.relations[r].kind==="multiRest"))return blocked("Destination multi-rest scope requires explicit editing");
  const earliest=events.reduce((p,e)=>compare(e.position.offset,p)<0?e.position.offset:p,events[0].position.offset);
  const p=planner(base),map=p.sourceMap;
  for(const id of ids){
    const e=s.events[id],offset=add(c.offset,subtract(e.position.offset,earliest)),newId=p.newId(id);
    if(base.index.eventsInMeasure(c.measureId,e.voice).some(eid=>base.index.relationsFor(eid).some(r=>s.relations[r].kind==="tuplet")))return blocked("Destination tuplet voice needs an explicit membership decision");
    p.set("event",newId,null,{...e,position:{...e.position,measure:c.measureId,offset}});
    for(const h of base.index.headsFor(id))p.set("head",p.newId(h),null,{...s.heads[h],event:newId});
  }
  const mapped=a=>({...a,id:map[a.id]});
  for(const rid of linked(base,ids)){
    const r=s.relations[rid],targets=relationTargets(r);
    if(!targets.every(t=>own(map,t))){p.warnings.push("External relation not copied: "+rid);continue;}
    let value;
    if(r.kind==="beam")value={...r,members:r.members.map(t=>map[t]),hooks:r.hooks.map(h=>({...h,event:map[h.event]}))};
    else if(["tie","slur"].includes(r.kind)&&["head","event"].includes(r.start.kind)&&["head","event"].includes(r.end.kind))value={...r,start:mapped(r.start),end:mapped(r.end)};
    else{p.warnings.push("Unsupported internal relation not copied: "+rid);continue;}
    if(value.kind==="beam"){
      const parts=beamFragments(trialFor(p.trial),value,new Set());
      if(parts.length!==1||!same(parts[0],value)){p.warnings.push("Ambiguous beam not copied: "+rid);continue;}
    }
    const next=p.newId(rid);p.set("relation",next,null,value);p.relationIds.push(next);
  }
  for(const [id,m] of Object.entries(s.marks)){
    if(["head","event"].includes(m.anchor.kind)&&own(map,m.anchor.id))p.set("mark",p.newId(id),null,{...m,anchor:mapped(m.anchor)});
  }
  const trial=trialFor(p.trial),check=checkTimingTrial(base,trial,ids.map(id=>map[id]));
  if(check.status!=="valid")return check;
  for(const rid of p.relationIds){
    const r=p.trial.score.relations[rid];
    if(["tie","slur"].includes(r.kind)&&validRelation(trial,r,rid))return blocked("Copied relation is not valid at the new location",[rid]);
  }
  p.warnings.push(...check.warnings);
  return p.result([c.measureId]);
}
function split(base,c){
  const s=base.document.score,id=c.eventId,err=guard(base,[id]);if(err)return err;
  const e=s.events[id],old=base.index.durationOf(id),left=durationValue(c.firstDuration),right=durationValue(c.secondDuration);
  if(!eq(add(left,right),old))return blocked("Split durations must sum exactly to the original");
  const p=planner(base),rid=p.newId(id),measure=e.position.measure;
  p.set("event",id,e,{...e,duration:c.firstDuration});
  p.set("event",rid,null,{...e,duration:c.secondDuration,position:{...e.position,offset:add(e.position.offset,left)}});
  for(const h of base.index.headsFor(id))p.set("head",p.newId(h),null,{...s.heads[h],event:rid});
  const dependencies=linked(base,[id]),other=[];
  for(const dep of dependencies){
    const r=s.relations[dep];
    if(r.kind!=="tie"){other.push(dep);continue;}
    if(own(p.sourceMap,r.start.id)){p.set("relation",dep,r,{...r,start:{...r.start,id:p.sourceMap[r.start.id]}});p.relationIds.push(dep);}
  }
  if(c.mode==="sustain")for(const h of base.index.headsFor(id)){
    const key=p.newId();p.set("relation",key,null,{kind:"tie",start:{kind:"head",id:h},end:{kind:"head",id:p.sourceMap[h]}});p.relationIds.push(key);
  }
  const trial=trialFor(p.trial),check=checkTimingTrial(base,trial,[id,rid]);
  if(check.status!=="valid")return check;
  for(const dep of uniq([...dependencies.filter(r=>s.relations[r].kind==="tie"),...p.relationIds])){
    const r=p.trial.score.relations[dep];if(validRelation(trial,r,dep))return blocked("Split would make a tie invalid",[dep]);
  }
  const repair=archiveDependencies(base,trial,other,{nextId:p.nextId,reason:"Split changed original relationship"});
  if(repair.status!=="planned")return repair;
  return {...p.result([measure,...repair.affectedMeasures]),changes:[...p.changes,...repair.changes],
    relationIds:uniq([...p.relationIds,...repair.relationIds]),warnings:[...p.warnings,...check.warnings,...repair.warnings],nextId:repair.nextId};
}
function merge(base,c){
  const s=base.document.score,a=c.firstId,b=c.secondId,err=guard(base,[a,b]);if(err)return err;
  const x=s.events[a],y=s.events[b],d=base.index.durationOf(a),e=base.index.durationOf(b);
  if(a===b||x.kind!==y.kind||x.voice!==y.voice||x.staff!==y.staff||x.stem!==y.stem||
    x.position.measure!==y.position.measure||!eq(add(x.position.offset,d),y.position.offset))
    return blocked("Merge requires adjacent, compatible events in one measure and voice");
  if(!eq(durationValue(c.duration),add(d,e)))return blocked("Merged duration must equal original total exactly");
  const ah=base.index.headsFor(a),bh=base.index.headsFor(b),mapping=new Map();
  if(ah.length!==bh.length||new Set(ah.map(h=>pitchKey(s.heads[h]))).size!==ah.length||new Set(bh.map(h=>pitchKey(s.heads[h]))).size!==bh.length)return blocked("Ambiguous head correspondence");
  for(const h of bh){const match=ah.find(k=>pitchKey(s.heads[k])===pitchKey(s.heads[h]));if(!match)return blocked("Merged heads must have identical pitches and display attributes");mapping.set(h,match);}
  const p=planner(base),removed=[b,...bh],dependencies=linked(base,[a,b]),other=[],retiredRelations=[];
  p.set("event",a,x,{...x,duration:c.duration});
  p.set("event",b,y,null);
  for(const h of bh){p.sourceMap[h]=mapping.get(h);p.set("head",h,s.heads[h],null);}
  p.sourceMap[b]=a;
  for(const dep of dependencies){
    const r=s.relations[dep];
    if(r.kind!=="tie"){other.push(dep);continue;}
    const start=mapping.get(r.start.id)??r.start.id,end=mapping.get(r.end.id)??r.end.id;
    if(start===end){p.set("relation",dep,r,null);retiredRelations.push(dep);p.relationIds.push(dep);}
    else if(start!==r.start.id||end!==r.end.id){p.set("relation",dep,r,{...r,start:{...r.start,id:start},end:{...r.end,id:end}});p.relationIds.push(dep);}
  }
  const trial=trialFor(p.trial),check=checkTimingTrial(base,trial,[a]);
  if(check.status!=="valid")return check;
  for(const dep of dependencies.filter(r=>s.relations[r].kind==="tie"&&own(p.trial.score.relations,r)))
    if(validRelation(trial,p.trial.score.relations[dep],dep))return blocked("Merge would make a tie invalid",[dep]);
  const repair=archiveDependencies(base,trial,other,{nextId:p.nextId,removed,reason:"Merge changed original relationship"});
  if(repair.status!=="planned")return repair;
  // Right-side performance marks are ambiguous, so retain their full
  // original object and a repair issue rather than silently move/delete.
  const allocator=createIdAllocator({...base.document,identity:{...base.document.identity,nextId:repair.nextId}});
  let nextId=repair.nextId;
  for(const [mid,m] of Object.entries(s.marks))if(removed.includes(anchorTarget(m.anchor))){
    const targets=uniq([anchorTarget(m.anchor),...(m.scope.kind==="score"?[]:[m.scope.id])]),reason="Merged event removed mark anchor";
    p.set("mark",mid,m,null);p.changes.push(change("pending",mid,null,{reason,formerTargets:targets,raw:{kind:"mark",value:m}}));
    const alloc=allocator.allocate();nextId=alloc.nextId;
    p.changes.push(change("issue",alloc.id,null,{rule:"command.merge-dependency",level:"review",targets:[mid,...targets],
      regions:uniq([mid,...targets].flatMap(t=>base.index.regionsFor(t))),state:"open",reason,revision:base.document.revision+1}));
    removed.push(mid);p.warnings.push(reason+" ("+mid+")");
  }
  const detached=new Set(repair.changes.filter(c=>c.kind==="annotation").map(c=>c.id));
  for(const [id,n] of Object.entries(base.document.practice.annotations))if(!detached.has(id)&&n.state==="active"&&n.targets.some(t=>removed.includes(t)||retiredRelations.includes(t)))
    p.changes.push(change("annotation",id,n,{...n,state:"detached"}));
  return {...p.result([x.position.measure,...repair.affectedMeasures]),changes:[...p.changes,...repair.changes],
    relationIds:uniq([...p.relationIds,...repair.relationIds]),warnings:[...p.warnings,...check.warnings,...repair.warnings],nextId};
}
export function planStructureChange(base,c){
  try{return c.kind==="copyEvents"?copyRegion(base,c):c.kind==="splitEvent"?split(base,c):merge(base,c);}
  catch(error){return blocked("Structural trial failed: "+String(error?.message??error));}
}
