// Isolated membership edits; never change the rhythmic event or infer repairs.
import {createIdAllocator} from "../domain/document.js";
import {planRemoval,planEventDeletion} from "./removal.js";
const own=(table,id)=>Object.hasOwn(table,id);
const blocked=(message,relationIds=[])=>({status:"blocked",message,relationIds});
export function planHeadChange(base,command,midi){
  const {document:doc,index}=base,s=doc.score;
  const adding=command.kind==="addHead";
  const head=adding?null:(own(s.heads,command.headId)?s.heads[command.headId]:null);
  const eventId=adding?command.eventId:head?.event;
  if(!eventId||!own(s.events,eventId))return blocked("Unknown head or event");
  const event=s.events[eventId];
  if(event.kind!=="noteGroup"||event.position.kind!=="time")return blocked("Only ordinary note groups support head membership edits");
  const measure=index.positionOf(eventId)?.measure;
  if(!measure)return blocked("Target has no verified measure");
  const siblings=index.headsFor(eventId);
  if(adding){
    if(siblings.some(id=>midi(s.heads[id])===midi(command.pitch)))return blocked("Duplicate pitch in the same rhythmic event");
    let allocated;try{allocated=createIdAllocator(doc).allocate();}catch{return blocked("ID space exhausted");}
    return {status:"planned",changes:[{kind:"head",id:allocated.id,before:null,
      after:{event:eventId,...command.pitch,display:"auto",shape:"normal",accidentalOrigin:"manual"}}],
      affectedMeasures:[measure],relationIds:[],warnings:[],nextId:allocated.nextId};
  }
  if(siblings.length===1)return planEventDeletion(base,eventId);
  return planRemoval(base,{headIds:[command.headId]});
}
