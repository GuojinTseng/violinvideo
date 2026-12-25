// S3 development-only edit seam. All mutations are prepared against a
// verified immutable base, then submitted via the S2 repository CAS.
// This module is not served by the production editor.
import {idTables} from "../domain/references.js";
import {planHeadChange} from "./heads.js";
import {planRelationChange,planPitchDependencies} from "./relations.js";
import {planEventDeletion} from "./removal.js";
import {openSnapshot} from "../domain/document.js";
import {normalizeNotationCommand,isNotationCommand,planNotationChange} from "./notation.js";
import {normalizeVoiceCommand,isVoiceCommand,planVoiceChange} from "./voices.js";
import {normalizeHeaderCommand,isHeaderCommand,planHeaderChange} from "./headers.js";
import {normalizeMeasureCommand,isMeasureCommand,planMeasureChange} from "./measures.js";
import {planStructureChange} from "./structure.js";
import {planEventConversion,planEventInsertion} from "./events.js";
import {normalizedDuration,normalizedOffset,normalizeRhythmCommand,planRhythmChange} from "./rhythm.js";
import {normalizeReviewCommand,isReviewCommand,planReviewChange} from "./review.js";
const clone=x=>structuredClone(x);
const own=(o,k)=>Object.hasOwn(o,k);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const commandIdValid=id=>typeof id==="string"&&/^[A-Za-z0-9_.:-]{1,128}$/.test(id);
const blocked=message=>({status:"blocked",message});
const conflict=message=>({status:"conflict",message});
const stamp=x=>({revision:x.revision,digest:x.digest});
const sameBase=(a,b)=>a.revision===b.revision&&a.digest===b.digest;
const samePitch=(a,b)=>a.step===b.step&&a.octave===b.octave&&a.alter===b.alter;
const pc={C:0,D:2,E:4,F:5,G:7,A:9,B:11};
const midi=h=>(h.octave+1)*12+pc[h.step]+h.alter;
function freeze(x){if(x&&typeof x==="object"&&!Object.isFrozen(x)){Object.values(x).forEach(freeze);Object.freeze(x);}return x;}
function validPitch(p){
  return p&&typeof p==="object"&&same(Object.keys(p).sort(),["alter","octave","step"])&&
    typeof p.step==="string"&&own(pc,p.step)&&Number.isInteger(p.octave)&&Number.isInteger(p.alter)&&Math.abs(p.alter)<=2&&
    midi(p)>=0&&midi(p)<=127;
}
function normalizePitches(pitches,allowEmpty=false){
  if(!Array.isArray(pitches)||pitches.length>128||(!allowEmpty&&!pitches.length)||![...pitches].every(validPitch)||
      new Set(pitches.map(midi)).size!==pitches.length)return null;
  return pitches.map(({step,octave,alter})=>({step,octave,alter}));
}
function normalizeRequest(raw,history=false){
  if(!raw||typeof raw!=="object"||!commandIdValid(raw.commandId)||
    !Number.isSafeInteger(raw.expectedRevision)||raw.expectedRevision<0||
    typeof raw.expectedDigest!=="string"||!/^[0-9a-f]{64}$/.test(raw.expectedDigest))return null;
  const keys=history?["commandId","expectedDigest","expectedRevision"]:["command","commandId","expectedDigest","expectedRevision"];
  if(!same(Object.keys(raw).sort(),keys))return null;
  const base={commandId:raw.commandId,expectedRevision:raw.expectedRevision,expectedDigest:raw.expectedDigest};
  if(history)return base;
  const c=raw.command;
  if(c?.kind==="batch"&&same(Object.keys(c).sort(),["commands","kind"])&&Array.isArray(c.commands)&&c.commands.length>=2&&c.commands.length<=32){
    const commands=[];
    for(const command of c.commands){
      if(command?.kind!=="changePitch")return null;
      const normalized=normalizeRequest({...base,command});
      if(!normalized)return null;
      commands.push(normalized.command);
    }
    return {...base,command:{kind:"batch",commands}};
  }
  if(c?.kind==="changePitch"){
    if(!same(Object.keys(c).sort(),["headId","kind","pitch"])||typeof c.headId!=="string"||!validPitch(c.pitch))return null;
    const {step,octave,alter}=c.pitch;
    return {...base,command:{kind:c.kind,headId:c.headId,pitch:{step,octave,alter}}};
  }
  if(c?.kind==="addHead"){
    if(!same(Object.keys(c).sort(),["eventId","kind","pitch"])||typeof c.eventId!=="string"||!validPitch(c.pitch))return null;
    const {step,octave,alter}=c.pitch;
    return {...base,command:{kind:c.kind,eventId:c.eventId,pitch:{step,octave,alter}}};
  }
  if(c?.kind==="deleteHead"){
    if(!same(Object.keys(c).sort(),["headId","kind"])||typeof c.headId!=="string")return null;
    return {...base,command:{kind:c.kind,headId:c.headId}};
  }
  if(c?.kind==="deleteEvent"){
    if(!same(Object.keys(c).sort(),["eventId","kind"])||typeof c.eventId!=="string")return null;
    return {...base,command:{kind:c.kind,eventId:c.eventId}};
  }
  if(c?.kind==="convertToRest"){
    if(!same(Object.keys(c).sort(),["eventId","kind"])||typeof c.eventId!=="string")return null;
    return {...base,command:{kind:c.kind,eventId:c.eventId}};
  }
  if(c?.kind==="convertToNote"){
    if(!same(Object.keys(c).sort(),["eventId","kind","pitches"])||typeof c.eventId!=="string")return null;
    const pitches=normalizePitches(c.pitches);
    return pitches?{...base,command:{kind:c.kind,eventId:c.eventId,pitches}}:null;
  }
  if(c?.kind==="addEvent"){
    if(!same(Object.keys(c).sort(),["duration","eventKind","kind","measureId","offset","pitches","staffId","voiceId"])||
       !["noteGroup","rest"].includes(c.eventKind)||![c.measureId,c.staffId,c.voiceId].every(id=>typeof id==="string"))return null;
    const duration=normalizedDuration(c.duration),offset=normalizedOffset(c.offset),pitches=normalizePitches(c.pitches,c.eventKind==="rest");
    if(!duration||!offset||!pitches||(c.eventKind==="rest"&&pitches.length))return null;
    return {...base,command:{kind:c.kind,eventKind:c.eventKind,measureId:c.measureId,staffId:c.staffId,voiceId:c.voiceId,offset,duration,pitches}};
  }
  if(c?.kind==="unlinkRelation"&&same(Object.keys(c).sort(),["kind","relationId"])&&typeof c.relationId==="string")
    return {...base,command:{kind:c.kind,relationId:c.relationId}};
  if(c?.kind==="repairRelation"&&same(Object.keys(c).sort(),["endId","kind","relationId","startId"])&&[c.relationId,c.startId,c.endId].every(x=>typeof x==="string"))
    return {...base,command:{kind:c.kind,relationId:c.relationId,startId:c.startId,endId:c.endId}};
  if(c?.kind==="linkRelation"&&same(Object.keys(c).sort(),["endId","kind","relationKind","startId"])&&["tie","slur"].includes(c.relationKind)&&[c.startId,c.endId].every(x=>typeof x==="string"))
    return {...base,command:{kind:c.kind,relationKind:c.relationKind,startId:c.startId,endId:c.endId}};
  if(c?.kind==="copyEvents"&&same(Object.keys(c).sort(),["eventIds","kind","measureId","offset"])&&Array.isArray(c.eventIds)&&
    c.eventIds.length>=1&&c.eventIds.length<=128&&[...c.eventIds].every(id=>typeof id==="string")&&new Set(c.eventIds).size===c.eventIds.length&&typeof c.measureId==="string"){
    const offset=normalizedOffset(c.offset);
    if(offset)return {...base,command:{kind:c.kind,eventIds:c.eventIds,measureId:c.measureId,offset}};
  }
  if(c?.kind==="splitEvent"&&same(Object.keys(c).sort(),["eventId","firstDuration","kind","mode","secondDuration"])&&typeof c.eventId==="string"&&["sustain","reattack"].includes(c.mode)){
    const firstDuration=normalizedDuration(c.firstDuration),secondDuration=normalizedDuration(c.secondDuration);
    if(firstDuration&&secondDuration)return {...base,command:{kind:c.kind,eventId:c.eventId,firstDuration,secondDuration,mode:c.mode}};
  }
  if(c?.kind==="mergeEvents"&&same(Object.keys(c).sort(),["duration","firstId","kind","secondId"])&&[c.firstId,c.secondId].every(x=>typeof x==="string")){
    const duration=normalizedDuration(c.duration);
    if(duration)return {...base,command:{kind:c.kind,firstId:c.firstId,secondId:c.secondId,duration}};
  }
  const command=normalizeMeasureCommand(c)??normalizeHeaderCommand(c)??normalizeVoiceCommand(c)??normalizeNotationCommand(c)??normalizeRhythmCommand(c)??normalizeReviewCommand(c);
  return command?{...base,command}:null;
}
// Only the explicit domain commands above may generate these typed changes.
function tableFor(doc,kind){
  switch(kind){
    case "voice":return doc.score.voices;
    case "measure":return doc.score.measures;
    case "head":return doc.score.heads;
    case "event":return doc.score.events;
    case "relation":return doc.score.relations;
    case "mark":return doc.score.marks;
    case "pending":return doc.pending;
    case "annotation":return doc.practice.annotations;
    case "issue":return doc.review.issues;
    default:return null;
  }
}
const idsOf=doc=>new Set(idTables(doc).flatMap(([,table])=>Object.keys(table)));
function applyChanges(doc,changes,{nextId=doc.identity.nextId,history=false}={}){
  const next=clone(doc);next.revision++;
  // Absence is explicit; an ID may move from a score table into pending
  // without becoming retired. Check identity only after all typed changes.
  for(const c of changes){
    if(c.kind==="measureOrder"){
      if(c.id!=="measureOrder"||!Array.isArray(c.before)||!Array.isArray(c.after)||!same(next.score.measureOrder,c.before))return null;
      next.score.measureOrder=clone(c.after);continue;
    }
    if(c.kind==="confirmations"){
      if(c.id!=="confirmations"||!Array.isArray(c.before)||!Array.isArray(c.after)||!same(next.review.confirmations,c.before))return null;
      next.review.confirmations=clone(c.after);continue;
    }
    const table=tableFor(next,c.kind);
    if(!table||!same(own(table,c.id)?table[c.id]:null,c.before))return null;
    if(c.after===null)delete table[c.id];
    else table[c.id]=clone(c.after);
    if(own(next.provenance,c.id))next.provenance[c.id]={...next.provenance[c.id],lastEdit:next.revision};
    else if((["head","relation","event","mark","measure","voice"].includes(c.kind))&&c.before===null&&c.after!==null&&!history)
      next.provenance[c.id]={origin:"manual",lastEdit:next.revision};
  }
  const before=idsOf(doc),after=idsOf(next),retired=new Set(doc.identity.retiredIds);
  for(const id of before)if(!after.has(id))retired.add(id);
  for(const id of after)if(retired.has(id)){
    if(!history)return null;
    retired.delete(id);
  }
  next.identity.retiredIds=[...retired];
  next.identity.nextId=Math.max(doc.identity.nextId,nextId);
  return next;
}
function finishChange(base,plan,schema){
  if(plan.status!=="planned")return plan;
  const next=applyChanges(base.document,plan.changes,{nextId:plan.nextId});
  if(!next)return blocked("Prepared change does not match base");
  const confirmationPositions=next.review.confirmations.flatMap((c,i)=>plan.affectedMeasures.includes(c.measure)?[i]:[]);
  const invalidated=next.review.confirmations.filter(c=>plan.affectedMeasures.includes(c.measure));
  next.review.confirmations=next.review.confirmations.filter(c=>!plan.affectedMeasures.includes(c.measure));
  const v=openSnapshot(next,schema);
  if(!v.document)return {...blocked("Proposed snapshot failed validation"),diagnostics:v.diagnostics};
  return {...plan,status:"prepared",document:v.document,invalidatedConfirmations:invalidated,confirmationPositions};
}
function makePitchEdit(base,command,schema){
  const {document:doc,index}=base;
  if(!command||command.kind!=="changePitch"||!same(Object.keys(command).sort(),["headId","kind","pitch"]))return blocked("Only the isolated changePitch command is implemented");
  const id=command.headId,p=command.pitch;
  if(typeof id!=="string"||!own(doc.score.heads,id)||!validPitch(p))return blocked("Invalid target or pitch");
  const old=doc.score.heads[id];
  if(samePitch(old,p))return {status:"unchanged"};
  const tied=index.relationsFor(id).filter(r=>doc.score.relations[r].kind==="tie");
  const position=index.positionOf(old.event);
  if(!position?.measure)return blocked("Target has no verified measure");
  const siblings=index.headsFor(old.event).filter(h=>h!==id);
  if(siblings.some(h=>midi(doc.score.heads[h])===midi(p)))return blocked("Duplicate pitch in the same rhythmic event");
  const plan=planPitchDependencies(base,tied);
  if(plan.status!=="planned")return plan;
  plan.changes.unshift({id,kind:"head",before:old,after:{...old,...p,accidentalOrigin:"manual"}});
  plan.affectedMeasures=[...new Set([position.measure,...plan.affectedMeasures])];
  return finishChange(base,plan,schema);
}

