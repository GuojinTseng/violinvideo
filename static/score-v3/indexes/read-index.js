import {compare,fraction,durationValue,ZERO} from "../fraction.js";
import {anchorTarget,relationTargets} from "../domain/references.js";

const EMPTY=Object.freeze([]);
const append=(map,key,id)=>{if(!map.has(key))map.set(key,[]);map.get(key).push(id);};
function uniqueFreeze(map){
  for(const [key,values] of map)map.set(key,Object.freeze([...new Set(values)]));
  return map;
}
const key=(...parts)=>JSON.stringify(parts);
const get=(map,k)=>map.get(k)??EMPTY;

// Input is a detached, validated, frozen snapshot. All maps are disposable
// derived data; the only public access is immutable result values.
export function buildReadIndex(doc){
  const s=doc.score;
  const ordinals=new Map(s.measureOrder.map((m,i)=>[m,i]));
  const byMeasure=new Map(),byMeasureVoice=new Map(),byVoice=new Map(),byTime=new Map(),byTimeVoice=new Map();
  const heads=new Map(),relations=new Map(),marks=new Map(),markScopes=new Map(),regions=new Map(),targets=new Map(),pages=new Map();
  const positions=new Map(),durations=new Map(),tupletParent=new Map(),graceOrder=new Map();
  for(const [id,h] of Object.entries(s.heads))append(heads,h.event,id);
  for(const [id,r] of Object.entries(s.relations)){
    for(const target of relationTargets(r))append(relations,target,id);
    if(r.kind==="tuplet")for(const member of r.members)tupletParent.set(member.id,id);
    if(r.kind==="grace")r.members.forEach((member,i)=>graceOrder.set(member,i));
  }
  const directPosition=e=>e.position.kind==="time"?e.position:null;
  const mainPosition=a=>{
    if(a.kind==="event")return directPosition(s.events[a.id]);
    if(a.kind==="head")return directPosition(s.events[s.heads[a.id].event]);
    if(a.kind==="boundary")return {measure:a.measure,offset:a.side==="left"?ZERO:s.measures[a.measure].length};
    return a;
  };
  for(const [id,e] of Object.entries(s.events)){
    const grace=e.position.kind==="grace";
    const group=grace?s.relations[e.position.group]:null;
    const pos=grace?mainPosition(group.main):e.position;
    const location=Object.freeze({measure:pos.measure,offset:pos.offset,
      phase:grace?(group.side==="before"?-1:1):0,graceOrder:grace?graceOrder.get(id):null});
    positions.set(id,location);
    let cur=id;const ratios=[];
    while(tupletParent.has(cur)){
      cur=tupletParent.get(cur);const r=s.relations[cur];
      ratios.push({num:String(r.normal),den:String(r.actual)});
    }
    durations.set(id,grace?ZERO:durationValue(e.duration,{ratios,isRest:e.kind==="rest",measureLength:s.measures[pos.measure].length}));
    append(byMeasure,pos.measure,id);append(byMeasureVoice,key(pos.measure,e.voice),id);append(byVoice,e.voice,id);
    if(!grace){
      const at=key(pos.measure,pos.offset.num,pos.offset.den);
      append(byTime,at,id);append(byTimeVoice,key(at,e.voice),id);
    }
  }
  const sort=(a,b)=>{
    const p=positions.get(a),q=positions.get(b);
    const bar=ordinals.get(p.measure)-ordinals.get(q.measure);
    if(bar)return bar;
    if(p.offset===null||q.offset===null){
      if(p.offset===null&&q.offset!==null)return 1;
      if(q.offset===null&&p.offset!==null)return -1;
    }else{
      const c=compare(p.offset,q.offset);if(c)return c;
    }
    return p.phase-q.phase||(p.graceOrder??0)-(q.graceOrder??0)||(a<b?-1:a>b?1:0);
  };
  for(const map of [byMeasure,byMeasureVoice,byVoice,byTime,byTimeVoice])for(const ids of map.values())ids.sort(sort);
  for(const [id,m] of Object.entries(s.marks)){
    append(marks,anchorTarget(m.anchor),id);
    if(m.scope.kind!=="score")append(marks,m.scope.id,id);
    append(markScopes,key(m.value.kind,m.scope.kind,m.scope.kind==="score"?null:m.scope.id),id);
  }
  for(const [id,r] of Object.entries(doc.evidence.regions))append(pages,r.page,id);
  for(const l of doc.evidence.links){append(regions,l.target,l.region);append(targets,l.region,l.target);}
  for(const map of [byMeasure,byMeasureVoice,byVoice,byTime,byTimeVoice,heads,relations,marks,markScopes,regions,targets,pages])uniqueFreeze(map);
  return Object.freeze({
    measureOrdinal:id=>ordinals.get(id)??null,
    eventsInMeasure:(m,v)=>v===undefined?get(byMeasure,m):get(byMeasureVoice,key(m,v)),
    eventsInVoice:v=>get(byVoice,v),
    eventsAt:(m,offset,v)=>{
      const f=fraction(offset),at=key(m,f.num,f.den);
      return v===undefined?get(byTime,at):get(byTimeVoice,key(at,v));
    },
    positionOf:id=>positions.get(id)??null,
    durationOf:id=>durations.get(id)??null,
    headsFor:id=>get(heads,id),relationsFor:id=>get(relations,id),
    marksFor:id=>get(marks,id),marksInScope:(kind,scope)=>get(markScopes,key(kind,scope.kind,scope.kind==="score"?null:scope.id)),
    regionsFor:id=>get(regions,id),targetsFor:id=>get(targets,id),regionsOnPage:id=>get(pages,id)
  });
}
