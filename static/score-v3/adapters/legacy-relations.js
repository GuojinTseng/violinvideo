import {ScoreEditor} from "../../score-editor.js";
import {compare,add} from "../fraction.js";
import {fkey,obj} from "./legacy-fields.js";

// Import only the existing V2 interpretation of absent relation lists.
// A present list (including []) is authoritative. Raw source stays in archive.
export function migrateRelations(ctx){
  const {data,doc,report,newId,base,rows,parsed,issue,pending}=ctx,s=doc.score;
  const unique=new Map(),duplicates=new Set();
  for(const row of rows){
    if(typeof row.noteId!=="string")continue;
    if(unique.has(row.noteId))duplicates.add(row.noteId);
    else unique.set(row.noteId,row);
  }
  for(const id of duplicates)unique.delete(id);
  const inferred=new Map();
  let old=null;
  if(!Object.hasOwn(data,"beamLinks")||!Object.hasOwn(data,"notationSlurs")){
    try{
      // Old constructor only runs in memory and never writes. Its derived lists
      // are evidence, not additional user-confirmed markings.
      if(data.events.length<=10000){
        old=new ScoreEditor(data);
        old.notes.forEach((n,i)=>inferred.set(n._id,rows[i]));
      }
    }catch{issue("legacy-relation-inference",base,"Could not reproduce candidate relationships");}
  }
  const list=(name)=>{
    if(Object.hasOwn(data,name)){
      if(!Array.isArray(data[name])){pending(base+"/"+name,"Invalid relation list",[]);return {items:[],ids:unique,source:"explicit-invalid"};}
      return {items:data[name],ids:unique,source:"explicit"};
    }
    if(old)return {items:old[name],ids:inferred,source:"derived-v2"};
    return {items:[],ids:inferred,source:"unavailable"};
  };
  const get=(ids,id)=>typeof id==="string"?ids.get(id):undefined;
  const beams=list("beamLinks"), slurs=list("notationSlurs");
  report.relationSource={beamLinks:beams.source,notationSlurs:slurs.source};
  const edges=[],out=new Map(),incoming=new Map();
  for(const [i,r] of beams.items.entries()){
    const a=get(beams.ids,r?.start),b=get(beams.ids,r?.end),path=base+(beams.source==="explicit"?"/beamLinks/":"/derived-v2/beamLinks/")+i;
    const na=a?.event?parsed[a.index]:null,nb=b?.event?parsed[b.index]:null;
    const contiguous=na&&nb&&na.measure===nb.measure&&compare(add(na.onset,na.duration),nb.onset)===0&&compare(na.onset,nb.onset)<0;
    const compatible=na&&nb&&(r?.kind==="crossStaff"?na.staff!==nb.staff&&contiguous&&!na.raw.grace&&!nb.raw.grace:
      na.voiceKey===nb.voiceKey&&!!na.raw.grace===!!nb.raw.grace&&(na.raw.grace?na.measure===nb.measure&&compare(na.onset,nb.onset)===0&&na.index<nb.index:
      contiguous||nb.measure===na.measure+1&&nb.onset.num==="0"));
    const targets=[a?.event,b?.event].filter(Boolean);
    if(!obj(r)||!a?.event||!b?.event||a.event===b.event||!compatible||!Number.isSafeInteger(r.levels)||r.levels<1||r.levels>5||
        (r.kind&&r.kind!=="crossStaff")||
        (a.measure>b.measure)||(a.measure===b.measure&&compare(parsed[a.index].onset,parsed[b.index].onset)>0)){
      // Explicit cross-rest connections retained as pending, not synthesized
      // from a blank time interval.
      const id=pending(path,"Unresolved beam endpoints or unsupported gap",targets,r);
      report.relations.push({kind:"beam",source:beams.source,index:i,pending:id});continue;
    }
    const e={a:a.event,b:b.event,r,i,path,targets};
    edges.push(e);out.set(e.a,(out.get(e.a)??0)+1);incoming.set(e.b,(incoming.get(e.b)??0)+1);
  }
  const valid=[];
  for(const e of edges){
    if(out.get(e.a)!==1||incoming.get(e.b)!==1){
      const id=pending(e.path,"Ambiguous beam branch",e.targets,e.r);report.relations.push({kind:"beam",source:beams.source,index:e.i,pending:id});
    }else valid.push(e);
  }
  const next=new Map(valid.map(e=>[e.a,e])),prev=new Map(valid.map(e=>[e.b,e])),visited=new Set();
  const rowsByEvent=new Map();
  for(const n of parsed)if(n?.event){if(!rowsByEvent.has(n.event))rowsByEvent.set(n.event,[]);rowsByEvent.get(n.event).push(n);}
  function chain(start){
    const group=[];let e=start;
    while(e&&!visited.has(e)){visited.add(e);group.push(e);e=next.get(e.b);}
    if(e||!group.length){for(const x of group){const id=pending(x.path,"Cyclic or ambiguous beam group",x.targets,x.r);report.relations.push({kind:"beam",source:beams.source,index:x.i,pending:id});}return;}
    const members=[group[0].a,...group.map(x=>x.b)],hooks=[],fans=new Set(),mixed=new Set();
    for(const member of members){
      const ns=rowsByEvent.get(member)??[],dirs=new Map();
      for(const n of ns){
        if(["accelerate","decelerate"].includes(n.raw.beamFan))fans.add(n.raw.beamFan);
        if(typeof n.raw.beamMixed==="boolean")mixed.add(n.raw.beamMixed);
        for(const [level,side] of Object.entries(obj(n.raw.beamHookLevels)?n.raw.beamHookLevels:{})){
          if(!/^[2-5]$/.test(level)||!["left","right"].includes(side)){issue("unknown-hook",n.path,"Invalid hook preference",[member]);continue;}
          if(!dirs.has(level))dirs.set(level,new Set());
          dirs.get(level).add(side);
        }
        if(["left","right"].includes(n.raw.beamHookDirection))issue("legacy-hook-direction",n.path,"Generic hook direction retained in original source",[member]);
      }
      for(const [level,sides] of dirs)if(sides.size===1)hooks.push({event:member,level:Number(level),side:[...sides][0]});else issue("hook-conflict",base,"Conflicting hook directions",[member]);
    }
    if(fans.size>1||mixed.size>1)issue("beam-style-conflict",base,"Conflicting beam style retained in source",members);
    const id=newId();
    s.relations[id]={kind:"beam",members,levels:group.map(x=>x.r.levels),hooks,fan:fans.size===1?[...fans][0]:"none",mixed:mixed.has(true)};
    doc.provenance[id]={origin:"migration",lastEdit:null};
    group.forEach(x=>report.relations.push({kind:"beam",source:beams.source,index:x.i,id}));
  }
  for(const e of valid)if(!prev.has(e.a))chain(e);
  for(const e of valid)if(!visited.has(e))chain(e);
  for(const [i,r] of slurs.items.entries()){
    const a=get(slurs.ids,r?.start),b=get(slurs.ids,r?.end),path=base+(slurs.source==="explicit"?"/notationSlurs/":"/derived-v2/notationSlurs/")+i;
    if(!a?.event||!b?.event||a.event===b.event||parsed[a.index].voiceKey!==parsed[b.index].voiceKey||a.measure>b.measure||
      (a.measure===b.measure&&compare(parsed[a.index].onset,parsed[b.index].onset)>=0)){
      const id=pending(path,"Unresolved slur endpoints",[a?.event,b?.event].filter(Boolean),r);
      report.relations.push({kind:"slur",source:slurs.source,index:i,pending:id});continue;
    }
    const id=newId();s.relations[id]={kind:"slur",start:{kind:"event",id:a.event},end:{kind:"event",id:b.event},direction:"auto"};
    doc.provenance[id]={origin:"migration",lastEdit:null};report.relations.push({kind:"slur",source:slurs.source,index:i,id});
  }
  // Only pair ties where both flags and same-bar exact continuity are unique.
  // No bar length or absent tie endpoint is guessed.
  const opens=new Map(),closes=new Map(),matched=new Set();
  const pitchKey=n=>[n.measure,n.voiceKey,n.raw.midi,n.pitch.step,n.pitch.alter,n.pitch.octave].join("|");
  const append=(map,key,n)=>{if(!map.has(key))map.set(key,[]);map.get(key).push(n);};
  for(const n of parsed)if(n?.head&&!n.raw.grace){
    if(n.raw.tieOpen)append(opens,pitchKey(n)+"|"+fkey(add(n.onset,n.duration)),n);
    if(n.raw.tieClose)append(closes,pitchKey(n)+"|"+fkey(n.onset),n);
  }
  for(const [k,a] of opens){
    const b=closes.get(k)??[];
    if(a.length===1&&b.length===1&&a[0].head!==b[0].head){
      const id=newId();s.relations[id]={kind:"tie",start:{kind:"head",id:a[0].head},end:{kind:"head",id:b[0].head}};
      doc.provenance[id]={origin:"migration",lastEdit:null};matched.add(a[0].head+":open");matched.add(b[0].head+":close");
      report.relations.push({kind:"tie",source:"paired-flags",from:a[0].index,to:b[0].index,id});
    }
  }
  for(const n of parsed)if(n)for(const flag of ["Open","Close"])if(n.raw["tie"+flag]&&!matched.has(n.head+":"+flag.toLowerCase())){
    const id=pending(n.path,"Tie endpoint not uniquely established",[n.head].filter(Boolean),{flag:"tie"+flag});
    report.relations.push({kind:"tie",source:"unmatched-flag",index:n.index,pending:id});
  }
  return unique;
}