// Independent, disjoint event pitch changes share one revision and undo.
// Same-event edits and ties need explicit compound dependency planning later.
function makeBatchEdit(base,command,schema){
  const changes=[],affected=new Set(),events=new Set();
  for(const c of command.commands){
    const h=base.document.score.heads[c.headId];
    if(!h||events.has(h.event)||base.index.relationsFor(c.headId).some(id=>base.document.score.relations[id].kind==="tie"))
      return blocked("Batch requires distinct independent untied note groups");
    events.add(h.event);
    const p=makePitchEdit(base,c,schema);
    if(p.status!=="prepared")return p.status==="unchanged"?blocked("Batch contains unchanged pitch"):p;
    changes.push(...p.changes);p.affectedMeasures.forEach(m=>affected.add(m));
  }
  return finishChange(base,{status:"planned",changes,affectedMeasures:[...affected],relationIds:[],warnings:[]},schema);
}
const recordOf=view=>({changes:view.changes,affectedMeasures:view.affectedMeasures,
  invalidatedConfirmations:view.invalidatedConfirmations,confirmationPositions:view.confirmationPositions,...(view.sourceMap?{sourceMap:view.sourceMap}:{})});
const selectionOf=changes=>{
  const c=changes.find(c=>["head","event","relation","measure","voice"].includes(c.kind));
  return c?{before:c.before===null?null:c.id,after:c.after===null?null:c.id}:{before:null,after:null};
};
function historyDocument(doc,record,operation){
  const changes=record.changes.map(change=>({id:change.id,kind:change.kind,
    before:operation==="undo"?change.after:change.before,
    after:operation==="undo"?change.before:change.after}));
  const next=applyChanges(doc,changes,{history:true});
  if(!next)return null;
  next.review.confirmations=next.review.confirmations.filter(c=>!record.affectedMeasures.includes(c.measure));
  if(operation==="undo")for(const [i,c] of record.invalidatedConfirmations.entries())
    next.review.confirmations.splice(record.confirmationPositions[i],0,clone(c));
  return {next,changes};
}
// Replay journals chronologically against verified immutable snapshots.
// Each entry is checked against the exact recorded parent and result.
// A legacy/non-journal revision is an explicit history boundary.
export async function restoreHistory(repository,initial,docId){
  const chain=[],receipts=new Map(),undoStack=[],redoStack=[];
  let cursor=initial,selection=null;
  while(cursor.journal!==null){
    if(cursor.parentRevision===null||cursor.parentRevision!==cursor.revision-1)throw Error("Edit journal has no verified parent");
    const parent=await repository.loadRevision(docId,cursor.parentRevision);
    if(parent.status!=="ready"||parent.digest!==cursor.parentDigest)throw Error("Edit history parent unavailable or corrupt");
    chain.push({cursor,parent});cursor=parent;
  }
  for(const {cursor:rev,parent} of chain.reverse()){
    const j=rev.journal,op=j.operation,req=normalizeRequest(j.request,op!=="edit");
    if(j.version!==1||!["edit","undo","redo"].includes(op)||!req||!same(req,j.request)||
       req.commandId!==rev.commandId||req.expectedRevision!==parent.revision||req.expectedDigest!==parent.digest||receipts.has(req.commandId))
      throw Error("Invalid edit history intent");
    let record,next;
    if(op==="edit"){
      record=j.record;
      if(!record||!Array.isArray(record.changes)||!Array.isArray(record.affectedMeasures)||
        !Array.isArray(record.invalidatedConfirmations)||!Array.isArray(record.confirmationPositions))
        throw Error("Invalid edit history record");
      next=applyChanges(parent.document,record.changes,{nextId:rev.document.identity.nextId});
      if(!next)throw Error("Edit history change mismatch");
      const affected=record.affectedMeasures,positions=next.review.confirmations.flatMap((c,i)=>affected.includes(c.measure)?[i]:[]);
      if(!same(positions,record.confirmationPositions)||!same(next.review.confirmations.filter(c=>affected.includes(c.measure)),record.invalidatedConfirmations))
        throw Error("Edit history confirmation mismatch");
      next.review.confirmations=next.review.confirmations.filter(c=>!affected.includes(c.measure));
      if(!same(j.selection,selectionOf(record.changes)))throw Error("Edit history selection mismatch");
      undoStack.push({commandId:req.commandId,record,selection:j.selection});redoStack.length=0;
      selection=j.selection.after;
    }else{
      const from=op==="undo"?undoStack:redoStack,to=op==="undo"?redoStack:undoStack,entry=from.at(-1);
      if(!entry||j.targetCommandId!==entry.commandId)throw Error("Edit history branch mismatch");
      const restored=historyDocument(parent.document,entry.record,op);
      if(!restored)throw Error("Edit history inverse mismatch");
      next=restored.next;to.push(from.pop());selection=op==="undo"?entry.selection.before:entry.selection.after;
    }
    if(!same(next,rev.document))throw Error("Edit history replay differs from committed snapshot");
    const receipt=freeze({docId,revision:rev.revision,expectedRevision:parent.revision,expectedDigest:parent.digest,
      commandId:req.commandId,digest:rev.digest,journalDigest:rev.journalDigest});
    receipts.set(req.commandId,{receipt,operation:op,request:req});
  }
  return {receipts,undoStack,redoStack,selection};
}

