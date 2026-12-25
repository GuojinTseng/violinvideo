// UI-neutral measure inspection. Empty time is explicitly unknown, never a
// synthesized rest. A multi-rest display group is separate from actual bars.
import {add,compare,ZERO} from "../fraction.js";
const max=(a,b)=>compare(a,b)>=0?a:b;
export function inspectMeasure(base,measureId){
  const {document:{score:s},index}=base,measure=s.measures[measureId];
  if(!measure)return null;
  const voices=Object.entries(s.voices).map(([voiceId,voice])=>{
    const events=index.eventsInMeasure(measureId,voiceId).map(id=>{
      const e=s.events[id],pos=index.positionOf(id),duration=index.durationOf(id);
      return {id,kind:e.kind,staff:e.staff,position:pos.offset,duration,grace:e.position.kind==="grace",wholeMeasure:e.duration.kind==="measure"};
    });
    const normal=events.filter(e=>!e.grace),gaps=[],overlaps=[],unresolved=normal.some(e=>e.position===null||e.duration===null);
    let overfull=false;
    if(!unresolved){
      let cursor=ZERO;
      for(const e of normal){
        if(compare(e.position,cursor)>0)gaps.push({kind:"unknownGap",from:cursor,to:e.position});
        if(compare(e.position,cursor)<0)overlaps.push(e.id);
        cursor=max(cursor,add(e.position,e.duration));
      }
      if(measure.length!==null&&compare(cursor,measure.length)<0)gaps.push({kind:"unknownGap",from:cursor,to:measure.length});
      if(measure.length!==null&&compare(cursor,measure.length)>0)overfull=true;
    }
    return {voiceId,label:voice.label,events,gaps,overlaps,overfull,timingUnknown:unresolved||measure.length===null};
  });
  const multiRestGroups=index.relationsFor(measureId).map(id=>({id,r:s.relations[id]})).filter(({r})=>r.kind==="multiRest").map(({id,r})=>{
    const ords=r.measures.map(index.measureOrdinal),contiguous=ords.every((n,i)=>n!==null&&n===ords[0]+i);
    return {id,scope:r.scope,measureIds:[...r.measures],count:r.measures.length,displayAt:r.measures[0],isDisplayStart:r.measures[0]===measureId,contiguous};
  });
  return {measureId,label:measure.label,length:measure.length,mode:measure.mode,voices,multiRestGroups};
}
