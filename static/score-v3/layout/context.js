// Effective staff context for layout only. Missing headers stay unknown;
// they never invent a key, meter, or accidental spelling.
import {compare,ZERO} from "../fraction.js";
const own=(o,k)=>Object.hasOwn(o,k);
function applies(mark,staff,part){
  if(mark.scope.kind==="score")return true;
  if(mark.scope.kind==="staff")return mark.scope.id===staff;
  if(mark.scope.kind==="part")return mark.scope.id===part;
  return false;
}
function ranked(doc,index,kind,staff){
  const part=doc.score.staves[staff]?.part;
  return Object.entries(doc.score.marks).filter(([,m])=>m.value.kind===kind&&m.anchor.kind==="time"&&applies(m,staff,part))
    .map(([id,mark])=>({id,mark,ord:index.measureOrdinal(mark.anchor.measure),offset:mark.anchor.offset}))
    .filter(x=>x.ord!==null).sort((a,b)=>a.ord-b.ord||compare(a.offset,b.offset)||(a.id<b.id?-1:1));
}
export function contextAt(doc,index,staff,measure,offset=ZERO){
  const at=index.measureOrdinal(measure),pick=kind=>{
    let found=null;
    for(const row of ranked(doc,index,kind,staff)){
      if(row.ord>at||row.ord===at&&compare(row.offset,offset)>0)break;
      found=row;
    }
    return found;
  };
  const clef=pick("clef"),key=pick("key"),meter=pick("meter");
  return {
    clef:clef?.mark.value??null,key:key?.mark.value??null,meter:meter?.mark.value??null,
    clefId:clef?.id??null,keyId:key?.id??null,meterId:meter?.id??null,
    unknown:{clef:!clef,key:!key,meter:!meter}
  };
}
export function keyAlter(key,step){
  if(!key?.alterations)return 0;
  return key.alterations.find(a=>a.step===step)?.alter??0;
}
export function headerMarks(doc,index,staff,measure){
  const ctx=contextAt(doc,index,staff,measure,ZERO);
  return ["clef","key","meter"].map(kind=>{
    const id=ctx[kind+"Id"],mark=id?doc.score.marks[id]:null;
    return mark&&mark.anchor.measure===measure&&mark.anchor.offset.num==="0"?{id,kind,value:mark.value}:null;
  }).filter(Boolean);
}
const SHARP_ORDER="FCGDAEB",FLAT_ORDER="BEADGCF",LETTERS="CDEFGAB";
const KEY_STEP={
  G2:{sharp:[8,5,9,6,3,7,4],flat:[4,7,3,6,2,5,1]},
  F4:{sharp:[6,3,7,4,8,5,2],flat:[2,5,1,4,0,3,6]},
  C3:{sharp:[7,4,8,5,2,6,3],flat:[3,6,2,5,1,4,0]},
  C4:{sharp:[2,6,3,7,4,8,5],flat:[5,8,4,7,3,6,2]}
};
function keyStep(clef,step,alter){
  const id=(clef?.sign??"G")+String(clef?.line??2),flat=alter<0,order=flat?FLAT_ORDER:SHARP_ORDER;
  const table=KEY_STEP[id]?.[flat?"flat":"sharp"],idx=order.indexOf(step);
  if(table&&idx>=0)return table[idx];
  return (LETTERS.indexOf(step)-(((clef?.line??2)+6)%7)+7)%7;
}
export function layoutHeaders(headers,clef,staffTop,staffBottom){
  const items=[];let x=16;
  for(const h of headers){
    if(h.kind==="clef"){
      const glyph=h.value.sign==="F"?"𝄢":h.value.sign==="C"?"𝄡":"𝄞";
      items.push({id:h.id,kind:"clef",x,y:staffBottom-2,text:glyph,w:34});x+=34;
    }else if(h.kind==="key"){
      const glyphs=(h.value.alterations??[]).map(a=>{
        const step=keyStep(clef,a.step,a.alter),text=a.alter>0?"♯".repeat(a.alter):"♭".repeat(-a.alter);
        const item={x,y:staffBottom-step*5,text};x+=12*Math.max(1,Math.abs(a.alter));return item;
      });
      items.push({id:h.id,kind:"key",x:glyphs[0]?.x??x,y:staffTop,glyphs,w:Math.max(12,x-(glyphs[0]?.x??x))});
      if(!glyphs.length)x+=8;
    }else if(h.kind==="meter"){
      const beats=(h.value.groups??[]).reduce((n,g)=>n+g,0)||h.value.groups?.[0]||0;
      items.push({id:h.id,kind:"meter",x:x+10,y:staffTop,beats,unit:h.value.unit,w:22});x+=22;
    }
  }
  return {items,width:headers.length?x-16:0};
}
export function staffList(doc){
  return Object.entries(doc.score.staves).sort((a,b)=>a[1].order-b[1].order||(a[0]<b[0]?-1:1)).map(([id,staff])=>({id,...staff}));
}
export function known(doc,id,table){return own(doc.score[table],id);}