// A session owns one prepared intent. Each journal is published atomically
// in the same snapshot/receipt transaction; no second storage path.
export async function openEditSession(repository,schema,docId){
  const initial=await repository.openLatest(docId);
  if(initial.status!=="ready"||initial.compatibility.editBlockers.length)throw Error("Open a verified editable test snapshot first");
  let head=stamp(initial),pending=null,queue=Promise.resolve();
  const restored=await restoreHistory(repository,initial,docId);
  const {receipts,undoStack,redoStack}=restored;let selection=restored.selection;
  const run=work=>{
    const result=queue.then(work);
    queue=result.catch(()=>{});return result;
  };
  const current=async()=>{
    const now=await repository.openLatest(docId);
    if(now.status!=="ready"||now.compatibility.editBlockers.length)return blocked("Current version is not verified for edits");
    if(!sameBase(head,now))return conflict("Current version changed; reopen an isolated edit session");
    return now;
  };
  function prepare(intent){
    // Detach the arguments before they wait in the serial session queue.
    let request;
    try{request=normalizeRequest(clone(intent));}catch{return Promise.resolve(blocked("Invalid command"));}
    return run(async()=>{
      if(!request)return blocked("Invalid command or base version");
      const id=request.commandId;
      if(receipts.has(id))return conflict("Command ID already committed");
      if(pending)return same(pending.request,request)?pending.view:conflict("Finish or cancel the prepared command first");
      const base=await current();
      if(base.status!=="ready")return base;
      if(request.expectedRevision!==base.revision||request.expectedDigest!==base.digest)return conflict("Preview base version expired");
      const kind=request.command.kind;
      const proposed=kind==="batch"?makeBatchEdit(base,request.command,schema):kind==="changePitch"?makePitchEdit(base,request.command,schema):
        finishChange(base,kind==="addHead"||kind==="deleteHead"?planHeadChange(base,request.command,midi):kind==="deleteEvent"?planEventDeletion(base,request.command.eventId):
          kind==="convertToRest"||kind==="convertToNote"?planEventConversion(base,request.command):
          isMeasureCommand(request.command)?planMeasureChange(base,request.command):isHeaderCommand(request.command)?planHeaderChange(base,request.command):isVoiceCommand(request.command)?planVoiceChange(base,request.command):isNotationCommand(request.command)?planNotationChange(base,request.command):isReviewCommand(request.command)?planReviewChange(base,request.command):kind==="addEvent"?planEventInsertion(base,request.command):["copyEvents","splitEvent","mergeEvents"].includes(kind)?planStructureChange(base,request.command):["linkRelation","unlinkRelation","repairRelation"].includes(kind)?planRelationChange(base,request.command):planRhythmChange(base,request.command),schema);
      if(proposed.status!=="prepared")return proposed;
      const view=freeze({...proposed,commandId:id,base:stamp(base)});
      pending={request,view,attempted:false,operation:"edit",journal:freeze({version:1,operation:"edit",request,record:recordOf(view),selection:selectionOf(view.changes)})};
      return view;
    });
  }
  function preview(id){return run(()=>pending?.request.commandId===id?pending.view:blocked("No matching prepared command"));}
  function cancel(id){return run(()=>{
    if(pending?.request.commandId!==id)return blocked("No matching prepared command");
    if(pending.attempted)return blocked("A save was attempted; preserve the staged draft for retry or recovery");
    pending=null;return {status:"cancelled"};
  });}
  async function savePending(id){
    if(receipts.has(id))return {status:"already-committed",receipt:receipts.get(id).receipt};
    if(pending?.request.commandId!==id)return blocked("No matching prepared command");
    const entry=pending;
    if(!entry.attempted){
      const live=await current();
      if(live.status!=="ready")return live;
    }
    entry.attempted=true;
    const {view}=entry;
    const staged=await repository.stageSnapshot(view.document,new Map(),{
      expectedRevision:view.base.revision,expectedDigest:view.base.digest,commandId:id,journal:entry.journal});
    if(staged.status!=="staged"&&staged.status!=="already-committed")return staged;
    const result=staged.status==="already-committed"?staged:await repository.publishStage(docId,id);
    if(result.status!=="committed"&&result.status!=="already-committed")return result;
    // A repository receipt is returned only after the transaction completes.
    const receipt=freeze(clone(result.receipt));
    receipts.set(id,{receipt,operation:entry.operation,request:entry.request});
    head=stamp(receipt);
    if(entry.operation==="edit"){
      undoStack.push({commandId:id,record:entry.journal.record,selection:entry.journal.selection});
      redoStack.length=0;selection=entry.journal.selection.after;
    }else if(entry.operation==="undo"){
      const moved=undoStack.pop();redoStack.push(moved);selection=moved.selection.before;
    }else if(entry.operation==="redo"){
      const moved=redoStack.pop();undoStack.push(moved);selection=moved.selection.after;
    }
    pending=null;
    return {status:result.status,receipt};
  }
  function commit(id){return run(()=>savePending(id));}
  function historyAction(operation,intent){
    let request;
    try{request=normalizeRequest(clone(intent),true);}catch{return Promise.resolve(blocked("Invalid history request"));}
    return run(async()=>{
      if(!request)return blocked("Invalid history request");
      const id=request.commandId;
      if(receipts.has(id)){
        const done=receipts.get(id);
        return done.operation===operation&&same(done.request,request)?
          {status:"already-committed",receipt:done.receipt}:conflict("Command ID already used for a different action");
      }
      if(pending){
        if(pending.operation===operation&&same(pending.request,request))return savePending(id);
        return conflict("Finish or cancel the prepared command first");
      }
      const stack=operation==="undo"?undoStack:redoStack;
      const entry=stack.at(-1);
      if(!entry)return blocked("No "+operation+" history in this test session");
      const {record}=entry;
      const base=await current();
      if(base.status!=="ready")return base;
      if(request.expectedRevision!==base.revision||request.expectedDigest!==base.digest)return conflict("History base version expired");
      const restored=historyDocument(base.document,record,operation);
      if(!restored)return conflict("History content no longer matches");
      const {next,changes}=restored;
      const v=openSnapshot(next,schema);
      if(!v.document)return {...blocked("History snapshot failed validation"),diagnostics:v.diagnostics};
      const view=freeze({status:"prepared",commandId:id,base:stamp(base),document:v.document,changes,
        affectedMeasures:record.affectedMeasures,
        invalidatedConfirmations:operation==="redo"?record.invalidatedConfirmations:[],relationIds:[]});
      pending={request,view,attempted:false,operation,journal:freeze({version:1,operation,request,targetCommandId:entry.commandId})};
      return savePending(id);
    });
  }
  return Object.freeze({prepare,preview,cancel,commit,historyInfo:()=>({undo:undoStack.length,redo:redoStack.length,selection}),
    undo:intent=>historyAction("undo",intent),redo:intent=>historyAction("redo",intent)});
}
