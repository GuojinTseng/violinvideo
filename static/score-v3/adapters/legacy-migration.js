import {createEmptySnapshot,createIdAllocator,openSnapshot} from "../domain/document.js";
import {buildReadIndex} from "../indexes/read-index.js";
import {inspectImport} from "./import-inspection.js";
import {fkey,numberOf,time,timing,pitch,notationDuration,headerValue,obj} from "./legacy-fields.js";
import {migrateRelations} from "./legacy-relations.js";
import {compare,add,ZERO} from "../fraction.js";
export {inspectImport};
export const MIGRATION_VERSION=1;
const enc=new TextEncoder();
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");
const boundedString=(v,max)=>typeof v==="string"&&v.length<=max?v:null;
const clone=x=>JSON.parse(JSON.stringify(x));
const push=(map,k,v)=>{if(!map.has(k))map.set(k,[]);map.get(k).push(v);};
const own=(o,k)=>Object.hasOwn(o,k);
const ptr=k=>String(k).replaceAll("~","~0").replaceAll("/","~1");
const pitchClass={C:0,D:2,E:4,F:5,G:7,A:9,B:11};
const midi=h=>(h.octave+1)*12+pitchClass[h.step]+h.alter;
const spelling=h=>Math.abs(h.alter)<=2?h.step+(h.alter>0?"#".repeat(h.alter):h.alter<0?"b".repeat(-h.alter):h.display==="explicit"?"n":"")+h.octave:null;
const knownNote=new Set(["measure","staff","voice","midi","onset","duration","onsetFraction","durationFraction","grace","tieOpen","tieClose","token","originalToken","spelling","stemDirection","beamHookDirection","beamHookLevels","beamMixed","beamFan","annotation","noteId","chordId","arpeggio","tremolo"]);
const activeTop=new Set(["events","measures","staves","headers","measureNotes","performanceRanges","notationSlurs","beamLinks","practiceSessions","reviewedMeasures","reviewedScope"]);
const archivedTop=new Set(["format","reviewed","nextNoteId","nextRangeId","source","page","pages","preview","kern","originalKern","model","warnings","truncated","seconds"]);
function previewBytes(v){
  if(typeof v!=="string")return null;
  const m=/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(v);
  if(!m||m[2].length>48*1024*1024)return null;
  try{
    const b=Uint8Array.from(atob(m[2]),c=>c.charCodeAt(0));
    const png=b.length>=8&&[137,80,78,71,13,10,26,10].every((n,i)=>b[i]===n);
    const jpeg=b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255;
    return (m[1]==="image/png"?png:jpeg)?{bytes:b,mediaType:m[1]}:null;
  }catch{return null;}
}
export async function migrateLegacy(raw,schema){
  const inspected=inspectImport(raw);
  if(!["v2","candidate","autosave"].includes(inspected.kind))return {status:"readonly",inspection:inspected,editable:false};
  const {data,base,bytes}=inspected;
  if(!Array.isArray(data.events)||data.events.length>50000||!Number.isInteger(data.measures)||data.measures<1||data.measures>9999||
      (data.staves!==undefined&&(!Number.isInteger(data.staves)||data.staves<1||data.staves>99))){
    return {status:"blocked",inspection:inspected,diagnostics:[{code:"legacy-shape",path:base,message:"Invalid legacy dimensions or events"}],editable:false};
  }
  const digest=await hash(bytes);
  const doc=createEmptySnapshot("legacy-v"+MIGRATION_VERSION+"-"+digest),s=doc.score,allocator=createIdAllocator(doc),assets=new Map();
  function newId(){const a=allocator.allocate();doc.identity.nextId=a.nextId;return a.id;}
  const report={migrationVersion:MIGRATION_VERSION,sourceKind:inspected.kind,sourceDigest:digest,sourceAsset:null,reportAsset:null,
    fields:[],notes:[],headers:[],relations:[],practice:[],confirmations:[],issues:[],measures:[],staves:[],voices:[],limits:["未解析的原谱记号和休止保留在旧文件；未自动补写","V3 只读；实际附件恢复和事务尚未验收"]};
  async function addAsset(kind,mediaType,content,id=newId()){
    const b=new Uint8Array(content);
    doc.assets[id]={kind,mediaType,bytes:b.length,sha256:await hash(b),availability:"available"};assets.set(id,b);return id;
  }
  const origin=id=>doc.provenance[id]={origin:"migration",lastEdit:null};
  try{
    report.sourceAsset=await addAsset("legacy","application/json",bytes);
    for(const k of Object.keys(data))report.fields.push({path:base+"/"+ptr(k),status:activeTop.has(k)?"mapped-or-isolated":archivedTop.has(k)?"archived":"unknown-archived"});
    if(inspected.kind==="autosave")report.fields.push({path:"/measure",status:"view-state",value:inspected.measure??null});
    const blockedMeasures=new Set();let unlocatedRhythm=false;
    function issue(code,path,message,targets=[],measure=null,affectsRhythm=false){
      const id=newId(),t=[...new Set(targets.filter(Boolean))];
      report.issues.push({id,code,path,message,targets:t,measure});
      doc.review.issues[id]={rule:"migration."+code,level:"review",targets:t,regions:[],state:"open",reason:message+" ("+path+")",revision:0};
      if(affectsRhythm){if(measure!==null)blockedMeasures.add(measure);else unlocatedRhythm=true;}
      return id;
    }
    function pending(path,reason,targets=[],value=undefined,measure=null){
      const id=newId(),t=[...new Set(targets.filter(Boolean))],raw={sourceAsset:report.sourceAsset,path};
      if(value!==undefined){
        // Small inline snippets aid diagnosis; the full original is always in
        // the verified legacy attachment (no truncation).
        if(enc.encode(JSON.stringify(value)).length<=65536)raw.value=clone(value);
      }
      doc.pending[id]={reason,formerTargets:t,raw};origin(id);
      issue("pending",path,reason,[id],measure,measure!==null);
      return id;
    }
    const validMeasure=n=>Number.isInteger(n)&&n>=1&&n<=9999;
    const validStaff=n=>Number.isInteger(n)&&n>=1&&n<=99;
    let measures=data.measures,staves=data.staves??1;
    for(const n of data.events)if(obj(n)){if(validMeasure(n.measure))measures=Math.max(measures,n.measure);if(validStaff(n.staff))staves=Math.max(staves,n.staff);}
    for(const h of Array.isArray(data.headers)?data.headers:[])if(obj(h)){if(validMeasure(h.measure))measures=Math.max(measures,h.measure);if(validStaff(h.staff))staves=Math.max(staves,h.staff);}
    if(measures!==data.measures||staves!==(data.staves??1))issue("dimension-expanded",base,"Legacy declared dimensions differ from observed objects");
    const part=Object.keys(s.parts)[0];origin(part);
    const measureIds=[],staffIds=[],voiceIds=new Map();
    s.measures={};s.measureOrder=[];s.staves={};s.voices={};
    for(let n=1;n<=measures;n++){const id=newId();s.measures[id]={label:String(n),mode:"unknown",length:null};s.measureOrder.push(id);measureIds[n]=id;report.measures.push({number:n,id});origin(id);}
    for(let n=1;n<=staves;n++){const id=newId();s.staves[id]={part,order:n};staffIds[n]=id;report.staves.push({number:n,id});origin(id);}
    function voice(n){
      const label=typeof n.voice==="string"&&n.voice.trim()?n.voice:typeof n.voice==="number"&&Number.isFinite(n.voice)?String(n.voice):"1";
      // V2 voice names may be reused on unrelated staves. Keep lanes separate
      // unless the same explicit chord ID proves a cross-staff group.
      const key=JSON.stringify([n.staff,label]);
      if(!voiceIds.has(key)){const id=newId();s.voices[id]={part,label};voiceIds.set(key,id);report.voices.push({staff:n.staff,label,id});origin(id);}
      return {id:voiceIds.get(key),key,label};
    }
    voice({staff:1,voice:"1"});
    const keysByStaff=new Map(),headerSeen=new Map(),headerPositions=new Map();
    if(own(data,"headers")&&!Array.isArray(data.headers))pending(base+"/headers","Invalid header list");
    for(const [i,h] of (Array.isArray(data.headers)?data.headers:[]).entries()){
      const path=base+"/headers/"+i,v=obj(h)&&headerValue(h);
      if(!v||!validMeasure(h.measure)||!validStaff(h.staff)){
        report.headers.push({index:i,pending:pending(path,"Unsupported header",[],h)});continue;
      }
      const slot=JSON.stringify([h.measure,h.staff,h.type]),key=JSON.stringify([slot,JSON.stringify(v)]);
      if(headerPositions.has(slot)&&headerPositions.get(slot)!==key){
        issue("header-conflict",path,"Conflicting header values at the same position",[],null,true);
      }
      headerPositions.set(slot,key);
      if(headerSeen.has(key)){report.headers.push({index:i,id:headerSeen.get(key),duplicate:true});continue;}
      const id=newId();s.marks[id]={anchor:time(measureIds[h.measure]),scope:{kind:"staff",id:staffIds[h.staff]},value:v};origin(id);headerSeen.set(key,id);report.headers.push({index:i,id});
      if(h.type==="key")push(keysByStaff,h.staff,{measure:h.measure,value:h.value});
    }
    for(const list of keysByStaff.values())list.sort((a,b)=>a.measure-b.measure);
    const keyAt=n=>{const list=keysByStaff.get(n.staff)??[];let key="";for(const k of list){if(k.measure>n.measure)break;key=k.value;}return key;};
    // Source page evidence: preserve actual preview if present, never label it PDF.
    let pageId=null,preview=null,runId=null;
    if(data.preview!==undefined){
      preview=previewBytes(data.preview);
      if(!preview)issue("preview-unavailable",base+"/preview","Preview invalid or unsupported; original retained");
    }
    if(preview||Number.isInteger(data.page)&&data.page>0){
      const original=newId();doc.assets[original]={kind:"original",mediaType:"application/octet-stream",bytes:null,sha256:null,availability:"missing"};
      report.originalAsset=original;
      const asset=preview?await addAsset("preview",preview.mediaType,preview.bytes):original;
      pageId=newId();doc.evidence.pages[pageId]={asset,number:Number.isSafeInteger(data.page)&&data.page>0?data.page:1};
      issue("original-file-missing",base+"/preview","Only preview or page metadata available; original file not supplied");
    }else if(data.events.length||typeof data.source==="string"){
      const original=newId();doc.assets[original]={kind:"original",mediaType:"application/octet-stream",bytes:null,sha256:null,availability:"missing"};
      report.originalAsset=original;issue("original-file-missing",base,"Original file and page image not supplied");
    }
    let processed=null;
    const kern=typeof data.originalKern==="string"&&data.originalKern?data.originalKern:typeof data.kern==="string"&&data.kern?data.kern:null;
    if(kern!==null)processed=await addAsset("postprocessed","text/plain",enc.encode(kern));
    if(processed||typeof data.model==="string"||pageId){
      runId=newId();doc.evidence.runs[runId]={pages:pageId?[pageId]:[],rawAsset:null,postprocessedAsset:processed,candidateAsset:null,
        model:boundedString(data.model,256),parser:null,diagnostics:(Array.isArray(data.warnings)?data.warnings:[]).filter(x=>boundedString(x,4096)!==null).slice(0,1000)};
    }
    if(data.truncated)issue("source-truncated",base+"/truncated","Recognition output was marked truncated");
    const parsed=[],rows=report.notes,explicit=new Map(),implicit=new Map(),groups=[];
    const oldIds=new Map();
    for(const n of data.events)if(obj(n)&&typeof n.noteId==="string")oldIds.set(n.noteId,(oldIds.get(n.noteId)??0)+1);
    for(const [index,rawNote] of data.events.entries()){
      const path=base+"/events/"+index;
      const row={index,noteId:obj(rawNote)&&typeof rawNote.noteId==="string"?rawNote.noteId:null,measure:obj(rawNote)&&validMeasure(rawNote.measure)?rawNote.measure:null,event:null,head:null,pending:null};
      rows.push(row);parsed.push(null);
      if(!obj(rawNote)||!validMeasure(rawNote.measure)||!validStaff(rawNote.staff)){
        row.pending=pending(path,"Invalid measure/staff or event structure",[],rawNote,row.measure);if(row.measure===null)unlocatedRhythm=true;continue;
      }
      const warnings=[];
      const warn=(code,field)=>warnings.push({code,field});
      try{
        const onset=timing(rawNote,"onset",warn),duration=timing(rawNote,"duration",warn);
        if(own(rawNote,"grace")&&typeof rawNote.grace!=="boolean")throw Error("Invalid grace flag");
        if(!rawNote.grace&&duration.num==="0")throw Error("Zero normal duration");
        const head=pitch(rawNote,keyAt(rawNote),warn),notated=notationDuration(rawNote,duration),v=voice(rawNote);
        const n={index,path,raw:rawNote,measure:rawNote.measure,staff:rawNote.staff,voice:v.id,voiceKey:v.key,label:v.label,onset,duration,pitch:head,notated,warnings};
        if(row.noteId&&oldIds.get(row.noteId)>1)warn("duplicate-note-id","noteId");
        if(rawNote.grace&&duration.num!=="0")warn("grace-duration","duration");
        if(!rawNote.voice||(typeof rawNote.voice!=="string"&&typeof rawNote.voice!=="number"))warn("voice-inferred","voice");
        for(const k of Object.keys(rawNote))if(!knownNote.has(k))warn("unknown-field",k);
        parsed[index]=n;
        if(typeof rawNote.chordId==="string"&&rawNote.chordId){
          push(explicit,rawNote.chordId,n);
        }else if(!rawNote.grace){
          push(implicit,JSON.stringify([n.measure,n.voiceKey,fkey(onset)]),n);
        }else groups.push([n]);
      }catch(e){row.pending=pending(path,e.message,[],rawNote,row.measure);}
    }
    const stem=n=>["auto","up","down"].includes(n.raw.stemDirection)?n.raw.stemDirection:
      typeof n.raw.token==="string"&&n.raw.token.includes("/")?"up":typeof n.raw.token==="string"&&n.raw.token.includes("\\")?"down":"auto";
    function group(list,isExplicit){
      if(list.length===1){groups.push(list);return;}
      const a=list[0],directions=new Set(list.map(stem).filter(x=>x!=="auto"));
      const compatible=list.every(n=>n.measure===a.measure&&n.label===a.label&&!!n.raw.grace===!!a.raw.grace&&
        compare(n.onset,a.onset)===0&&compare(n.duration,a.duration)===0&&JSON.stringify(n.notated)===JSON.stringify(a.notated))&&
        new Set(list.map(n=>n.raw.midi)).size===list.length&&directions.size<=1&&
        (isExplicit||list.every(n=>n.voiceKey===a.voiceKey));
      if(compatible)groups.push(list);
      else{for(const n of list){n.warnings.push({code:"ambiguous-chord",field:isExplicit?"chordId":"onset"});groups.push([n]);}}
    }
    for(const list of explicit.values())group(list,true);
    for(const list of implicit.values())group(list,false);
    groups.sort((a,b)=>a[0].index-b[0].index);
    const graceGroups=new Map();
    for(const g of groups){
      const first=g[0],id=newId(),grace=!!first.raw.grace;
      const dir=g.map(stem).find(d=>d!=="auto")??"auto";
      s.events[id]={kind:"noteGroup",staff:staffIds[first.staff],voice:first.voice,position:time(measureIds[first.measure],first.onset),duration:first.notated,stem:dir};origin(id);
      if(grace)push(graceGroups,JSON.stringify([first.measure,first.voiceKey,fkey(first.onset)]),{id,first});
      for(const n of g){
        const h=newId();s.heads[h]={event:id,...n.pitch,...(n.staff!==first.staff?{staff:staffIds[n.staff]}:{})};origin(h);
        n.event=id;n.head=h;rows[n.index].event=id;rows[n.index].head=h;
        rows[n.index].group=g.length>1?(n.raw.chordId?"explicit":"same-lane"):"single";
        if(pageId&&typeof (n.raw.originalToken??n.raw.token)==="string"){
          const region=newId();doc.evidence.regions[region]={page:pageId,box:null,token:n.raw.originalToken??n.raw.token,confidence:null};
          doc.evidence.links.push({region,target:h,...(runId?{run:runId}:{})});
        }
        for(const w of n.warnings)issue(w.code,n.path+"/"+ptr(w.field),"Legacy evidence retained; verify "+w.field,[h],n.measure,
          ["timing-conflict","invalid-fraction","numeric-timing","pitch-conflict","pitch-spelling-inferred","ambiguous-chord","grace-duration","voice-inferred","duplicate-note-id"].includes(w.code));
      }
      const arps=new Set(g.map(n=>n.raw.arpeggio).filter(v=>["up","down","plain"].includes(v)));
      const tremolos=new Set(g.map(n=>n.raw.tremolo).filter(v=>Number.isInteger(v)&&v>0&&v<=4));
      for(const [kind,values] of [["arpeggio",arps],["tremolo",tremolos]]){
        if(values.size===1){const mark=newId(),value=[...values][0];
          s.marks[mark]={anchor:{kind:"event",id},scope:{kind:"voice",id:first.voice},value:kind==="tremolo"?{kind,strokes:value}:{kind,symbol:value}};origin(mark);
        }else if(values.size>1)issue("mark-conflict",first.path,"Conflicting event marking",[id],first.measure);
      }
    }
    for(const g of graceGroups.values()){
      const {first}=g[0],id=newId();
      s.relations[id]={kind:"grace",main:time(measureIds[first.measure],first.onset),side:"before",members:g.map(x=>x.id),style:"unknown"};origin(id);
      for(const x of g)s.events[x.id].position={kind:"grace",group:id};
      issue("grace-anchor-unknown",first.path,"Legacy onset retained; main event not uniquely established",[id],first.measure,true);
    }
    const unique=migrateRelations({data,doc,report,newId,base,rows,parsed,issue,pending});
    const beamed=new Set(Object.values(s.relations).filter(r=>r.kind==="beam").flatMap(r=>r.members));
    for(const n of parsed)if(n?.event&&!beamed.has(n.event)&&(n.raw.beamMixed===true||
       ["accelerate","decelerate"].includes(n.raw.beamFan)||["left","right"].includes(n.raw.beamHookDirection)||
       obj(n.raw.beamHookLevels)&&Object.keys(n.raw.beamHookLevels).length)){
      pending(n.path,"Beam preferences have no active beam; retained in source",[n.event]);
    }
    // Practice annotations remain separate; no history is attached to new IDs.
    const annotation=(path,targets,payload)=>{
      const id=newId(),t=[...new Set(targets.filter(Boolean))];
      if(enc.encode(JSON.stringify(payload)).length>256*1024){
        report.practice.push({path,pending:pending(path,"Practice payload exceeds runtime budget",t)});return;
      }
      doc.practice.annotations[id]={targets:t,state:t.length?"active":"detached",payload};
      report.practice.push({path,id,state:doc.practice.annotations[id].state});
    };
    for(const row of rows)if(obj(data.events[row.index])&&own(data.events[row.index],"annotation"))
      annotation(base+"/events/"+row.index+"/annotation",[row.head],{kind:"legacy-note",originalNoteId:row.noteId,value:clone(data.events[row.index].annotation)});
    if(obj(data.measureNotes))for(const [n,text] of Object.entries(data.measureNotes))
      annotation(base+"/measureNotes/"+ptr(n),[measureIds[Number(n)]],{kind:"legacy-measure",originalMeasure:n,value:clone(text)});
    else if(own(data,"measureNotes"))pending(base+"/measureNotes","Invalid measure notes container");
    if(Array.isArray(data.performanceRanges))for(const [i,r] of data.performanceRanges.entries()){
      const a=obj(r)?unique.get(r.start)?.head:null,b=obj(r)?unique.get(r.end)?.head:null;
      annotation(base+"/performanceRanges/"+i,a&&b?[a,b]:[],{kind:"legacy-range",value:clone(r)});
    }else if(own(data,"performanceRanges"))pending(base+"/performanceRanges","Invalid practice ranges");
    if(Array.isArray(data.practiceSessions))for(const [i,r] of data.practiceSessions.entries()){
      const path=base+"/practiceSessions/"+i;
      const record={sourceAsset:report.sourceAsset,originalIndex:i,legacy:clone(r),linkedToV3:false};
      if(enc.encode(JSON.stringify(record)).length>2*1024*1024)report.practice.push({path,pending:pending(path,"Session exceeds runtime budget")});
      else{doc.practice.sessions.push(record);report.practice.push({path,session:doc.practice.sessions.length-1,state:"historical"});}
    }else if(own(data,"practiceSessions"))pending(base+"/practiceSessions","Invalid practice sessions");
    const isV2=inspected.kind==="v2"||inspected.innerKind==="v2";
    if(Array.isArray(data.reviewedMeasures)){
      const seen=new Set();
      for(const n of data.reviewedMeasures){
        const valid=isV2&&data.reviewedScope==="note-events"&&validMeasure(n)&&n<=measures&&!data.truncated&&!unlocatedRhythm&&!blockedMeasures.has(n)&&!seen.has(n);
        if(valid){doc.review.confirmations.push({measure:measureIds[n],scope:"rhythm",revision:0});seen.add(n);}
        report.confirmations.push({number:n,state:valid?"rhythm":"not-transferred"});
      }
    }
    report.currentMeasure=validMeasure(inspected.measure)&&inspected.measure<=measures?measureIds[inspected.measure]:measureIds[1];
    report.counts={sourceHeads:data.events.length,mappedHeads:rows.filter(r=>r.head).length,isolatedHeads:rows.filter(r=>!r.head).length,events:Object.keys(s.events).length,measures,relations:Object.keys(s.relations).length,pending:Object.keys(doc.pending).length};
    report.reportAsset=newId();
    await addAsset("other","application/json",enc.encode(JSON.stringify(report)),report.reportAsset);
    doc.extensions["xianjian.migration"]={version:1,requiredForEdit:false,payload:{sourceAsset:report.sourceAsset,reportAsset:report.reportAsset,sourceDigest:digest,migrationVersion:MIGRATION_VERSION}};
    const opened=openSnapshot(doc,schema);
    if(!opened.document)return {status:"blocked",diagnostics:opened.diagnostics,inspection:inspected,report,editable:false};
    return {status:"ready",document:opened.document,index:opened.index,report,assets,editable:false};
  }catch(e){return {status:"blocked",inspection:inspected,diagnostics:[{code:"migration-failed",path:base,message:String(e?.message??e)}],editable:false};}
}

