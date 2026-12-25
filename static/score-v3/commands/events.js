// Explicit event insertion and conversion. No pitch, rest, relation or
// timing is inferred from neighbours; caller supplies the intended values.
import {createIdAllocator} from "../domain/document.js";
import {checkPlacement} from "./rhythm.js";
import {planRemoval} from "./removal.js";
const own=(table,id)=>Object.hasOwn(table,id);
const blocked=(message,relationIds=[])=>({status:"blocked",message,relationIds});
const headFor=(event,pitch)=>({event,...pitch,display:"auto",shape:"normal",accidentalOrigin:"manual"});
function addHeads(doc,plan,eventId,pitches){
  // Start after IDs already allocated by the dependency planner.
  try{
    const allocator=createIdAllocator({...doc,identity:{...doc.identity,nextId:plan.nextId}});
    for(const pitch of pitches){
      const a=allocator.allocate();plan.nextId=a.nextId;
      plan.changes.push({kind:"head",id:a.id,before:null,after:headFor(eventId,pitch)});
    }
    return plan;
  }catch{return blocked("ID space exhausted");}
}
export function planEventConversion(base,command){
  const {document:doc,index}=base,s=doc.score,id=command.eventId;
  if(!own(s.events,id))return blocked("Unknown event");
  const old=s.events[id],toRest=command.kind==="convertToRest",kind=toRest?"rest":"noteGroup";
  if(old.kind===kind)return {status:"unchanged"};
  if(old.position.kind!=="time"||old.duration.kind==="measure")return blocked("Grace events and whole-measure rests require a dedicated structural command");
  const {stem,...shared}=old;
  const replacement={...shared,kind,...(toRest?{}:{stem:"auto"})};
  const plan=planRemoval(base,{headIds:index.headsFor(id),eventId:id,replacement});
  if(plan.status!=="planned"||toRest)return plan;
  return addHeads(doc,plan,id,command.pitches);
}
export function planEventInsertion(base,command){
  const {document:doc,index}=base,s=doc.score;
  const {measureId,staffId,voiceId,offset,duration,eventKind,pitches}=command;
  if(!own(s.measures,measureId)||!own(s.staves,staffId)||!own(s.voices,voiceId))return blocked("Unknown measure, staff or voice");
  if(s.staves[staffId].part!==s.voices[voiceId].part)return blocked("Staff and voice belong to different parts");
  const multi=index.relationsFor(measureId).filter(id=>s.relations[id].kind==="multiRest");
  if(multi.length)return blocked("Multi-measure rest requires explicit structural repair",multi);
  // Inserting into a voice containing tuplets could imply membership or
  // introduce a gap inside one. Until tuplet editing exists, fail closed.
  const tuplets=[...new Set(index.eventsInMeasure(measureId,voiceId).flatMap(id=>index.relationsFor(id)).filter(id=>s.relations[id].kind==="tuplet"))];
  if(tuplets.length)return blocked("Tuplet voice requires explicit membership decision",tuplets);
  const event={kind:eventKind,staff:staffId,voice:voiceId,position:{kind:"time",measure:measureId,offset,side:"after"},duration,
    ...(eventKind==="noteGroup"?{stem:"auto"}:{})};
  const placement=checkPlacement(base,event);
  if(placement.status!=="valid")return placement;
  let a;try{a=createIdAllocator(doc).allocate();}catch{return blocked("ID space exhausted");}
  const plan={status:"planned",changes:[{kind:"event",id:a.id,before:null,after:event}],affectedMeasures:[measureId],
    relationIds:[],warnings:placement.warnings,nextId:a.nextId};
  return addHeads(doc,plan,a.id,pitches);
}
