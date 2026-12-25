// Hit ranking uses layout geometry only. Selection never enlarges a target
// over a neighbour; overlapping hits stay as an explicit candidate list.
import {contains,center} from "./metrics.js";
const PRIORITY={head:0,rest:1,mark:2,tuplet:3,beam:4,tie:5,slur:6,hairpin:7,octave:8,alternation:9,column:10,barline:11};
export function hitTest(scene,x,y,{limit=8}={}){
  if(!scene||!Number.isFinite(x)||!Number.isFinite(y))return {status:"miss",candidates:[]};
  const candidates=[];
  for(const hit of scene.hits){
    if(!contains(hit.box,x,y))continue;
    const c=center(hit.box),dx=x-c.x,dy=y-c.y;
    candidates.push({...hit,distance:Math.hypot(dx,dy),priority:PRIORITY[hit.kind]??9});
  }
  candidates.sort((a,b)=>a.distance-b.distance||a.priority-b.priority||(a.objectId<b.objectId?-1:1));
  const top=candidates.slice(0,limit);
  if(!top.length){
    const system=(scene.systems??[]).find(item=>item.staffBands?.some(band=>y>=band.staffTop-20&&y<=band.staffBottom+20));
    if(!system)return {status:"miss",candidates:[]};
    const column=scene.columns.find(c=>c.measureId===system.measureId&&x>=c.left&&x<=c.right);
    return column?{status:"blank",measureId:column.measureId,offset:column.offset,column,candidates:[]}:{status:"miss",candidates:[]};
  }
  return {status:top.length>1?"ambiguous":"hit",objectId:top[0].objectId,kind:top[0].kind,candidates:top};
}
