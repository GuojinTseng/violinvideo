import {fraction,compare,durationValue} from "../fraction.js";
import {parsePitchName,pitchInfo} from "../../score-editor.js";
export const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
export const fkey=f=>f.num+"/"+f.den;
export const time=(measure,offset={num:"0",den:"1"})=>({kind:"time",measure,offset,side:"after"});
const parseDecimal=s=>{
  const m=/^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(s);
  if(!m||s.length>260)throw Error("Invalid numeric field");
  const exp=Number(m[3]??0)-(m[2]?.length??0);
  if(!Number.isInteger(exp)||Math.abs(exp)>255)throw Error("Fraction exceeds precision budget");
  let n=BigInt(m[1]+(m[2]??"")),d=1n;
  if(exp>=0)n*=10n**BigInt(exp);else d=10n**BigInt(-exp);
  return fraction({num:String(n),den:String(d)});
};
export function parseLegacyFraction(s){
  if(typeof s!=="string"||s.length>520)throw Error("Invalid fraction");
  if(/^\d+\/\d+$/.test(s)){
    const [n,d]=s.split("/");
    return fraction({num:String(BigInt(n)),den:String(BigInt(d))});
  }
  return parseDecimal(s);
}
export const numberOf=f=>Number(f.num)/Number(f.den);
export function timing(n,k,warn){
  const value=n[k];
  let exact=null;
  if(Object.hasOwn(n,k+"Fraction")){
    try{exact=parseLegacyFraction(n[k+"Fraction"]);}catch{warn("invalid-fraction",k+"Fraction");}
  }
  if(exact){
    if(!Number.isFinite(value)||Math.abs(numberOf(exact)-value)>1e-9)warn("timing-conflict",k);
  }else{
    if(!Number.isFinite(value)||value<0)throw Error("Invalid "+k);
    exact=parseDecimal(String(value));
    warn("numeric-timing",k); // exact representation of serialized decimal; notation still unknown
  }
  if(compare(exact,{num:"128",den:"1"})>0)throw Error("Timing outside legacy supported range");
  return exact;
}
export function pitch(n,key,warn){
  if(!Number.isInteger(n.midi)||n.midi<0||n.midi>127)throw Error("Invalid pitch");
  let spelling=null,origin="unknown";
  if(typeof n.spelling==="string"){
    try{const p=parsePitchName(n.spelling);if(p.midi===n.midi){spelling=p.spelling;origin="manual";}else warn("pitch-conflict","spelling");}
    catch{warn("pitch-conflict","spelling");}
  }
  if(!spelling&&typeof n.token==="string"){
    const m=n.token.match(/([a-g]+|[A-G]+)([#n-]*)/);
    if(m&&[...m[1]].every(c=>c===m[1][0])){
      const step=m[1][0].toUpperCase(),octave=m[1][0]===step?4-m[1].length:3+m[1].length;
      const a=m[2].includes("n")?"n":m[2].replaceAll("-","b");
      try{const p=parsePitchName(step+a+octave);if(p.midi===n.midi){spelling=p.spelling;origin="token";}}catch{}
    }
  }
  if(!spelling){
    spelling=pitchInfo({midi:n.midi},key)?.spelling;
    warn("pitch-spelling-inferred","midi");
  }
  const m=/^([A-G])([#b]{1,2}|n)?(-?\d+)$/.exec(spelling??"");
  if(!m)throw Error("Unrepresentable pitch");
  const [,step,a="",octave]=m;
  return {step,octave:Number(octave),alter:a.startsWith("#")?a.length:a.startsWith("b")?-a.length:0,
    display:a==="n"?"explicit":"unknown",shape:"normal",accidentalOrigin:origin};
}
export function notationDuration(n,actual){
  const t=typeof n.token==="string"?n.token:typeof n.originalToken==="string"?n.originalToken:"";
  const m=/^\D*(\d+)(?:%(\d+))?(\.*)/.exec(t);
  if(m&&Number(m[1])>0&&m[3].length<=64){
    try{
      const written={kind:"written",base:fraction({num:String(4n*BigInt(m[2]??1)),den:String(BigInt(m[1]))}),dots:m[3].length};
      if(n.grace||compare(durationValue(written),actual)===0)return written;
    }catch{}
  }
  if(actual.num==="0")throw Error("Grace written duration unknown");
  return {kind:"exact",value:actual};
}
export function headerValue(h){
  const v=h.value;
  if(typeof v!=="string")return null;
  if(h.type==="clef"){
    const m=/^([GFC])([1-5])$/.exec(v);return m?{kind:"clef",sign:m[1],line:Number(m[2]),octaves:0}:null;
  }
  if(h.type==="meter"){
    const m=/^M?(\d+)\/(\d+)$/.exec(v);
    if(m&&[m[1],m[2]].every(x=>Number.isSafeInteger(Number(x))&&Number(x)>0))return {kind:"meter",groups:[Number(m[1])],unit:Number(m[2])};
  }
  if(h.type==="key"){
    const matches=[...v.matchAll(/([a-g])([#-]{1,2})/g)];
    if(matches.map(m=>m[0]).join("")===v&&new Set(matches.map(m=>m[1])).size===matches.length)
      return {kind:"key",alterations:matches.map(m=>({step:m[1].toUpperCase(),alter:m[2][0]==="#"?m[2].length:-m[2].length}))};
  }
  return null;
}
