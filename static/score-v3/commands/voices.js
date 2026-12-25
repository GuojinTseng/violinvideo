// Explicit S4 voice, staff display and compound position commands. No automatic
// polyphony inference, implicit merging, or cross-part transfer.
import {createIdAllocator} from "../domain/document.js";
import {anchorTarget,relationTargets} from "../domain/references.js";
import {add,compare} from "../fraction.js";
import {normalizedOffset} from "./rhythm.js";
import {trialFor,checkTimingTrial} from "./timing.js";
import {validRelation} from "./relations.js";
import {beamFragments} from "./removal.js";
const own=(o,k)=>Object.hasOwn(o,k),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),uniq=a=>[...new Set(a)];
const blocked=(message,extra={})=>({status:"blocked",message,...extra});
const keys=(o,s)=>o&&typeof o==="object"&&same(Object.keys(o).sort(),s.split(" ").sort());
const ids=a=>Array.isArray(a)&&a.length>=1&&a.length<=128&&a.every(x=>typeof x==="string")&&new Set(a).size===a.length;
const id=x=>typeof x==="string"&&x.length>0;
export const isVoiceCommand=c=>["splitVoice","mergeVoice","setHeadStaff","moveEvents","mergeSimultaneous"].includes(c?.kind);
export function normalizeVoiceCommand(c){
  if(c?.kind==="splitVoice"&&keys(c,"kind eventIds label")&&ids(c.eventIds)&&typeof c.label==="string"&&c.label.length<=128)
    return {kind:c.kind,eventIds:c.eventIds,label:c.label};
  if(c?.kind==="mergeVoice"&&keys(c,"kind sourceVoiceId targetVoiceId")&&id(c.sourceVoiceId)&&id(c.targetVoiceId))
    return {kind:c.kind,sourceVoiceId:c.sourceVoiceId,targetVoiceId:c.targetVoiceId};
  if(c?.kind==="setHeadStaff"&&keys(c,"kind headId staffId")&&id(c.headId)&&(c.staffId===null||id(c.staffId)))
    return {kind:c.kind,headId:c.headId,staffId:c.staffId};
  if(c?.kind==="moveEvents"&&keys(c,"kind placements")&&Array.isArray(c.placements)&&ids(c.placements.map(p=>p?.eventId))&&c.placements.every(p=>keys(p,"eventId measureId offset")&&id(p.measureId)&&normalizedOffset(p.offset)))
    return {kind:c.kind,placements:c.placements.map(p=>({eventId:p.eventId,measureId:p.measureId,offset:normalizedOffset(p.offset)}))};
  if(c?.kind==="mergeSimultaneous"&&keys(c,"kind firstId secondId")&&id(c.firstId)&&id(c.secondId))
    return {kind:c.kind,firstId:c.firstId,secondId:c.secondId};
  return null;
}
export function planVoiceChange(base,c){
  try{
    const doc=base.document,s=doc.score,trial=structuredClone(doc),t=trial.score,index=base.index,allocator=createIdAllocator(doc);
    const changes=[],warnings=[],affected=new Set(),relations=new Set(),changed=[],deleted=[],sourceMap={};
    let nextId=doc.identity.nextId;
    const alloc=()=>{const a=allocator.allocate();nextId=a.nextId;return a.id;};
    const tables={voice:t.voices,event:t.events,head:t.heads,mark:t.marks,annotation:trial.practice.annotations};
    const set=(kind,id,after)=>{const v=tables[kind],before=own(v,id)?v[id]:null;if(same(before,after))return;changes.push({kind,id,before,after});if(after===null)delete v[id];else v[id]=after;};
    const targets=e=>[e,...index.headsFor(e)];
    const markAffected=e=>{const p=index.positionOf(e);if(p)affected.add(p.measure);const q=t.events[e]?.position;if(q?.kind==="time")affected.add(q.measure);};
    const checkOrdinary=events=>{
      if(events.some(e=>!own(s.events,e)||s.events[e].position.kind!=="time"||s.events[e].duration.kind==="measure"))return blocked("Only ordinary selected events supported");
      const bad=uniq(events.flatMap(targets).flatMap(e=>index.relationsFor(e))).filter(r=>!["tie","slur","beam"].includes(s.relations[r].kind));
      if(bad.length)return blocked("Complex relation requires dedicated editing",{relationIds:bad});
      for(const e of events)if(index.relationsFor(s.events[e].position.measure).some(r=>s.relations[r].kind==="multiRest"))return blocked("Multi-measure rest scope requires explicit structural editing");
      return null;
    };
    const detach=id=>{for(const [aid,a] of Object.entries(trial.practice.annotations))if(a.state==="active"&&a.targets.includes(id)){set("annotation",aid,{...a,state:"detached"});warnings.push("Personal annotation retained but detached: "+aid);}};
    if(c.kind==="setHeadStaff"){
      const h=s.heads[c.headId];if(!h)return blocked("Unknown head");
      const e=s.events[h.event];if(c.staffId!==null&&(!own(s.staves,c.staffId)||s.staves[c.staffId].part!==s.staves[e.staff].part))return blocked("Display staff must belong to same part");
      const {staff,...unchanged}=h;
      set("head",c.headId,{...unchanged,...(c.staffId===null?{}:{staff:c.staffId})});markAffected(h.event);
      if(index.relationsFor(c.headId).length||index.relationsFor(h.event).length)warnings.push("Cross-staff layout needs visual review; rhythm and endpoints unchanged");
    }else if(c.kind==="moveEvents"){
      const eventIds=c.placements.map(p=>p.eventId),guard=checkOrdinary(eventIds);if(guard)return guard;
      for(const p of c.placements){
        if(!own(s.measures,p.measureId)||index.relationsFor(p.measureId).some(r=>s.relations[r].kind==="multiRest"))return blocked("Unknown or protected destination measure");
        const e=s.events[p.eventId];
        if(index.eventsInMeasure(p.measureId,e.voice).some(id=>index.relationsFor(id).some(r=>s.relations[r].kind==="tuplet")))return blocked("Destination voice includes tuplets; membership requires explicit review");
        if(e.position.measure===p.measureId&&compare(e.position.offset,p.offset)===0)continue;
        if(e.position.measure!==p.measureId)warnings.push("Cross-bar move requires accidental and notation-context review: "+p.eventId);
        set("event",p.eventId,{...e,position:{...e.position,measure:p.measureId,offset:p.offset}});changed.push(p.eventId);markAffected(p.eventId);
      }
    }else if(c.kind==="splitVoice"||c.kind==="mergeVoice"){
      const splitting=c.kind==="splitVoice";
      const src=splitting?s.events[c.eventIds[0]]?.voice:c.sourceVoiceId;
      if(!own(s.voices,src))return blocked("Unknown source voice");
      const eventIds=splitting?c.eventIds:index.eventsInVoice(src),guard=checkOrdinary(eventIds);if(guard)return guard;
      if(eventIds.some(e=>s.events[e].voice!==src))return blocked("Selection must belong to a single source voice");
      const dest=splitting?alloc():c.targetVoiceId;
      if(!splitting&&(!own(s.voices,dest)||src===dest||s.voices[src].part!==s.voices[dest].part))return blocked("Destination voice must be different and in same part");
      if(!splitting&&Object.values(s.marks).some(m=>m.scope.kind==="voice"&&m.scope.id===dest&&["time","boundary"].includes(m.anchor.kind)))return blocked("Destination voice has scoped context; reconcile before merging");
      if(splitting)set("voice",dest,{...s.voices[src],label:c.label});
      const selected=new Set(eventIds.flatMap(targets));
      for(const [mid,m] of Object.entries(s.marks))if(m.scope.kind==="voice"&&m.scope.id===src){
        const anchor=anchorTarget(m.anchor);
        if(selected.has(anchor))set("mark",mid,{...m,scope:{kind:"voice",id:dest}});
        else if(!own(s.events,anchor)&&!own(s.heads,anchor)||!splitting)return blocked("Voice-scoped context cannot be inferred for reassigned events",{markIds:[mid]});
      }
      for(const e of eventIds){set("event",e,{...s.events[e],voice:dest});changed.push(e);markAffected(e);}
      if(!splitting){detach(src);set("voice",src,null);}
      warnings.push("Voice assignment changed only; onset, duration, written pitch and display staff remain unchanged");
    }else if(c.kind==="mergeSimultaneous"){
      const a=c.firstId,b=c.secondId,guard=checkOrdinary([a,b]);if(guard)return guard;
      if(a===b)return blocked("Distinct note groups required");
      const x=s.events[a],y=s.events[b],p=index.positionOf(a),q=index.positionOf(b);
      if(x.kind!=="noteGroup"||y.kind!=="noteGroup"||x.voice===y.voice||x.staff!==y.staff||x.stem!==y.stem||
         p.measure!==q.measure||compare(p.offset,q.offset)!==0||!same(x.duration,y.duration)||compare(index.durationOf(a),index.durationOf(b))!==0)return blocked("Simultaneous merge requires same time, notation duration and display staff in distinct voices");
      const heads=[...index.headsFor(a),...index.headsFor(b)],pitch=h=>JSON.stringify([h.step,h.octave,h.alter]);
      if(new Set(heads.map(id=>pitch(s.heads[id]))).size!==heads.length)return blocked("Duplicate written pitch in simultaneous merge");
      const related=uniq([...targets(a),...targets(b)].flatMap(t=>index.relationsFor(t)));
      if(related.length)return blocked("Simultaneous merge requires explicit association repair first",{relationIds:related});
      // Any anchor on the removed event (or its voice-scoped heads) needs an
      // explicit review rather than silent rebinding to the first event.
      const marks=Object.entries(s.marks).filter(([,m])=>anchorTarget(m.anchor)===b||index.headsFor(b).includes(anchorTarget(m.anchor))&&m.scope.kind==="voice");
      if(marks.length)return blocked("Simultaneous merge has anchored marks requiring repair",{markIds:marks.map(([id])=>id)});
      for(const h of index.headsFor(b))set("head",h,{...s.heads[h],event:a});
      detach(b);set("event",b,null);deleted.push(b);sourceMap[b]=a;markAffected(a);markAffected(b);
    }else return blocked("Unsupported voice command");
    if(!changes.length)return {status:"unchanged"};
    const n=trialFor(trial);
    const timing=checkTimingTrial(base,n,changed,{deletedIds:deleted});if(timing.status!=="valid")return timing;
    // A previously simultaneous event in a different voice has no inherited
    // overlap allowance once voices are merged or reassigned.
    for(const eid of changed){
      const e=t.events[eid],p=n.index.positionOf(eid),d=n.index.durationOf(eid);
      for(const other of n.index.eventsInMeasure(p.measure,e.voice)){
        if(other===eid||t.events[other].position.kind==="grace"||s.events[other]?.voice===s.events[eid]?.voice)continue;
        const q=n.index.positionOf(other),od=n.index.durationOf(other);
        if(!q.offset||!od||compare(p.offset,add(q.offset,od))<0&&compare(q.offset,add(p.offset,d))<0)
          return blocked("Voice reassignment introduces overlap with another voice's event",{eventIds:[eid,other]});
      }
    }
    for(const id of changed.flatMap(targets))for(const r of index.relationsFor(id))relations.add(r);
    for(const rid of relations){
      const r=s.relations[rid];
      if(r.kind==="tie"||r.kind==="slur"&&r.start.kind==="event"&&r.end.kind==="event"){
        if(validRelation(n,r,rid))return blocked("Compound edit would invalidate a tie/slur",{relationIds:[rid]});
      }else if(r.kind==="beam"){
        const pieces=beamFragments(n,r,new Set());if(pieces.length!==1||!same(pieces[0],r))return blocked("Compound edit would invalidate or make beam ambiguous",{relationIds:[rid]});
      }else return blocked("Complex relation requires explicit repair",{relationIds:[rid]});
      for(const target of relationTargets(r)){const pos=index.positionOf(s.heads[target]?.event??target);if(pos)affected.add(pos.measure);}
    }
    warnings.push(...timing.warnings);
    return {status:"planned",changes,affectedMeasures:[...affected],relationIds:[...relations],warnings,nextId,...(Object.keys(sourceMap).length?{sourceMap}:{})};
  }catch(error){return blocked("Voice operation rejected: "+String(error?.message??error));}
}