// One-way read-only projection. Derive timing/pitch from V3 facts, never from
// the legacy raw attachment. Explicit non-V2 format blocks old editor import.
export function projectLegacyReadOnly(doc,report){
  const s=doc.score,index=buildReadIndex(doc),mapped=new Map(report.notes.filter(n=>n.head).map(n=>[n.head,n]));
  const entries=Object.entries(s.heads).sort(([a],[b])=>(mapped.get(a)?.index??Number.MAX_SAFE_INTEGER)-(mapped.get(b)?.index??Number.MAX_SAFE_INTEGER));
  const events=[],issues=[],byEvent=new Map();
  for(const [id,h] of entries){
    const e=s.events[h.event],pos=index.positionOf(h.event),d=index.durationOf(h.event),row=mapped.get(id);
    const voice=s.voices[e.voice],staff=s.staves[h.staff??e.staff],p=midi(h),name=spelling(h);
    if(!Number.isInteger(p)||p<0||p>127||name===null)issues.push({id,reason:"Pitch outside legacy display support"});
    if(!byEvent.has(h.event))byEvent.set(h.event,id);
    events.push({headId:id,eventId:h.event,noteId:row?.noteId??null,measure:index.measureOrdinal(pos.measure)+1,staff:staff.order,voice:voice.label,
      midi:Number.isInteger(p)&&p>=0&&p<=127?p:null,spelling:name,onset:pos.offset===null?null:numberOf(pos.offset),duration:d===null?null:numberOf(d),
      onsetFraction:pos.offset===null?null:fkey(pos.offset),durationFraction:d===null?null:fkey(d),grace:e.position.kind==="grace"});
  }
  const headers=[],beamLinks=[],notationSlurs=[],ties=[],projected=new Map(events.map(n=>[n.headId,n]));
  for(const [id,m] of Object.entries(s.marks)){
    const v=m.value;
    if(m.anchor.kind==="time"&&m.scope.kind==="staff"&&m.anchor.offset.num==="0"){
      const value=v.kind==="clef"&&v.octaves===0?v.sign+v.line:
        v.kind==="meter"&&v.groups.length===1?"M"+v.groups[0]+"/"+v.unit:
        v.kind==="key"&&v.alterations.every(x=>Math.abs(x.alter)<=2&&x.alter!==0)?v.alterations.map(x=>x.step.toLowerCase()+(x.alter>0?"#":"-").repeat(Math.abs(x.alter))).join(""):null;
      if(value!==null){headers.push({id,measure:index.measureOrdinal(m.anchor.measure)+1,staff:s.staves[m.scope.id].order,type:v.kind,value});continue;}
    }
    issues.push({id,reason:"Mark retained in V3; no legacy header projection"});
  }
  const headOf=a=>a.kind==="head"?a.id:a.kind==="event"?byEvent.get(a.id):null;
  for(const [id,r] of Object.entries(s.relations)){
    if(r.kind==="beam"){
      for(let i=0;i<r.levels.length;){
        const start=byEvent.get(r.members[i]);let j=i+1;
        while(j<r.members.length&&s.events[r.members[j]]?.kind==="rest")j++;
        const end=byEvent.get(r.members[j]);
        if(!start||!end){issues.push({id,reason:"Beam without two projected heads"});i++;continue;}
        const a=projected.get(start),b=projected.get(end),levels=r.levels[i];
        if(j>i+1){
          const restIds=r.members.slice(i+1,j),sameLevel=r.levels.slice(i,j).every(n=>n===levels);
          let cursor=add(index.positionOf(r.members[i]).offset,index.durationOf(r.members[i])),sum=ZERO,valid=sameLevel&&a.measure===b.measure&&a.staff===b.staff&&a.voice===b.voice;
          for(const rid of restIds){
            const p=index.positionOf(rid),d=index.durationOf(rid),e=s.events[rid];
            if(!d||p.measure!==index.positionOf(r.members[i]).measure||e.voice!==s.events[r.members[i]].voice||compare(p.offset,cursor)!==0){valid=false;break;}
            cursor=add(cursor,d);sum=add(sum,d);
          }
          if(valid&&compare(cursor,index.positionOf(r.members[j]).offset)===0)beamLinks.push({id,start,end,levels,kind:"rest",restDuration:numberOf(sum)});
          else issues.push({id,reason:"Explicit rest beam cannot be represented by the legacy renderer"});
        }else beamLinks.push({id,start,end,levels,...(a.staff!==b.staff?{kind:"crossStaff"}:{})});
        i=j;
      }
    }else if(r.kind==="slur"){
      const start=headOf(r.start),end=headOf(r.end);
      if(start&&end)notationSlurs.push({id,start,end});else issues.push({id,reason:"Slur has non-head anchor"});
    }else if(r.kind==="tie")ties.push({id,start:r.start.id,end:r.end.id});
    else if(r.kind!=="grace")issues.push({id,reason:"Relation retained in V3 but not projected"});
  }
  for(const [id,e] of Object.entries(s.events))if(e.kind==="rest")issues.push({id,reason:"Explicit rest retained in V3; old flat note view has no rest rows"});
  return {format:"xianjian-score-v3-readonly-projection",editable:false,measures:s.measureOrder.length,events,headers,beamLinks,notationSlurs,ties,
    relationIds:Object.keys(s.relations),reviewedMeasures:doc.review.confirmations.filter(c=>c.scope==="rhythm").map(c=>index.measureOrdinal(c.measure)+1),
    practice:{annotations:doc.practice.annotations,sessions:doc.practice.sessions},
    pending:Object.entries(doc.pending).map(([id,p])=>({id,reason:p.reason})),issues};
}
