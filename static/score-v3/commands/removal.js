// Shared removal planner: preserve the original dependency as evidence,
// never guess a replacement endpoint, and never shift surviving events.
import {createIdAllocator} from "../domain/document.js";
import {relationTargets,anchorTarget} from "../domain/references.js";
import {add,compare} from "../fraction.js";
const own=(t,id)=>Object.hasOwn(t,id);
const unique=values=>[...new Set(values)];
const blocked=(message,relationIds=[])=>({status:"blocked",message,relationIds});

// Keep only verifiable, originally adjacent beam edges. Complex beam
// styles or ambiguous timing are retained in pending rather than guessed.
export function beamFragments(base,beam,removed){
  const {document:{score:s},index}=base;
  if(beam.fan!=="none"||beam.mixed)return [];
  const flags=id=>{
    const d=s.events[id].duration;
    if(d.kind!=="written"||d.base.num!=="1")return 0;
    const n=BigInt(d.base.den);
    return (n&(n-1n))===0n?n.toString(2).length-1:0;
  };
  const valid=(a,b,level)=>{
    if(removed.has(a)||removed.has(b))return false;
    const e=s.events[a],f=s.events[b];
    if(e.kind!=="noteGroup"||f.kind!=="noteGroup"||e.voice!==f.voice||
       e.position.kind!=="time"||f.position.kind!=="time"||flags(a)<level||flags(b)<level)return false;
    const p=index.positionOf(a),q=index.positionOf(b),d=index.durationOf(a);
    if(!p?.offset||!q?.offset||!d)return false;
    const end=add(p.offset,d);
    if(p.measure===q.measure)return compare(end,q.offset)===0;
    const length=s.measures[p.measure].length;
    return index.measureOrdinal(q.measure)===index.measureOrdinal(p.measure)+1&&
      length!==null&&compare(end,length)===0&&q.offset.num==="0";
  };
  const fragments=[];
  for(let i=0;i<beam.levels.length;){
    if(!valid(beam.members[i],beam.members[i+1],beam.levels[i])){i++;continue;}
    const first=i;
    do{i++;}while(i<beam.levels.length&&valid(beam.members[i],beam.members[i+1],beam.levels[i]));
    const members=beam.members.slice(first,i+1),levels=beam.levels.slice(first,i);
    const hooks=beam.hooks.filter(h=>{
      const j=members.indexOf(h.event);
      if(j<0||flags(h.event)<h.level)return false;
      const edge=h.side==="left"?j-1:j;
      // A hook pointing outside the retained run is ambiguous.
      return edge>=0&&edge<levels.length&&levels[edge]<h.level&&Math.max(levels[j-1]??0,levels[j]??0)<h.level;
    });
    fragments.push({...beam,members,levels,hooks});
  }
  return fragments;
}

export function planRemoval(base,{headIds,eventId=null,replacement=null}){
  const {document:doc,index}=base,s=doc.score;
  const event=eventId?s.events[eventId]:null;
  const targets=unique([...headIds,...(eventId?[eventId]:[])]);
  const dependencies=unique(targets.flatMap(t=>index.relationsFor(t)));
  const position=index.positionOf(eventId??s.heads[headIds[0]].event);
  if(!position?.measure)return blocked("Target has no verified measure");
  // Removing a grace anchor can orphan its owned events. Removing a
  // tuplet member needs an explicit rhythmic decision; other members must
  // not silently lose their multiplier.
  const guarded=dependencies.filter(id=>["grace","tuplet"].includes(s.relations[id].kind));
  if(guarded.length)return blocked("Grace or tuplet dependency requires an explicit structural command",guarded);
  if(event){
    const multi=index.relationsFor(position.measure).filter(id=>s.relations[id].kind==="multiRest");
    if(multi.length)return blocked("Measure belongs to a multi-measure rest; explicit repair required",multi);
  }
  const allocator=createIdAllocator(doc);
  let nextId=doc.identity.nextId;
  const allocate=()=>{const a=allocator.allocate();nextId=a.nextId;return a.id;};
  const changes=[],affected=new Set([position.measure]),relationIds=[],warnings=[];
  const change=(kind,id,before,after)=>changes.push({kind,id,before,after});
  for(const id of headIds)change("head",id,s.heads[id],null);
  if(eventId){
    change("event",eventId,event,replacement);
    if(!replacement)warnings.push("Removed event leaves its original time unfilled; no rest or shift is inferred");
  }
  // The event remains live during a conversion. Treat its old beam
  // membership as unavailable, but do not detach event-level notes.
  const unavailable=new Set(replacement?headIds:targets);
  const locate=target=>{
    const m=own(s.measures,target)?target:index.positionOf(own(s.heads,target)?s.heads[target].event:target)?.measure;
    if(m)affected.add(m);
  };
  function isolate(kind,id,value,formerTargets,replacements=[]){
    const reason=(replacement?"Converted event: ":eventId?"Deleted event: ":"Deleted notehead: ")+kind+" requires explicit repair";
    change(kind,id,value,null);
    change("pending",id,null,{reason,formerTargets:unique(formerTargets),raw:{kind,value,...(replacements.length?{replacementIds:replacements}:{})}});
    unavailable.add(id);
    formerTargets.forEach(locate);
    change("issue",allocate(),null,{rule:replacement?"command.converted-event-dependency":eventId?"command.deleted-event-dependency":"command.deleted-head-dependency",level:"review",
      targets:unique([id,...formerTargets,...replacements]),
      regions:unique([id,...formerTargets].flatMap(t=>index.regionsFor(t))),state:"open",reason,revision:doc.revision+1});
    warnings.push(reason+" ("+id+")");
  }
  try{
    for(const rid of dependencies){
      const relation=s.relations[rid],replacements=[];
      if(relation.kind==="beam"&&eventId){
        for(const fragment of beamFragments(base,relation,new Set([...unavailable,eventId]))){
          const id=allocate();change("relation",id,null,fragment);replacements.push(id);
        }
      }
      isolate("relation",rid,relation,relationTargets(relation),replacements);
      relationIds.push(rid,...replacements);
    }
    for(const mid of unique(targets.flatMap(t=>index.marksFor(t)))){
      const mark=s.marks[mid],target=anchorTarget(mark.anchor);
      // Text and navigation are explicitly time/context-oriented; the
      // same event and position survive. Other mark meanings are ambiguous.
      if(unavailable.has(target)||(replacement&&target===eventId&&!["text","navigation"].includes(mark.value.kind)))
        isolate("mark",mid,mark,[target,...(mark.scope.kind==="score"?[]:[mark.scope.id])]);
    }
  }catch(error){return blocked("Cannot safely plan dependency removal: "+String(error?.message??error));}
  for(const [aid,annotation] of Object.entries(doc.practice.annotations))
    if(annotation.state==="active"&&annotation.targets.some(t=>unavailable.has(t)))
      change("annotation",aid,annotation,{...annotation,state:"detached"});
  return {status:"planned",changes,affectedMeasures:[...affected],relationIds,warnings,nextId};
}

export function planEventDeletion(base,eventId){
  const {document:{score:s},index}=base;
  if(!own(s.events,eventId))return blocked("Unknown event");
  if(s.events[eventId].position.kind!=="time")return blocked("Grace event requires an explicit structural command");
  return planRemoval(base,{eventId,headIds:index.headsFor(eventId)});
}
