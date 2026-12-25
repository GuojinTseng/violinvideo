import {openSnapshot} from "../domain/document.js";
import {base64,decode,digest,verifyAssets,checkMigration,exportProjectPackage,restoreProjectPackage} from "../adapters/project-package.js";
import {restoreHistory} from "../commands/session.js";
import {openIndexedDb,STORE_NAMES} from "./indexed-db.js";

const enc=new TextEncoder(),MAX_BYTES=64*1024*1024,MAX_JOURNAL_BYTES=8*1024*1024;
const key=(docId,commandId)=>[docId,commandId];
const versionKey=(docId,revision)=>[docId,revision];
const own=(o,k)=>Object.hasOwn(o,k);
const validCommand=id=>typeof id==="string"&&/^[A-Za-z0-9_.:-]{1,128}$/.test(id);
const bytesEqual=(a,b)=>{
  if(!(a instanceof Uint8Array)||!(b instanceof Uint8Array)||a.length!==b.length)return false;
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
  return true;
};
class Conflict extends Error {constructor(message){super(message);this.name="Conflict";}}
const failure=e=>({status:e?.name==="Conflict"?"conflict":"blocked",message:String(e?.message??e),editable:false});
const refList=doc=>Object.entries(doc.assets).filter(([,a])=>a.availability==="available").map(([id,a])=>({id,sha256:a.sha256,bytes:a.bytes}));
const sameIntent=(a,b)=>a&&a.docId===b.docId&&a.revision===b.revision&&a.expectedRevision===b.expectedRevision&&a.expectedDigest===b.expectedDigest&&a.digest===b.digest&&a.commandId===b.commandId&&(a.journalDigest??null)===(b.journalDigest??null);
const sameStage=(a,b)=>sameIntent(a,b)&&a.text===b.text&&a.journalText===b.journalText&&JSON.stringify(a.refs)===JSON.stringify(b.refs);
const validDigest=d=>typeof d==="string"&&/^[0-9a-f]{64}$/.test(d);
const currentMatches=(head,expected,digest)=>expected===null?head===undefined:head?.revision===expected&&head.digest===digest;
function assertIntent(doc,expectedRevision,expectedDigest,commandId){
  if(!validCommand(commandId)||!(expectedRevision===null||Number.isSafeInteger(expectedRevision)&&expectedRevision>=0))throw Error("Invalid version or command ID");
  if(expectedRevision===null){
    if(expectedDigest!==null)throw Error("New import must not have a base digest");
    // A restored backup may start at a nonzero revision; its history is
    // not invented. Later commits must strictly advance by one.
    if(!Number.isSafeInteger(doc.revision)||doc.revision<0)throw Error("Invalid snapshot revision");
  }else if(doc.revision!==expectedRevision+1||!validDigest(expectedDigest))throw Error("Snapshot revision must be base revision + 1, with verified base digest");
}
function assertHead(head,docId){
  if(!head||head.docId!==docId||!Number.isSafeInteger(head.revision)||head.revision<0||
    !validDigest(head.digest)||
    !(head.previousRevision===null||Number.isSafeInteger(head.previousRevision)&&head.previousRevision>=0&&head.previousRevision<head.revision)||
    (head.previousRevision===null?head.previousDigest!==null:!validDigest(head.previousDigest)))
    throw Error("Invalid document head");
}
async function verifyReceipt(tx,receipt,docId,commandId){
  if(receipt.docId!==docId||receipt.commandId!==commandId||!Number.isSafeInteger(receipt.revision)||receipt.revision<0||!validDigest(receipt.digest))throw Error("Commit receipt is invalid");
  const record=await tx.get("snapshots",versionKey(docId,receipt.revision));
  if(!record||record.docId!==docId||record.revision!==receipt.revision||record.digest!==receipt.digest||(record.journalDigest??null)!==(receipt.journalDigest??null))throw Error("Commit receipt snapshot unavailable");
  return receipt;
}
async function assertJournalReceipt(tx,record){
  const receipt=await tx.get("commits",key(record.docId,record.commandId));
  if((record.journalDigest!==undefined||receipt?.journalDigest!==undefined)&&
     (!receipt||!sameIntent(receipt,record)))throw Error("Edit journal receipt mismatch");
}
async function readStoredAssets(tx,refs){
  const blobs=new Map();
  for(const ref of refs)if(!blobs.has(ref.sha256)){
    const b=await tx.get("assets",ref.sha256);
    if(b===undefined)throw Error("Required attachment missing: "+ref.id);
    blobs.set(ref.sha256,b);
  }
  return blobs;
}
function assetsFromRefs(refs,blobs){
  const assets=new Map();
  for(const r of refs){
    const b=blobs.get(r.sha256);
    if(!(b instanceof Uint8Array)||b.length!==r.bytes)throw Error("Attachment missing or wrong size: "+r.id);
    assets.set(r.id,b);
  }
  return assets;
}
async function verifyRecord(record,blobs,schema){
  if(!record||typeof record.text!=="string"||record.text.length>MAX_BYTES)throw Error("Snapshot record missing or invalid");
  if(await digest(enc.encode(record.text))!==record.digest)throw Error("Snapshot digest mismatch");
  let journal=null;
  if(record.journalText!==undefined||record.journalDigest!==undefined){
    if(typeof record.journalText!=="string"||enc.encode(record.journalText).length>MAX_JOURNAL_BYTES||
       !validDigest(record.journalDigest)||await digest(enc.encode(record.journalText))!==record.journalDigest)
      throw Error("Edit journal digest mismatch");
    journal=JSON.parse(record.journalText);
    if(!journal||typeof journal!=="object"||Array.isArray(journal))throw Error("Invalid edit journal");
  }
  const opened=openSnapshot(JSON.parse(record.text),schema);
  if(!opened.document)throw Error("Snapshot validation failed: "+(opened.diagnostics[0]?.code??"unknown"));
  if(opened.document.id!==record.docId||opened.document.revision!==record.revision)throw Error("Snapshot identity mismatch");
  assertIntent(opened.document,record.expectedRevision,record.expectedDigest,record.commandId);
  const refs=refList(opened.document);
  if(JSON.stringify(refs)!==JSON.stringify(record.refs))throw Error("Attachment manifest mismatch");
  const assets=assetsFromRefs(refs,blobs);
  const missing=await verifyAssets(opened.document,assets),report=checkMigration(opened.document,assets);
  return {document:opened.document,index:opened.index,assets,missing,report,compatibility:opened.compatibility,journal,journalDigest:record.journalDigest??null,commandId:record.commandId};
}

