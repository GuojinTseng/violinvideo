// Explicit tie/slur editing. Never auto-select replacement endpoints.
import {createIdAllocator} from "../domain/document.js";
import {relationTargets} from "../domain/references.js";
import {add,compare} from "../fraction.js";
const own=(t,id)=>Object.hasOwn(t,id);
const unique=a=>[...new Set(a)];
const blocked=(message,relationIds=[])=>({status:"blocked",message,relationIds});
const supported=r=>r&&["tie","slur"].includes(r.kind);
function measureOf(base,id){
  const {document:{score:s},index}=base;
  return own(s.measures,id)?id:index.positionOf(own(s.heads,id)?s.heads[id].event:id)?.measure;
}
const measures=(base,ids)=>unique(ids.map(id=>measureOf(base,id)).filter(Boolean));
const change=(kind,id,before,after)=>({kind,id,before,after});
const detach=(doc,ids)=>Object.entries(doc.practice.annotations).filter(([,a])=>a.state==="active"&&a.targets.some(t=>ids.includes(t)))
  .map(([id,a])=>change("annotation",id,a,{...a,state:"detached"}));
export function validRelation(base,r,ignoreId=null){
  const {document:{score:s},index}=base;
  const tie=r.kind==="tie",a=r.start.id,b=r.end.id;
  if(a===b)return "Relation endpoints must be different";
  const table=tie?s.heads:s.events;
  if(!own(table,a)||!own(table,b))return "Missing relation endpoint";
  const aid=tie?table[a].event:a,bid=tie?table[b].event:b;
  const e=s.events[aid],f=s.events[bid],p=index.positionOf(aid),q=index.positionOf(bid);
  if(aid===bid||e.voice!==f.voice||e.position.kind!=="time"||f.position.kind!=="time"||
    e.kind!=="noteGroup"||f.kind!=="noteGroup"||!p?.offset||!q?.offset)return "Endpoints must be ordinary note groups in the same voice";
  if(tie){
    const x=table[a],y=table[b],d=index.durationOf(aid);
    if(x.step!==y.step||x.octave!==y.octave||x.alter!==y.alter)return "Tie requires identical written pitch";
    if(!d)return "Tie requires known duration";
    const end=add(p.offset,d),length=s.measures[p.measure].length;
    const contiguous=p.measure===q.measure?compare(end,q.offset)===0:
      index.measureOrdinal(q.measure)===index.measureOrdinal(p.measure)+1&&length!==null&&compare(end,length)===0&&q.offset.num==="0";
    if(!contiguous)return "Tie endpoints must be exactly contiguous";
    if(index.relationsFor(a).some(id=>id!==ignoreId&&s.relations[id].kind==="tie"&&s.relations[id].start.id===a)||
       index.relationsFor(b).some(id=>id!==ignoreId&&s.relations[id].kind==="tie"&&s.relations[id].end.id===b))return "Tie endpoint already has an outgoing/incoming tie";
  }else if(index.measureOrdinal(p.measure)>index.measureOrdinal(q.measure)||p.measure===q.measure&&compare(p.offset,q.offset)>=0)
    return "Slur endpoints must be in forward order";
  if(Object.entries(s.relations).some(([id,v])=>id!==ignoreId&&v.kind===r.kind&&v.start.kind===r.start.kind&&v.end.kind===r.end.kind&&v.start.id===a&&v.end.id===b))return "Relation already exists";
  return null;
}
export function planPitchDependencies(base,ids){
  const doc=base.document,allocator=createIdAllocator(doc),changes=[],all=[],warnings=[];
  let nextId=doc.identity.nextId;
  try{
    for(const id of ids){
      const value=doc.score.relations[id],formerTargets=unique(relationTargets(value)),reason="Pitch changed; original tie requires explicit review";
      changes.push(change("relation",id,value,null),change("pending",id,null,{reason,formerTargets,raw:{kind:"relation",value}}));
      const a=allocator.allocate();nextId=a.nextId;
      changes.push(change("issue",a.id,null,{rule:"command.pitch-tie-dependency",level:"review",targets:[id,...formerTargets],
        regions:unique([id,...formerTargets].flatMap(t=>base.index.regionsFor(t))),state:"open",reason,revision:doc.revision+1}));
      all.push(...formerTargets);warnings.push(reason+" ("+id+")");
    }
    changes.push(...detach(doc,ids));
    return {status:"planned",changes,relationIds:ids,affectedMeasures:measures(base,all),warnings,nextId};
  }catch{return blocked("Cannot allocate tie repair records",ids);}
}
export function planRelationChange(base,c){
  const doc=base.document,s=doc.score,changes=[],relationIds=[],targets=[],warnings=[];
  let nextId=doc.identity.nextId;
  try{
    if(c.kind==="unlinkRelation"){
      const r=own(s.relations,c.relationId)?s.relations[c.relationId]:null;
      if(!supported(r))return blocked("Only active ties and slurs can be explicitly unlinked");
      changes.push(change("relation",c.relationId,r,null),...detach(doc,[c.relationId]));
      relationIds.push(c.relationId);targets.push(...relationTargets(r));
    }else{
      const repairing=c.kind==="repairRelation",pending=repairing&&own(doc.pending,c.relationId)?doc.pending[c.relationId]:null;
      const original=pending?.raw?.kind==="relation"?pending.raw.value:null;
      if(repairing&&!supported(original))return blocked("Pending relation is not a normalized tie or slur");
      const kind=repairing?original.kind:c.relationKind,anchor=kind==="tie"?"head":"event";
      // Slurs originally anchored to heads or time must not be silently changed
      // into event-anchored slurs by this first repair interface.
      if(repairing&&kind==="slur"&&(original.start.kind!=="event"||original.end.kind!=="event"))return blocked("Slur needs a dedicated anchor repair");
      const r={kind,start:{kind:anchor,id:c.startId},end:{kind:anchor,id:c.endId},...(kind==="slur"?{direction:original?.direction??"auto",...(original?.symbol===undefined?{}:{symbol:original.symbol})}:{})};
      const error=validRelation(base,r);
      if(error)return blocked(error);
      let id;
      if(repairing){
        id=c.relationId;
        changes.push(change("pending",id,pending,null));
        targets.push(...pending.formerTargets);
        // Only resolve the dedicated issue for this pending object.
        for(const [iid,issue] of Object.entries(doc.review.issues))
          if(issue.state!=="resolved"&&issue.targets[0]===id&&issue.rule.startsWith("command.")&&issue.rule.endsWith("dependency"))
            changes.push(change("issue",iid,issue,{...issue,state:"resolved",revision:doc.revision+1}));
      }else{const a=createIdAllocator(doc).allocate();id=a.id;nextId=a.nextId;}
      changes.push(change("relation",id,null,r));relationIds.push(id);targets.push(...relationTargets(r));
    }
    return {status:"planned",changes,relationIds,affectedMeasures:measures(base,targets),warnings,nextId};
  }catch(error){return blocked("Relation validation failed: "+String(error?.message??error));}
}
