import {openSnapshot} from "../domain/document.js";
const enc=new TextEncoder(),MAX_PACKAGE_BYTES=64*1024*1024;
const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
export const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
const keys=(x,expected)=>obj(x)&&Object.keys(x).length===expected.length&&expected.every(k=>Object.hasOwn(x,k));
export function base64(bytes){
  // 24 KiB is a multiple of 3; independently encoded chunks can concatenate.
  const chunks=[];
  for(let i=0;i<bytes.length;i+=24576)chunks.push(btoa(String.fromCharCode(...bytes.subarray(i,i+24576))));
  return chunks.join("");
}
export function decode(text,expected){
  if(typeof text!=="string"||text.length!==4*Math.ceil(expected/3)||!/^[A-Za-z0-9+/]*={0,2}$/.test(text))throw Error("Invalid attachment encoding or length");
  const bytes=Uint8Array.from(atob(text),c=>c.charCodeAt(0));
  if(bytes.length!==expected||base64(bytes)!==text)throw Error("Invalid attachment length or encoding");
  return bytes;
}
export async function verifyAssets(document,assets){
  if(!(assets instanceof Map))throw Error("Attachment map required");
  let total=0;
  const absent=[];
  for(const [id,a] of Object.entries(document.assets)){
    if(a.availability!=="available"){
      if(assets.has(id))throw Error("Undeclared attachment: "+id);
      absent.push({id,kind:a.kind,availability:a.availability});continue;
    }
    const b=assets.get(id);
    if(!(b instanceof Uint8Array)||b.length!==a.bytes)throw Error("Missing or wrong-sized attachment: "+id);
    total+=b.length;
    if(total>MAX_PACKAGE_BYTES)throw Error("Attachment budget exceeded");
    if(await digest(b)!==a.sha256)throw Error("Attachment hash mismatch: "+id);
  }
  for(const id of assets.keys())if(!Object.hasOwn(document.assets,id))throw Error("Unknown attachment: "+id);
  return absent;
}
export function checkMigration(document,assets){
  const ext=document.extensions["xianjian.migration"];
  if(!ext)return null;
  if(ext.version!==1)return null; // Unknown extensions remain opaque and preserved.
  const p=ext.payload;
  if(typeof p.sourceAsset!=="string"||typeof p.reportAsset!=="string"||
     document.assets[p.sourceAsset]?.kind!=="legacy"||document.assets[p.sourceAsset]?.sha256!==p.sourceDigest||
     document.assets[p.reportAsset]?.kind!=="other"||!assets.has(p.sourceAsset)||!assets.has(p.reportAsset))throw Error("Migration archive references invalid");
  let report;
  try{report=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(assets.get(p.reportAsset)));}catch{throw Error("Migration report malformed");}
  if(!obj(report)||report.sourceAsset!==p.sourceAsset||report.reportAsset!==p.reportAsset||report.sourceDigest!==p.sourceDigest||
    report.migrationVersion!==p.migrationVersion||!Array.isArray(report.notes))throw Error("Migration report does not match archive");
  return report;
}
// No compression and no extraction paths: single portable package with a
// snapshot, declared byte attachments and digest checks. No IndexedDB or
// production state writes are performed here.
export async function exportProjectPackage(document,assets,schema){
  const opened=openSnapshot(document,schema);
  if(!opened.document)throw Error("Cannot export invalid snapshot");
  // Take independent bytes before any async digest to avoid a mutable caller
  // producing a manifest that no longer matches what is serialized.
  const copy=new Map();
  let total=0;
  for(const [id,b] of assets){
    if(!(b instanceof Uint8Array))throw Error("Invalid attachment bytes");
    total+=b.length;if(total>MAX_PACKAGE_BYTES)throw Error("Attachment budget exceeded");
    copy.set(id,new Uint8Array(b));
  }
  await verifyAssets(opened.document,copy);
  checkMigration(opened.document,copy);
  const docText=JSON.stringify(opened.document);
  const documentSha256=await digest(enc.encode(docText));
  let encoded=0;
  for(const b of copy.values())encoded+=4*Math.ceil(b.length/3);
  if(encoded+enc.encode(docText).length>MAX_PACKAGE_BYTES)throw Error("Project package exceeds size budget");
  const envelope={format:"xianjian-v3-project",packageVersion:1,documentSha256,document:opened.document,
    attachments:[...copy].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([id,b])=>({id,base64:base64(b)}))};
  const bytes=enc.encode(JSON.stringify(envelope));
  if(bytes.length>MAX_PACKAGE_BYTES)throw Error("Project package exceeds size budget");
  return bytes;
}
export async function restoreProjectPackage(raw,schema){
  try{
    const bytes=raw instanceof Uint8Array?raw:raw instanceof ArrayBuffer?new Uint8Array(raw):null;
    if(!bytes||bytes.length>MAX_PACKAGE_BYTES)throw Error("Invalid package or size budget exceeded");
    const payload=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
    if(!keys(payload,["format","packageVersion","documentSha256","document","attachments"])||
       payload.format!=="xianjian-v3-project"||payload.packageVersion!==1||!Array.isArray(payload.attachments))
      throw Error("Unknown project package format");
    const opened=openSnapshot(payload.document,schema);
    if(!opened.document)return {status:"blocked",diagnostics:opened.diagnostics,editable:false};
    if(await digest(enc.encode(JSON.stringify(opened.document)))!==payload.documentSha256)throw Error("Snapshot hash mismatch");
    const assets=new Map();
    if(payload.attachments.length>Object.keys(opened.document.assets).length)throw Error("Attachment count exceeds manifest");
    let total=0;
    for(const a of payload.attachments){
      if(!keys(a,["id","base64"])||typeof a.id!=="string"||assets.has(a.id)||!Object.hasOwn(opened.document.assets,a.id))throw Error("Duplicate, invalid or unknown attachment");
      const manifest=opened.document.assets[a.id];
      if(manifest.availability!=="available"||!Number.isSafeInteger(manifest.bytes)||manifest.bytes<0)throw Error("Invalid manifest attachment");
      total+=manifest.bytes;if(total>MAX_PACKAGE_BYTES)throw Error("Attachment budget exceeded");
      assets.set(a.id,decode(a.base64,manifest.bytes));
    }
    const missing=await verifyAssets(opened.document,assets),report=checkMigration(opened.document,assets);
    return {status:"ready",document:opened.document,index:opened.index,assets,report,missing,editable:false};
  }catch(e){return {status:"blocked",diagnostics:[{code:"package-integrity",path:"",message:String(e?.message??e)}],editable:false};}
}
