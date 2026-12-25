// Explicit start-of-measure notation context. Header changes never transpose,
// resize a measure, or insert rests. Only staff-scoped header edits here.
import {createIdAllocator} from "../domain/document.js";
import {ZERO,compare} from "../fraction.js";
const own=(o,k)=>Object.hasOwn(o,k),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),blocked=(message,extra={})=>({status:"blocked",message,...extra});
const keys=(a,s)=>a&&typeof a==="object"&&!Array.isArray(a)&&same(Object.keys(a).sort(),s.split(" ").sort());
const isKind=k=>["clef","key","meter"].includes(k);
function normalize(v){
  if(v?.kind==="clef"&&keys(v,"kind sign line octaves")&&["G","F","C"].includes(v.sign)&&Number.isInteger(v.line)&&v.line>=1&&v.line<=5&&Number.isInteger(v.octaves)&&Math.abs(v.octaves)<=2)
    return {kind:v.kind,sign:v.sign,line:v.line,octaves:v.octaves};
  if(v?.kind==="key"&&keys(v,"kind alterations")&&Array.isArray(v.alterations)&&v.alterations.length<=7&&v.alterations.every(a=>keys(a,"step alter")&&"ABCDEFG".includes(a.step)&&typeof a.step==="string"&&a.step.length===1&&Number.isInteger(a.alter)&&Math.abs(a.alter)<=2)&&new Set(v.alterations.map(a=>a.step)).size===v.alterations.length)
    return {kind:v.kind,alterations:v.alterations.map(a=>({step:a.step,alter:a.alter}))};
  if(v?.kind==="meter"&&keys(v,"kind groups unit")&&Array.isArray(v.groups)&&v.groups.length>=1&&v.groups.length<=16&&v.groups.every(g=>Number.isInteger(g)&&g>=1&&g<=32)&&[1,2,4,8,16,32,64].includes(v.unit)&&v.groups.reduce((a,b)=>a+b,0)*4/v.unit<=128)
    return {kind:v.kind,groups:[...v.groups],unit:v.unit};
  return null;
}
export const isHeaderCommand=c=>["setHeader","removeHeader"].includes(c?.kind);
export function normalizeHeaderCommand(c){
  if(c?.kind==="setHeader"&&keys(c,"kind measureId staffId value range")&&typeof c.measureId==="string"&&typeof c.staffId==="string"&&["measure","untilNext"].includes(c.range)){
    const value=normalize(c.value);if(value)return {kind:c.kind,measureId:c.measureId,staffId:c.staffId,value,range:c.range};
  }
  if(c?.kind==="removeHeader"&&keys(c,"kind markId")&&typeof c.markId==="string")return {kind:c.kind,markId:c.markId};
  return null;
}
export function planHeaderChange(base,c){
  try{
    const doc=base.document,s=doc.score,index=base.index,removing=c.kind==="removeHeader",old=removing?s.marks[c.markId]:null;
    if(removing&&(!old||!isKind(old.value.kind)||old.scope.kind!=="staff"||old.anchor.kind!=="time"||old.anchor.offset.num!=="0"))return blocked("Only staff-scoped start-of-measure headers may be removed");
    const staff=removing?old.scope.id:c.staffId,m=removing?old.anchor.measure:c.measureId,kind=removing?old.value.kind:c.value.kind;
    if(!own(s.staves,staff)||!own(s.measures,m))return blocked("Unknown staff or measure");
    if(index.relationsFor(m).some(id=>s.relations[id].kind==="multiRest"))return blocked("Ungroup multi-measure rest before changing notation context");
    const scope={kind:"staff",id:staff},ord=x=>index.measureOrdinal(x),at=ord(m),part=s.staves[staff].part;
    const conflicts=Object.entries(s.marks).filter(([,v])=>v.value.kind===kind&&(v.scope.kind==="score"||v.scope.kind==="part"&&v.scope.id===part||v.scope.kind==="voice"&&s.voices[v.scope.id]?.part===part));
    if(conflicts.length)return blocked("Overlapping broader or voice context requires explicit scope resolution",{markIds:conflicts.map(([id])=>id)});
    const rows=index.marksInScope(kind,scope).map(id=>({id,mark:s.marks[id]})).sort((a,b)=>ord(a.mark.anchor.measure)-ord(b.mark.anchor.measure)||compare(a.mark.anchor.offset,b.mark.anchor.offset));
    for(let i=1;i<rows.length;i++)if(rows[i-1].mark.anchor.measure===rows[i].mark.anchor.measure&&compare(rows[i-1].mark.anchor.offset,rows[i].mark.anchor.offset)===0)return blocked("Duplicate header position must be reconciled explicitly",{markIds:[rows[i-1].id,rows[i].id]});
    const exact=rows.find(r=>r.mark.anchor.measure===m&&r.mark.anchor.offset.num==="0");
    const later=rows.find(r=>ord(r.mark.anchor.measure)>at||r.mark.anchor.measure===m&&r.mark.anchor.offset.num!=="0");
    const nextId=s.measureOrder[at+1],one=!removing&&c.range==="measure";
    if(one&&later?.mark.anchor.measure===m)return blocked("Multiple context changes inside this measure; use untilNext or edit the interior change explicitly",{markIds:[later.id]});
    const allocator=createIdAllocator(doc),changes=[],warnings=[],affectedMeasures=[],eventIds=new Set();
    let nextCounter=doc.identity.nextId,restorationMeasure=null;
    const alloc=()=>{const a=allocator.allocate();nextCounter=a.nextId;return a.id;};
    const push=(id,before,after)=>changes.push({kind:"mark",id,before,after});
    const mark=(measure,value)=>({scope,anchor:{kind:"time",measure,offset:ZERO,side:"after"},value});
    if(removing){
      push(c.markId,old,null);
      for(const [id,a] of Object.entries(doc.practice.annotations))if(a.state==="active"&&a.targets.includes(c.markId))
        changes.push({kind:"annotation",id,before:a,after:{...a,state:"detached"}});
    }else{
      if(exact&&same(exact.mark.value,c.value))return {status:"unchanged"};
      // Retain existing anchor/identity/evidence for a replacement.
      push(exact?.id??alloc(),exact?.mark??null,exact?{...exact.mark,value:c.value}:mark(m,c.value));
      if(one&&nextId&&!rows.some(r=>r.mark.anchor.measure===nextId&&r.mark.anchor.offset.num==="0")){
        const inherited=rows.filter(r=>ord(r.mark.anchor.measure)<=at).at(-1)?.mark.value;
        if(!inherited)return blocked("Cannot restore unknown previous context at next measure; select untilNext or establish context first");
        if(!same(inherited,c.value)){if(index.relationsFor(nextId).some(id=>s.relations[id].kind==="multiRest"))return blocked("Restoration header would enter multi-measure rest; ungroup it first");push(alloc(),null,mark(nextId,inherited));restorationMeasure=nextId;}
      }
    }
    let end=one?at+1:later?ord(later.mark.anchor.measure)+(later.mark.anchor.offset.num==="0"?0:1):s.measureOrder.length;
    end=Math.max(at+1,end);
    for(let i=at;i<end;i++){
      const measure=s.measureOrder[i];affectedMeasures.push(measure);
      for(const eid of index.eventsInMeasure(measure)){
        const e=s.events[eid],p=index.positionOf(eid);
        if(later&&measure===later.mark.anchor.measure&&!one&&p.offset&&compare(p.offset,later.mark.anchor.offset)>=0)continue;
        if(e.staff===staff||index.headsFor(eid).some(h=>s.heads[h].staff===staff))eventIds.add(eid);
      }
    }
    if(restorationMeasure&&!affectedMeasures.includes(restorationMeasure)){affectedMeasures.push(restorationMeasure);warnings.push("Following measure restores prior context; its notation confirmation is invalidated because a header is added");}
    if(kind==="meter")warnings.push("Meter display changed only; actual measure lengths and event timing are unchanged and require separate explicit review");
    if(kind==="key"||kind==="clef")warnings.push("Pitch spelling and absolute pitch unchanged; notation display requires review");
    if(removing)warnings.push("Header removed; earlier context (or unknown context) applies until the next explicit change");
    return {status:"planned",changes,affectedMeasures,affectedEventIds:[...eventIds],warnings,relationIds:[],nextId:nextCounter};
  }catch(error){return blocked("Header operation rejected: "+String(error?.message??error));}
}