/**
 * Storage orchestration. The adapter is a serializable multi-store transaction
 * interface. All score mutations remain outside this layer. This S2 API is
 * not connected to the existing editor or localStorage.
 */
export function createRepository(adapter,schema){
  const all=STORE_NAMES;
  async function requireVerifiedBase(docId,expectedRevision,expectedDigest){
    if(expectedRevision===null)return;
    const current=await openLatest(docId);
    if(current.status==="missing"||(current.status==="ready"&&(current.revision!==expectedRevision||current.digest!==expectedDigest)))
      throw new Conflict("Base version changed; reload or save a separate copy");
    if(current.status!=="ready")throw Error("Current base is not verified; recover before creating revisions");
    if(current.compatibility.editBlockers.length)throw Error("Unknown required extensions in the base prevent new revisions");
  }
  async function stageSnapshot(document,suppliedAssets,{expectedRevision=null,expectedDigest=null,commandId,journal=null}={}){
    try{
      const opened=openSnapshot(document,schema);
      if(!opened.document)throw Error("Invalid snapshot");
      const doc=opened.document;
      assertIntent(doc,expectedRevision,expectedDigest,commandId);
      if(opened.compatibility.editBlockers.length&&expectedRevision!==null)throw Error("Unknown required extensions prevent new revisions");
      if(!(suppliedAssets instanceof Map))throw Error("Attachment map required");
      const refs=refList(doc),provided=new Map(),providedByHash=new Map();
      let total=0;
      for(const [id,b] of suppliedAssets){
        if(!own(doc.assets,id)||doc.assets[id].availability!=="available"||!(b instanceof Uint8Array))throw Error("Unknown or invalid supplied attachment: "+id);
        total+=b.length;if(total>MAX_BYTES)throw Error("Attachment budget exceeded");
        const copy=new Uint8Array(b),sha=doc.assets[id].sha256;
        if(providedByHash.has(sha)&&!bytesEqual(providedByHash.get(sha),copy))throw Error("Inconsistent supplied bytes for digest");
        provided.set(id,copy);providedByHash.set(sha,copy);
      }
      const text=JSON.stringify(doc);
      if(enc.encode(text).length>MAX_BYTES)throw Error("Snapshot size budget exceeded");
      const rec={docId:doc.id,revision:doc.revision,expectedRevision,expectedDigest,commandId,
        digest:await digest(enc.encode(text)),text,refs};
      if(journal!==null){
        if(expectedRevision===null||typeof journal!=="object"||Array.isArray(journal))throw Error("Edit journal requires a committed base");
        const journalText=JSON.stringify(journal);
        if(enc.encode(journalText).length>MAX_JOURNAL_BYTES)throw Error("Edit journal size budget exceeded");
        rec.journalText=journalText;rec.journalDigest=await digest(enc.encode(journalText));
      }
      const k=key(doc.id,commandId);
      if(expectedRevision!==null){
        const priorReceipt=await adapter.run(["commits"],"readonly",tx=>tx.get("commits",k));
        if(!priorReceipt){
          try{await requireVerifiedBase(doc.id,expectedRevision,expectedDigest);}
          catch(e){
            // A concurrent retry may have committed our exact intent while
            // the base check ran. The write transaction still checks it.
            const concurrent=await adapter.run(["commits"],"readonly",tx=>tx.get("commits",k));
            if(!sameIntent(concurrent,rec))throw e;
          }
        }
      }
      // Preflight: collect immutable existing content for omitted assets.
      const stored=await adapter.run(["assets"],"readonly",async tx=>{
        const m=new Map();
        for(const r of refs)if(!providedByHash.has(r.sha256)&&!m.has(r.sha256))m.set(r.sha256,await tx.get("assets",r.sha256));
        return m;
      });
      const verified=new Map();
      for(const r of refs){
        const b=provided.get(r.id)??providedByHash.get(r.sha256)??stored.get(r.sha256);
        if(!(b instanceof Uint8Array)||b.length!==r.bytes)throw Error("Missing required attachment: "+r.id);
        // A digest collision or an inconsistent manifest never silently wins.
        if(verified.has(r.sha256)&&!bytesEqual(verified.get(r.sha256),b))throw Error("Inconsistent content for attachment digest");
        verified.set(r.sha256,b);
      }
      const logicalAssets=assetsFromRefs(refs,verified);
      await verifyAssets(doc,logicalAssets);checkMigration(doc,logicalAssets);
      return await adapter.run(all,"readwrite",async tx=>{
        const head=await tx.get("heads",doc.id);
        if(head!==undefined)assertHead(head,doc.id);
        const receipt=await tx.get("commits",k);
        if(receipt){
          if(!sameIntent(receipt,rec))throw new Conflict("Command ID already used for different content");
          return {status:"already-committed",receipt:await verifyReceipt(tx,receipt,doc.id,commandId),editable:false};
        }
        if(expectedRevision===null&&head?.revision===doc.revision&&head.digest===rec.digest){
          const saved=await tx.get("snapshots",versionKey(doc.id,doc.revision));
          if(!saved||saved.text!==rec.text||JSON.stringify(saved.refs)!==JSON.stringify(refs))throw Error("Existing snapshot does not match head");
          for(const [sha,b] of verified){if(!bytesEqual(await tx.get("assets",sha),b))throw Error("Existing attachment corrupt: "+sha);}
          return {status:"already-present",docId:doc.id,revision:doc.revision,editable:false};
        }
        if(!currentMatches(head,expectedRevision,expectedDigest))throw new Conflict("Base version changed; reload or save a separate copy");
        const prior=await tx.get("stages",k);
        if(prior&&!sameStage(prior,rec))throw new Conflict("Command ID already staged for different content");
        for(const [sha,b] of verified){
          const existing=await tx.get("assets",sha);
          if(existing===undefined)await tx.add("assets",sha,b);
          else if(!bytesEqual(existing,b))throw Error("Stored attachment corrupt: "+sha);
        }
        if(!prior)await tx.add("stages",k,rec);
        return {status:"staged",docId:doc.id,commandId,revision:doc.revision,editable:false};
      });
    }catch(e){return failure(e);}
  }

  async function publishStage(docId,commandId){
    try{
      if(!validCommand(commandId))throw Error("Invalid command ID");
      const k=key(docId,commandId);
      const pre=await adapter.run(["stages","commits","assets","snapshots"],"readonly",async tx=>{
        const receipt=await tx.get("commits",k);
        if(receipt)return {receipt:await verifyReceipt(tx,receipt,docId,commandId)};
        const stage=await tx.get("stages",k);
        if(!stage)throw Error("Stage unavailable");
        return {stage,blobs:await readStoredAssets(tx,stage.refs)};
      });
      if(pre.receipt)return {status:"already-committed",receipt:pre.receipt,editable:false};
      const rec=pre.stage;
      if(rec.docId!==docId||rec.commandId!==commandId)throw Error("Stage identity mismatch");
      const validated=await verifyRecord(rec,pre.blobs,schema);
      assertIntent(validated.document,rec.expectedRevision,rec.expectedDigest,rec.commandId);
      if(validated.compatibility.editBlockers.length&&rec.expectedRevision!==null)throw Error("Unknown required extensions prevent new revisions");
      try{await requireVerifiedBase(docId,rec.expectedRevision,rec.expectedDigest);}
      catch(e){
        const concurrent=await adapter.run(["commits","snapshots"],"readonly",async tx=>{
          const receipt=await tx.get("commits",k);
          return sameIntent(receipt,rec)?verifyReceipt(tx,receipt,docId,commandId):null;
        });
        if(!concurrent)throw e;
        return {status:"already-committed",receipt:concurrent,editable:false};
      }
      return await adapter.run(all,"readwrite",async tx=>{
        const receipt=await tx.get("commits",k);
        if(receipt){
          if(!sameIntent(receipt,rec))throw new Conflict("Command ID conflict");
          return {status:"already-committed",receipt:await verifyReceipt(tx,receipt,docId,commandId),editable:false};
        }
        const live=await tx.get("stages",k);
        if(!sameStage(live,rec))throw new Conflict("Stage changed since verification");
        const head=await tx.get("heads",docId);
        if(head!==undefined)assertHead(head,docId);
        if(rec.expectedRevision===null&&head?.revision===rec.revision&&head.digest===rec.digest){
          const saved=await tx.get("snapshots",versionKey(docId,rec.revision));
          if(!saved||saved.text!==rec.text||JSON.stringify(saved.refs)!==JSON.stringify(rec.refs))throw Error("Existing snapshot corrupt");
          for(const [sha,b] of pre.blobs)if(!bytesEqual(await tx.get("assets",sha),b))throw Error("Attachment changed after verification");
          const alias={docId,revision:rec.revision,expectedRevision:null,expectedDigest:null,commandId,digest:rec.digest,alreadyPresent:true};
          await tx.add("commits",k,alias);
          await tx.delete("stages",k);
          return {status:"already-present",docId,revision:rec.revision,receipt:alias,editable:false};
        }
        if(!currentMatches(head,rec.expectedRevision,rec.expectedDigest))throw new Conflict("Base version changed; staged draft retained");
        // Re-read bytes under the same transaction as the head CAS. Hashing
        // happened outside; immutable content must match the verified copy.
        for(const [sha,b] of pre.blobs)if(!bytesEqual(await tx.get("assets",sha),b))throw Error("Attachment changed after verification");
        const vkey=versionKey(docId,rec.revision);
        if(await tx.get("snapshots",vkey)!==undefined)throw new Conflict("Revision already exists");
        const committed={docId,revision:rec.revision,expectedRevision:rec.expectedRevision,expectedDigest:rec.expectedDigest,commandId,digest:rec.digest,...(rec.journalDigest?{journalDigest:rec.journalDigest}:{})};
        await tx.add("snapshots",vkey,rec);
        await tx.add("commits",k,committed);
        await tx.put("heads",docId,{docId,revision:rec.revision,digest:rec.digest,previousRevision:rec.expectedRevision,previousDigest:rec.expectedDigest});
        await tx.delete("stages",k);
        return {status:"committed",receipt:committed,editable:false};
      });
    }catch(e){return failure(e);}
  }

  async function loadRevision(docId,revision){
    try{
      const value=await adapter.run(["snapshots","assets","commits"],"readonly",async tx=>{
        const record=await tx.get("snapshots",versionKey(docId,revision));
        if(!record||record.docId!==docId||record.revision!==revision)throw Error("Requested snapshot missing");
        await assertJournalReceipt(tx,record);
        return {record,blobs:await readStoredAssets(tx,record.refs)};
      });
      const v=await verifyRecord(value.record,value.blobs,schema);
      return {status:"ready",...v,revision,parentRevision:value.record.expectedRevision,parentDigest:value.record.expectedDigest,digest:value.record.digest,editable:false};
    }catch(e){return failure(e);}
  }
  async function openLatest(docId){
    try{
      // The latest pointer and referenced record are read in one transaction.
      const v=await adapter.run(["heads","snapshots","assets","commits"],"readonly",async tx=>{
        const head=await tx.get("heads",docId);
        if(head===undefined)return {missing:true};
        assertHead(head,docId);
        try{
          const record=await tx.get("snapshots",versionKey(docId,head.revision));
          if(!record||record.digest!==head.digest||record.revision!==head.revision||record.docId!==docId||record.expectedRevision!==head.previousRevision||record.expectedDigest!==head.previousDigest)throw Error("Current snapshot pointer mismatch");
          await assertJournalReceipt(tx,record);
          return {head,record,blobs:await readStoredAssets(tx,record.refs)};
        }catch(e){return {head,error:String(e?.message??e)};}
      });
      if(v.missing)return {status:"missing",editable:false};
      let error=v.error;
      if(!error){
        try{return {status:"ready",...(await verifyRecord(v.record,v.blobs,schema)),revision:v.head.revision,digest:v.head.digest,parentRevision:v.head.previousRevision,parentDigest:v.head.previousDigest,editable:false};}
        catch(e){error=String(e?.message??e);}
      }
      // Never rewrite a corrupt head. Expose the last verifiable predecessor
      // as a read-only recovery copy, with the original failure visible.
      let previous=v.head.previousRevision,expected=v.head.previousDigest,attempts=0;
      while(previous!==null&&attempts++<100){
        const recovered=await loadRevision(docId,previous);
        if(recovered.status==="ready"&&recovered.digest===expected)return {...recovered,status:"recovery",currentRevision:v.head.revision,message:error,editable:false};
        const record=await adapter.run(["snapshots"],"readonly",tx=>tx.get("snapshots",versionKey(docId,previous)));
        const p=record?.expectedRevision;
        if(record?.docId!==docId||record?.revision!==previous||record?.digest!==expected||!validDigest(record?.expectedDigest))break;
        previous=Number.isSafeInteger(p)&&p>=0&&p<previous?p:null;expected=record.expectedDigest;
      }
      return {status:"blocked",message:error,currentRevision:v.head.revision,editable:false};
    }catch(e){return failure(e);}
  }
  async function listHeads(){return adapter.run(["heads"],"readonly",tx=>tx.getAll("heads"));}
  async function listStages(){
    // Metadata only; snapshot and attachments stay in the staging store.
    return adapter.run(["stages"],"readonly",async tx=>(await tx.getAll("stages")).map(({docId,commandId,revision,expectedRevision,digest})=>({docId,commandId,revision,expectedRevision,digest})));
  }
  async function discardStage(docId,commandId){
    try{
      return await adapter.run(["stages"],"readwrite",async tx=>{
        await tx.delete("stages",key(docId,commandId));
        return {status:"discarded",editable:false};
      });
    }catch(e){return failure(e);}
  }
  // Full-history package is deliberately distinct from the current-only
  // portable project package. Capture one coherent read transaction, then
  // verify every revision, receipt, staged draft and deduplicated attachment.
  async function validateHistory(payload,blobs){
    const {head,snapshots,commits,stages}=payload;
    const id=head?.docId;
    assertHead(head,id);
    if(!Array.isArray(snapshots)||!snapshots.length||!Array.isArray(commits)||!Array.isArray(stages))throw Error("Invalid history tables");
    const revisions=new Map(),receipts=new Map(),verified=new Map(),usedHashes=new Set(),commands=new Set();
    for(const rec of snapshots){
      if(rec.docId!==id||revisions.has(rec.revision)||commands.has(rec.commandId))throw Error("Duplicate or foreign snapshot");
      const v=await verifyRecord(rec,blobs,schema);
      revisions.set(rec.revision,rec);commands.add(rec.commandId);
      verified.set(rec.revision,{status:"ready",...v,revision:rec.revision,digest:rec.digest,parentRevision:rec.expectedRevision,parentDigest:rec.expectedDigest});
      rec.refs.forEach(r=>usedHashes.add(r.sha256));
    }
    const ordered=[...snapshots].sort((a,b)=>a.revision-b.revision);
    for(const [i,rec] of ordered.entries()){
      const prev=ordered[i-1];
      if(prev?rec.expectedRevision!==prev.revision||rec.expectedDigest!==prev.digest:rec.expectedRevision!==null||rec.expectedDigest!==null)
        throw Error("History parent chain incomplete");
    }
    const last=ordered.at(-1);
    if(last.revision!==head.revision||last.digest!==head.digest||last.expectedRevision!==head.previousRevision||last.expectedDigest!==head.previousDigest)throw Error("History head mismatch");
    for(const r of commits){
      if(r.docId!==id||!validCommand(r.commandId)||receipts.has(r.commandId))throw Error("Invalid or duplicate history receipt");
      const rec=revisions.get(r.revision);
      if(!rec||r.digest!==rec.digest||
        (r.alreadyPresent===true?(r.expectedRevision!==null||r.expectedDigest!==null||r.journalDigest!==undefined||commands.has(r.commandId)):!sameIntent(r,rec)))
        throw Error("History receipt mismatch");
      receipts.set(r.commandId,r);
    }
    for(const rec of snapshots)if(!sameIntent(receipts.get(rec.commandId),rec))throw Error("Missing original history receipt");
    const stageIds=new Set(),facade={loadRevision:async(_id,rev)=>verified.get(rev)??{status:"missing"}};
    for(const stage of stages){
      if(stage.docId!==id||stageIds.has(stage.commandId)||receipts.has(stage.commandId))throw Error("Duplicate or foreign stage");
      const stagedVersion=await verifyRecord(stage,blobs,schema);
      if(stage.expectedRevision!==null&&revisions.get(stage.expectedRevision)?.digest!==stage.expectedDigest)throw Error("Stage parent unavailable");
      if(stage.expectedRevision===null&&stage.journalText!==undefined)throw Error("Root stage cannot contain journal");
      if(stagedVersion.journal!==null)await restoreHistory(facade,{...stagedVersion,revision:stage.revision,digest:stage.digest,parentRevision:stage.expectedRevision,parentDigest:stage.expectedDigest},id);
      stage.refs.forEach(r=>usedHashes.add(r.sha256));stageIds.add(stage.commandId);
    }
    if(usedHashes.size!==blobs.size||[...blobs.keys()].some(h=>!usedHashes.has(h)))throw Error("Unexpected history attachment");
    // Validate every journal segment before the restore write transaction,
    // including earlier segments ending at an external/nonjournal revision.
    for(const [i,rec] of ordered.entries()){
      if(rec.journalText!==undefined&&(i===ordered.length-1||ordered[i+1].journalText===undefined))
        await restoreHistory(facade,verified.get(rec.revision),id);
    }
    return id;
  }
  async function exportHistory(docId){
    const captured=await adapter.run(all,"readonly",async tx=>{
      const head=await tx.get("heads",docId);assertHead(head,docId);
      const snapshots=(await tx.getAll("snapshots")).filter(r=>r.docId===docId);
      const commits=(await tx.getAll("commits")).filter(r=>r.docId===docId);
      const stages=(await tx.getAll("stages")).filter(r=>r.docId===docId);
      const blobs=await readStoredAssets(tx,[...snapshots,...stages].flatMap(r=>r.refs));
      return {payload:{head,snapshots,commits,stages},blobs};
    });
    const {payload,blobs}=captured;
    await validateHistory(payload,blobs);
    let size=enc.encode(JSON.stringify(payload)).length;
    for(const b of blobs.values()){size+=4*Math.ceil(b.length/3);if(size>MAX_BYTES)throw Error("History package exceeds size budget");}
    payload.attachments=[...blobs].sort(([a],[b])=>a.localeCompare(b)).map(([sha256,b])=>({sha256,bytes:b.length,base64:base64(b)}));
    const text=JSON.stringify(payload);
    const bytes=enc.encode(JSON.stringify({format:"xianjian-v3-history",version:1,sha256:await digest(enc.encode(text)),payload}));
    if(bytes.length>MAX_BYTES)throw Error("History package exceeds size budget");
    return bytes;
  }
  async function importHistory(raw){
    try{
      if(!(raw instanceof Uint8Array)||raw.length>MAX_BYTES)throw Error("Invalid history package or size budget exceeded");
      const data=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));
      if(data?.format!=="xianjian-v3-history"||data.version!==1||!data.payload||
        await digest(enc.encode(JSON.stringify(data.payload)))!==data.sha256)throw Error("History package digest mismatch");
      const p=data.payload,blobs=new Map();
      if(!Array.isArray(p.attachments))throw Error("Missing history attachments");
      for(const a of p.attachments){
        if(!validDigest(a.sha256)||blobs.has(a.sha256)||!Number.isSafeInteger(a.bytes)||a.bytes<0||a.bytes>MAX_BYTES)throw Error("Invalid history attachment");
        const b=decode(a.base64,a.bytes);
        if(await digest(b)!==a.sha256)throw Error("History attachment digest mismatch");
        blobs.set(a.sha256,b);
      }
      const id=await validateHistory(p,blobs);
      return await adapter.run(all,"readwrite",async tx=>{
        if(await tx.get("heads",id)!==undefined)throw new Conflict("Restore requires a destination without this document");
        for(const name of ["snapshots","commits","stages"])
          if((await tx.getAll(name)).some(r=>r.docId===id))throw new Conflict("Restore destination contains document records");
        for(const [sha,b] of blobs){
          const old=await tx.get("assets",sha);
          if(old===undefined)await tx.add("assets",sha,b);
          else if(!bytesEqual(old,b))throw Error("Destination attachment bytes differ");
        }
        for(const rec of p.snapshots)await tx.add("snapshots",versionKey(id,rec.revision),rec);
        for(const r of p.commits)await tx.add("commits",key(id,r.commandId),r);
        for(const r of p.stages)await tx.add("stages",key(id,r.commandId),r);
        await tx.add("heads",id,p.head);
        return {status:"restored",docId:id,revision:p.head.revision,digest:p.head.digest,snapshots:p.snapshots.length,stages:p.stages.length};
      });
    }catch(e){return failure(e);}
  }
  async function exportLatest(docId){
    const current=await openLatest(docId);
    if(current.status!=="ready")throw Error("Current document is not verified; choose an explicit recovery revision");
    return exportProjectPackage(current.document,current.assets,schema);
  }
  async function importPackage(raw,options){
    const restored=await restoreProjectPackage(raw,schema);
    if(restored.status!=="ready")return restored;
    return stageSnapshot(restored.document,restored.assets,options);
  }
  return Object.freeze({stageSnapshot,publishStage,openLatest,loadRevision,listHeads,listStages,discardStage,exportLatest,importPackage,exportHistory,importHistory,close:()=>adapter.close?.()});
}
export async function openTestRepository(name,schema,options){return createRepository(await openIndexedDb(name,options),schema);}
