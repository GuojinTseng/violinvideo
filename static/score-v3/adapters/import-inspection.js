import {jsonBounds} from "../domain/shape.js";
import {MAX_BYTES} from "../preview-data.js";
const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const candidate=d=>obj(d)&&Array.isArray(d.events)&&Number.isInteger(d.measures)&&Array.isArray(d.headers)&&(
  (typeof d.model==="string"&&typeof d.kern==="string")||
  (d.events.length===0&&Array.isArray(d.warnings)));
const dataKind=d=>{
  if(!obj(d))return "unknown";
  if(Object.hasOwn(d,"schemaVersion"))return d.schemaVersion===3&&!Object.hasOwn(d,"format")?"v3":"unknown";
  if(Object.hasOwn(d,"format"))return d.format==="xianjian-score-v2"?"v2":d.format==="xianjian-v3-project"&&d.packageVersion===1?"package":"unknown";
  return candidate(d)?"candidate":"unknown";
};
export function inspectImport(raw) {
  // Do not use extension names to determine a format. No XML or archive parsing here.
  let bytes;
  if(typeof raw==="string"){
    if(raw.length>MAX_BYTES)return {kind:"oversize",canRead:false,canEdit:false};
    bytes=new TextEncoder().encode(raw);
    // UTF-8 cannot represent unpaired surrogate characters in a storage string.
    // Keep original string with caller rather than replacing it in a backup.
    if(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes)!==raw)return {kind:"damaged",canRead:false,canEdit:false,reason:"Invalid Unicode storage string"};
  }else if(raw instanceof Uint8Array){
    if(raw.byteLength>MAX_BYTES)return {kind:"oversize",canRead:false,canEdit:false};
    bytes=new Uint8Array(raw);
  }else if(raw instanceof ArrayBuffer){
    if(raw.byteLength>MAX_BYTES)return {kind:"oversize",canRead:false,canEdit:false};
    bytes=new Uint8Array(raw.slice(0));
  }else return {kind:"unknown",canRead:false,canEdit:false};
  if(bytes.length>MAX_BYTES)return {kind:"oversize",canRead:false,canEdit:false};
  const result=(kind,extra={})=>({kind,bytes,canRead:["v2","autosave","candidate","v3","package"].includes(kind),canEdit:false,...extra});
  if(bytes[0]===80&&bytes[1]===75&&[3,5,7].includes(bytes[2]))return result("zip",{reason:"Archive type not verified; no extraction"});
  let text;
  try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{return result("damaged",{reason:"Invalid UTF-8"});}
  if(/^\s*</.test(text)){
    return result(/<(?:score-partwise|score-timewise)(?:\s|\/?>)/.test(text)?"musicxml":"xml",{reason:"XML not parsed; original retained"});
  }
  let parsed;
  try{parsed=JSON.parse(text);}catch{return result("damaged",{reason:"Invalid JSON"});}
  const bound=jsonBounds(parsed);if(bound)return result("damaged",{reason:bound.message});
  const kind=dataKind(parsed);
  if(kind!=="unknown"||!obj(parsed)||Object.hasOwn(parsed,"format")||Object.hasOwn(parsed,"schemaVersion"))return result(kind,{data:parsed,base:""});
  const inner=dataKind(parsed.data);
  if(inner==="v2"||inner==="candidate")return result("autosave",{data:parsed.data,base:"/data",measure:parsed.measure,innerKind:inner});
  return result("unknown",{reason:"Unknown JSON structure or version"});
}
