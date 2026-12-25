// Pure planning for a single rhythm event. No storage, no implicit shifting
// or rest creation, no modification of the event's heads or relations.
import {planLinkedTiming} from "./timing.js";
import {add,compare,subtract,ZERO,isCanonical,durationValue} from "../fraction.js";
const own=(o,k)=>Object.hasOwn(o,k);
const keys=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&JSON.stringify(Object.keys(o).sort())===JSON.stringify(k);
const LIMIT={num:"128",den:"1"};
const f=x=>({num:x.num,den:x.den});
const bounded=(x,positive=false)=>isCanonical(x)&&(!positive||x.num!=="0")&&compare(x,LIMIT)<=0;
const blocked=(message,extra={})=>({status:"blocked",message,...extra});
const eq=(a,b)=>compare(a,b)===0;
export function normalizedDuration(d){
  if(keys(d,["kind","value"])&&d.kind==="exact"&&bounded(d.value,true))return {kind:"exact",value:f(d.value)};
  if(keys(d,["base","dots","kind"])&&d.kind==="written"&&bounded(d.base,true)&&Number.isInteger(d.dots)&&d.dots>=0&&d.dots<=64){
    const value={kind:"written",base:f(d.base),dots:d.dots};
    if(bounded(durationValue(value),true))return value;
  }
  return null;
}
export const normalizedOffset=value=>bounded(value)?f(value):null;
export function normalizeRhythmCommand(c){
  if(!c||typeof c.eventId!=="string")return null;
  const policy=c.dependencyPolicy,shift=c.shiftFollowing;
  if(policy!==undefined&&policy!=="repair"&&policy!=="preserve"||shift!==undefined&&typeof shift!=="boolean")return null;
  const optional={...(policy===undefined?{}:{dependencyPolicy:policy}),...(shift===undefined?{}:{shiftFollowing:shift})};
  const baseKeys=Object.keys(c).filter(k=>k!=="dependencyPolicy"&&k!=="shiftFollowing").sort();
  if(c.kind==="changeDuration"&&JSON.stringify(baseKeys)===JSON.stringify(["duration","eventId","kind"])){
    const duration=normalizedDuration(c.duration);
    return duration?{kind:c.kind,eventId:c.eventId,duration,...optional}:null;
  }
  if(c.kind==="moveEvent"&&shift===undefined&&JSON.stringify(baseKeys)===JSON.stringify(["eventId","kind","measureId","offset"])&&typeof c.measureId==="string"&&bounded(c.offset))
    return {kind:c.kind,eventId:c.eventId,measureId:c.measureId,offset:f(c.offset),...optional};
  return null;
}
const min=(a,b)=>compare(a,b)<0?a:b;
const max=(a,b)=>compare(a,b)>0?a:b;
function overlap(start,duration,otherStart,otherDuration){
  const from=max(start,otherStart),to=min(add(start,duration),add(otherStart,otherDuration));
  return compare(to,from)>0?subtract(to,from):ZERO;
}
function sameDuration(a,b){
  return a.kind===b.kind&&(a.kind==="exact"?eq(a.value,b.value):
    a.kind==="written"?a.dots===b.dots&&eq(a.base,b.base):true);
}
// Validate an ordinary proposed placement, with an optional existing event
// for comparing inherited overlap. New events get no overlap allowance.
export function checkPlacement(base,edited,{id=null,before=null,beforeDuration=null}={}){
  try{
    const {document:{score:s},index}=base;
    const measureId=edited.position.measure,offset=edited.position.offset;
    const duration=durationValue(edited.duration),end=add(offset,duration),limit=s.measures[measureId].length;
    if(compare(end,LIMIT)>0)return blocked("Proposed event exceeds the current exact editing budget");
    if(limit!==null&&compare(end,limit)>0)return blocked("Proposed event exceeds the declared measure length",{measureId});
    const warnings=[];
    if(limit===null)warnings.push({code:"unknown-measure-length",measureId,message:"Measure length is unknown; no length or rest is inferred"});
    // Prevent any increase of existing same-voice overlap. Other voices
    // may legitimately sound simultaneously, also across display staves.
    for(const other of index.eventsInMeasure(measureId,edited.voice)){
      if(other===id||s.events[other].position.kind==="grace")continue;
      const pos=index.positionOf(other),d=index.durationOf(other);
      if(!pos?.offset||!d)return blocked("Another event has unknown timing in the destination voice",{eventIds:[other]});
      const after=overlap(offset,duration,pos.offset,d);
      const prior=before?.measure===measureId?overlap(before.offset,beforeDuration,pos.offset,d):ZERO;
      if(compare(after,prior)>0)return blocked("Proposed edit introduces or increases same-voice overlap",{eventIds:id?[id,other]:[other]});
      if(after.num!=="0")warnings.push({code:"existing-overlap",eventIds:id?[id,other]:[other],message:"Existing overlapping evidence remains; no neighbouring event was shifted"});
    }
    return {status:"valid",warnings,duration,measureId,offset};
  }catch(error){return blocked("Exact rhythm calculation rejected: "+String(error?.message??error));}
}
export function planRhythmChange(base,command){
  try{
    const {document:doc,index}=base,s=doc.score,id=command.eventId;
    if(!own(s.events,id))return blocked("Event target missing");
    const old=s.events[id];
    if(old.position.kind!=="time"||old.duration.kind==="measure")return blocked("Grace groups and whole-measure rests require a dedicated structural command");
    const before=index.positionOf(id),beforeDuration=index.durationOf(id);
    if(!before||!before.offset||!beforeDuration)return blocked("Current event timing is unknown");
    const edited=structuredClone(old);
    if(command.kind==="changeDuration"){
      if(sameDuration(old.duration,command.duration))return {status:"unchanged"};
      edited.duration=structuredClone(command.duration);
    }else{
      if(!own(s.measures,command.measureId))return blocked("Destination measure missing");
      if(before.measure===command.measureId&&eq(before.offset,command.offset))return {status:"unchanged"};
      edited.position={...old.position,measure:command.measureId,offset:structuredClone(command.offset)};
    }
    // Until S3.3 supplies safe dependency edits, never silently break a
    // beam, tuplet, tie, grace group, or any other explicit connection.
    const relationIds=[...new Set([id,...index.headsFor(id)].flatMap(target=>index.relationsFor(target)))];
    if(command.dependencyPolicy!==undefined||command.shiftFollowing)return planLinkedTiming(base,command,edited);
    if(relationIds.length)return blocked("Connected event requires explicit dependency repair", {relationIds});
    if([before.measure,edited.position.measure].some(m=>index.relationsFor(m).some(r=>s.relations[r].kind==="multiRest")))return blocked("Multi-rest scope requires structural editing");
    const placement=checkPlacement(base,edited,{id,before,beforeDuration});
    if(placement.status!=="valid")return placement;
    const {warnings,duration,measureId,offset}=placement;
    if(compare(duration,beforeDuration)<0||before.measure!==measureId||!eq(offset,before.offset))
      warnings.push({code:"possible-gap",eventIds:[id],message:"Original time may remain unknown; no rest is inserted"});
    return {status:"planned",changes:[{id,kind:"event",before:old,after:edited}],affectedMeasures:[...new Set([before.measure,measureId])],warnings,relationIds:[]};
  }catch(error){return blocked("Exact rhythm calculation rejected: "+String(error?.message??error));}
}
