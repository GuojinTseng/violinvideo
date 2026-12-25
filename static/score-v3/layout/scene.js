// Read-only score layout. Coordinates are derived; the snapshot is never
// mutated. Overflow expands spacing or sets scroll instead of dropping ink.
import {buildReadIndex} from "../indexes/read-index.js";
import {compare,ZERO} from "../fraction.js";
import {contextAt,headerMarks,keyAlter,layoutHeaders,staffList} from "./context.js";
import {layoutBeam,unbeamedStem} from "./beams.js";
import {hitTest} from "./hit.js";
import {scaleScene} from "./scale.js";
import {supportOf} from "./support.js";
import {ACC_W,DOT_W,GRACE_W,HALF,HEAD_H,HEAD_W,MIN_GAP,STEP,box,dotsOf,durationWeight,expand,finite,staffStep,unbeamedFlags} from "./metrics.js";
const accidentalGlyph=alter=>alter>0?"♯".repeat(alter):alter<0?"♭".repeat(-alter):"♮";
function freeze(x){if(x&&typeof x==="object"&&!Object.isFrozen(x)){Object.values(x).forEach(freeze);Object.freeze(x);}return x;}
function eventOf(s,anchor){
  if(!anchor)return null;
  if(anchor.kind==="event")return anchor.id;
  if(anchor.kind==="head")return s.heads[anchor.id]?.event??null;
  return null;
}
function pointOf(anchor,s,placedHeads,headsByEvent,events){
  if(!anchor)return null;
  if(anchor.kind==="head")return placedHeads.get(anchor.id)??null;
  if(anchor.kind==="event")return headsByEvent.get(anchor.id)?.[0]??events.get(anchor.id)??null;
  return null;
}
export function layoutScore(doc,options={}){
  const index=options.index??buildReadIndex(doc),s=doc.score;
  const width=Math.max(320,options.width??720),zoom=options.zoom??1,selected=options.selected??null;
  const showPractice=!!options.showPractice,caret=options.caret??null,staves=staffList(doc),conflicts=[],unsupported=[],primitives=[],hits=[],columns=[];
  const placedHeads=new Map();
  let yCursor=48,maxRight=width,scroll=false;
  const systems=[];
  for(const measureId of s.measureOrder){
    const headsByEvent=new Map(),events=new Map();
    const staffBands=[],staffTop0=yCursor;
    const measureEvents=index.eventsInMeasure(measureId);
    const offsets=[];
    for(const id of measureEvents){
      const pos=index.positionOf(id);if(!pos?.offset||s.events[id].position.kind==="grace")continue;
      if(!offsets.some(o=>compare(o,pos.offset)===0))offsets.push(pos.offset);
    }
    offsets.sort(compare);
    if(!offsets.length)offsets.push(ZERO);
    const headerWidth=Math.max(0,...staves.map(staff=>layoutHeaders(headerMarks(doc,index,staff.id,measureId),contextAt(doc,index,staff.id,measureId,ZERO).clef??{kind:"clef",sign:"G",line:2,octaves:0},0,40).width));
    const leftPad=Math.max(72,28+headerWidth),rightPad=24;
    const cols=offsets.map(offset=>{
      const at=measureEvents.filter(id=>s.events[id].position.kind!=="grace"&&compare(index.positionOf(id).offset,offset)===0);
      let left=HEAD_W/2+8,right=HEAD_W/2+8,weight=0.25;
      for(const id of at){
        const e=s.events[id],heads=index.headsFor(id);
        weight=Math.max(weight,durationWeight(index,id));
        const acc=heads.filter(h=>h&&s.heads[h].display!=="hidden").length;
        left=Math.max(left,HEAD_W/2+(acc?ACC_W+4:0)+(heads.length>1?12:0));
        right=Math.max(right,HEAD_W/2+dotsOf(e.duration)*DOT_W+(unbeamedFlags(e,index,id)?10:0));
      }
      const graces=Object.values(s.relations).filter(r=>r.kind==="grace"&&index.positionOf(r.members[0])?.measure===measureId&&compare(index.positionOf(r.members[0]).offset,offset)===0);
      if(graces.length)left+=graces.reduce((n,g)=>n+g.members.length*GRACE_W,0);
      return {measureId,offset,left,right,weight,x:0};
    });
    const minWidth=leftPad+rightPad+cols.reduce((n,c,i)=>n+c.left+c.right+(i?MIN_GAP:0),0);
    const inner=Math.max(minWidth,width)-leftPad-rightPad;
    if(minWidth>width){scroll=true;conflicts.push({code:"spacing",targets:[measureId],message:"时间列最小间距超过可视宽度，允许横向滚动",fallback:"scroll"});}
    const extra=Math.max(0,inner-(minWidth-leftPad-rightPad)),weightSum=cols.reduce((n,c)=>n+c.weight,0)||1;
    let x=leftPad;
    for(const [i,c] of cols.entries()){
      if(i)x+=MIN_GAP+extra*cols[i-1].weight/weightSum;
      x+=c.left;c.x=x;c.leftEdge=x-c.left;c.rightEdge=x+c.right;x+=c.right;
      columns.push({measureId,offset:c.offset,x:c.x,left:c.leftEdge,right:c.rightEdge});
    }
    const measureRight=x+rightPad;maxRight=Math.max(maxRight,measureRight);
    const colAt=offset=>cols.find(c=>compare(c.offset,offset)===0)??cols[0];
    for(const staff of staves){
      const ctx=contextAt(doc,index,staff.id,measureId,ZERO);
      if(ctx.unknown.clef)conflicts.push({code:"clef-unknown",targets:[staff.id,measureId],message:"谱号未知，暂按高音谱表定位，音高字段未改",fallback:"G2"});
      const clef=ctx.clef??{kind:"clef",sign:"G",line:2,octaves:0};
      const staffTop=yCursor,staffBottom=staffTop+4*STEP,midY=staffTop+2*STEP;
      staffBands.push({staffId:staff.id,staffTop,staffBottom,midY,clef,ctx});
      const headers=layoutHeaders(headerMarks(doc,index,staff.id,measureId),clef,staffTop,staffBottom);
      for(const h of headers.items){
        primitives.push({kind:"header",objectId:h.id,measureId,staffId:staff.id,header:h.kind,x:h.x,y:h.y,text:h.text??"",glyphs:h.glyphs??null,beats:h.beats??null,unit:h.unit??null,staffTop,staffBottom});
        hits.push({objectId:h.id,kind:"mark",box:box(h.x,staffTop-14,h.w,54)});
      }
      const barState=new Map();
      const staffEvents=measureEvents.filter(id=>(s.heads[index.headsFor(id)[0]]?.staff??s.events[id].staff)===staff.id||s.events[id].staff===staff.id);
      const timeEvents=staffEvents.filter(id=>s.events[id].position.kind!=="grace").sort((a,b)=>compare(index.positionOf(a).offset,index.positionOf(b).offset)||(a<b?-1:1));
      const byOffset=new Map();
      for(const id of timeEvents){const k=index.positionOf(id).offset.num+"/"+index.positionOf(id).offset.den;if(!byOffset.has(k))byOffset.set(k,[]);byOffset.get(k).push(id);}
      for(const group of byOffset.values()){
        const pending=[];
        for(const eid of group){
          const e=s.events[eid],col=colAt(index.positionOf(eid).offset),yOf=step=>staffBottom-step*HALF;
          events.set(eid,{id:eid,kind:e.kind,staff:e.staff,x:col.x,y:midY,voice:e.voice});
          if(e.kind==="rest"){
            const b=box(col.x-8,midY-12,16,24);
            primitives.push({kind:"rest",objectId:eid,measureId,staffId:staff.id,box:b,whole:e.duration.kind==="measure"});
            hits.push({objectId:eid,kind:"rest",box:expand(b,4)});
            continue;
          }
          const heads=index.headsFor(eid).map(hid=>({hid,head:s.heads[hid],step:staffStep(s.heads[hid],clef)}));
          heads.sort((a,b)=>a.step-b.step||(a.hid<b.hid?-1:1));
          const laid=[];
          for(const item of heads){
            const y=yOf(item.step),display=item.head.display,alter=item.head.alter;
            const key=`${item.head.step}${item.head.octave}`,prev=barState.has(key)?barState.get(key):keyAlter(ctx.key,item.head.step);
            let show="";
            if(display==="hidden")show="";
            else if(display==="explicit"||display==="cautionary")show=accidentalGlyph(alter);
            else if(alter!==prev)show=accidentalGlyph(alter);
            pending.push({item,y,show,key,alter});
            laid.push({id:item.hid,eventId:eid,x:col.x,y,staffStep:item.step,flags:unbeamedFlags(e,index,eid),grace:false,
              stem:e.stem,staff:item.head.staff??e.staff,shape:item.head.shape,dots:dotsOf(e.duration),accidental:show,cautionary:display==="cautionary"});
          }
          headsByEvent.set(eid,laid);
        }
        for(const row of pending)barState.set(row.key,row.alter);
        const accCols=[];
        for(const row of pending.filter(r=>r.show)){
          let col=0;while(accCols[col]?.some(y=>Math.abs(y-row.y)<22))col++;
          (accCols[col]??=[]).push(row.y);row.accCol=col;
        }
        const dotRows=[];
        for(const eid of group){
          for(const h of headsByEvent.get(eid)??[]){
            const acc=pending.find(p=>p.item.hid===h.id);
            if(h.accidental){
              const ax=h.x-HEAD_W/2-8-(acc?.accCol??0)*ACC_W;
              primitives.push({kind:"accidental",objectId:h.id,text:h.accidental,x:ax,y:h.y,cautionary:h.cautionary});
            }
            if(h.dots){
              let dy=h.y-(h.staffStep%2===0?HALF:0);
              while(dotRows.some(r=>Math.abs(r-dy)<5))dy-=STEP;
              dotRows.push(dy);
              for(let i=0;i<h.dots;i++)primitives.push({kind:"dot",objectId:h.id,x:h.x+HEAD_W/2+6+i*DOT_W,y:dy});
            }
          }
        }
      }
      const graceEvents=staffEvents.filter(id=>s.events[id].position.kind==="grace");
      for(const eid of graceEvents){
        const pos=index.positionOf(eid),col=colAt(pos.offset??ZERO),order=pos.graceOrder??0;
        const group=s.relations[s.events[eid].position.group];
        if(group?.main?.kind!=="event")conflicts.push({code:"grace-anchor",targets:[eid,s.events[eid].position.group],message:"装饰音主音未唯一锚定，按时间位置暂排",fallback:"time-anchor"});
        const gx=col.x-GRACE_W*((group?.members.length??1)-order);
        const laid=index.headsFor(eid).map(hid=>{
          const head=s.heads[hid],step=staffStep(head,clef);
          return {id:hid,eventId:eid,x:gx,y:staffBottom-step*HALF,staffStep:step,flags:unbeamedFlags(s.events[eid],index,eid),grace:true,stem:s.events[eid].stem,staff:head.staff??s.events[eid].staff,shape:head.shape,dots:dotsOf(s.events[eid].duration),accidental:"",cautionary:false};
        });
        headsByEvent.set(eid,laid);events.set(eid,{id:eid,kind:"noteGroup",staff:staff.id,x:gx,y:midY,voice:s.events[eid].voice});
      }
      yCursor=staffBottom+56;
      staffBands.at(-1).events=staffEvents;
    }
    if(staffBands.length){
      const top=staffBands[0].staffTop,bot=staffBands.at(-1).staffBottom,x=measureRight-10;
      primitives.push({kind:"barline",objectId:measureId,measureId,x,y1:top,y2:bot});
      hits.push({objectId:measureId,kind:"barline",box:box(x-5,top-2,10,bot-top+4)});
    }
    const midY=staffBands[0]?.midY??staffTop0+20,here=index.measureOrdinal(measureId);
    const beamIds=Object.entries(s.relations).filter(([,r])=>r.kind==="beam"&&r.members.some(id=>index.positionOf(id)?.measure===measureId));
    const beamed=new Set();
    for(const [id,beam] of beamIds){
      const ords=beam.members.map(eid=>index.measureOrdinal(index.positionOf(eid)?.measure)).filter(n=>n!==null);
      const leftX=ords.some(n=>n<here)?20:null,rightX=ords.some(n=>n>here)?measureRight-12:null;
      const continuation=leftX!==null||rightX!==null;
      const result=layoutBeam(beam,{headsByEvent,events,midY},{id,continuation,leftX,rightX});
      conflicts.push(...result.conflicts);
      if(result.status==="skip")continue;
      for(const stem of result.stems){placedHeads.set(stem.id,stem);beamed.add(stem.eventId);}
      for(const path of result.paths){
        primitives.push({kind:"beam",objectId:id,measureId,...path});
        hits.push({objectId:id,kind:"beam",box:box(Math.min(path.x1,path.x2)-2,Math.min(path.y1,path.y2)-4,Math.abs(path.x2-path.x1)+4,Math.abs(path.y2-path.y1)+8)});
      }
    }
    for(const [eid,heads] of headsByEvent){
      if(index.positionOf(eid)?.measure!==measureId)continue;
      const laid=beamed.has(eid)?heads.map(h=>placedHeads.get(h.id)??h):unbeamedStem(heads);
      for(const h of laid){
        placedHeads.set(h.id,h);
        const b=box(h.x-HEAD_W/2,h.y-HEAD_H/2,HEAD_W,HEAD_H);
        primitives.push({kind:"head",objectId:h.id,eventId:h.eventId,measureId,box:b,shape:h.shape,grace:h.grace,selected:selected===h.id});
        hits.push({objectId:h.id,kind:"head",box:expand(b,3)});
        if(h.drawStem!==false&&(h.flags||laid.length>1||beamed.has(eid)||h.unbeamed)){
          primitives.push({kind:"stem",objectId:h.eventId,headId:h.id,x:h.stemX??h.x+6,y1:h.y,y2:h.stemY??(h.y-30),up:h.up!==false});
        }
        if(!beamed.has(eid)&&h.drawStem&&h.flags)primitives.push({kind:"flag",objectId:h.eventId,flags:h.flags,x:h.stemX,y:h.stemY,up:h.up});
      }
    }
    const arcs=Object.entries(s.relations).filter(([,r])=>["tie","slur"].includes(r.kind));
    const spans=[];
    for(const [id,r] of arcs){
      const startEvent=eventOf(s,r.start),endEvent=eventOf(s,r.end);
      const sm=index.positionOf(startEvent)?.measure,em=index.positionOf(endEvent)?.measure;
      if(sm!==measureId&&em!==measureId)continue;
      const a=pointOf(r.start,s,placedHeads,headsByEvent,events),b=pointOf(r.end,s,placedHeads,headsByEvent,events);
      const dir=r.direction==="down"?1:r.direction==="up"?-1:(((a??b)?.y??midY)<midY?1:-1);
      if(sm===measureId&&em===measureId&&a&&b)spans.push({id,r,x1:a.x,y1:a.y,x2:b.x,y2:b.y,dir,continuation:false});
      else if(sm===measureId&&a)spans.push({id,r,x1:a.x,y1:a.y,x2:measureRight-12,y2:a.y,dir,continuation:true});
      else if(em===measureId&&b)spans.push({id,r,x1:20,y1:b.y,x2:b.x,y2:b.y,dir,continuation:true});
    }
    spans.sort((a,b)=>Math.abs(a.x2-a.x1)-Math.abs(b.x2-b.x1));
    for(const [i,arc] of spans.entries()){
      const lift=12+i*8,y1=arc.y1+arc.dir*10,y2=arc.y2+arc.dir*10,cy=Math.min(y1,y2)+arc.dir*lift;
      primitives.push({kind:arc.r.kind,objectId:arc.id,measureId,x1:arc.x1,y1,x2:arc.x2,y2,cx:(arc.x1+arc.x2)/2,cy,continuation:arc.continuation});
      hits.push({objectId:arc.id,kind:arc.r.kind,box:box(Math.min(arc.x1,arc.x2),Math.min(y1,y2,cy)-4,Math.abs(arc.x2-arc.x1)||8,Math.abs(cy-Math.min(y1,y2))+12)});
    }
    for(const [id,r] of Object.entries(s.relations)){
      if(r.kind==="tuplet"){
        const members=r.members.filter(m=>m.kind==="event").map(m=>events.get(m.id)).filter(Boolean);
        if(!members.length||index.positionOf(r.members[0].id)?.measure!==measureId)continue;
        const x1=Math.min(...members.map(m=>m.x)),x2=Math.max(...members.map(m=>m.x)),up=r.direction!=="down";
        const y=(up?Math.min(...staffBands.map(b=>b.staffTop)):Math.max(...staffBands.map(b=>b.staffBottom)))+(up?-18:18);
        primitives.push({kind:"tuplet",objectId:id,measureId,x1,x2,y,bracket:r.bracket,number:r.number,actual:r.actual,normal:r.normal});
        hits.push({objectId:id,kind:"tuplet",box:box(x1,y-8,Math.max(8,x2-x1),16)});
      }else if(["hairpin","octave","alternation"].includes(r.kind)){
        const startEvent=eventOf(s,r.start),endEvent=eventOf(s,r.end);
        const sm=index.positionOf(startEvent)?.measure,em=index.positionOf(endEvent)?.measure;
        if(sm!==measureId&&em!==measureId)continue;
        const a=pointOf(r.start,s,placedHeads,headsByEvent,events),b=pointOf(r.end,s,placedHeads,headsByEvent,events);
        const x1=sm===measureId&&a?a.x:20,x2=em===measureId&&b?b.x:measureRight-12;
        const y=r.kind==="hairpin"?Math.max(...staffBands.map(b=>b.staffBottom))+16:Math.min(...staffBands.map(b=>b.staffTop))-16;
        primitives.push({kind:r.kind,objectId:id,measureId,x1,x2,y,direction:r.direction,symbol:r.symbol??null,continuation:sm!==em});
        hits.push({objectId:id,kind:r.kind,box:box(Math.min(x1,x2),y-8,Math.max(8,Math.abs(x2-x1)),16)});
      }
    }
    for(const [id,m] of Object.entries(s.marks)){
      const support=supportOf(m.value.kind);
      if(["clef","key","meter"].includes(m.value.kind))continue;
      const target=m.anchor.kind==="head"?placedHeads.get(m.anchor.id):m.anchor.kind==="event"?placedHeads.get(index.headsFor(m.anchor.id)[0])??events.get(m.anchor.id):null;
      const eventId=m.anchor.kind==="head"?s.heads[m.anchor.id]?.event:m.anchor.kind==="event"?m.anchor.id:null;
      if(eventId&&index.positionOf(eventId)?.measure!==measureId)continue;
      if(!target){
        if(m.anchor.kind==="time"&&m.anchor.measure===measureId){
          const col=colAt(m.anchor.offset);
          primitives.push({kind:"mark",objectId:id,mark:m.value.kind,symbol:m.value.symbol??m.value.strokes,x:col.x,y:staffBands[0].staffTop-16});
          hits.push({objectId:id,kind:"mark",box:box(col.x-8,staffBands[0].staffTop-24,16,16)});
        }else if(support.layout==="preserve"||support.layout==="partial")unsupported.push({id,kind:m.value.kind,reason:support.note});
        continue;
      }
      if(m.value.kind==="tremolo"){
        const strokes=Math.max(1,Math.min(4,m.value.strokes||1)),stem=primitives.find(p=>p.kind==="stem"&&p.objectId===eventId);
        const sx=stem?.x??target.x+6,sy=stem? (stem.y1+stem.y2)/2 : target.y-12;
        for(let i=0;i<strokes;i++)primitives.push({kind:"tremolo",objectId:id,measureId,x1:sx-6,y1:sy-4+i*4,x2:sx+6,y2:sy+2+i*4});
        hits.push({objectId:id,kind:"mark",box:box(sx-8,sy-8,16,8+strokes*4)});
        continue;
      }
      const above=m.value.kind!=="dynamic",y=target.y+(above?-16:18);
      primitives.push({kind:"mark",objectId:id,mark:m.value.kind,symbol:m.value.symbol??String(m.value.strokes??""),x:target.x,y});
      hits.push({objectId:id,kind:"mark",box:box(target.x-8,y-8,16,16)});
    }
    if(showPractice)for(const [id,a] of Object.entries(doc.practice.annotations)){
      if(a.state!=="active"||a.payload?.kind!=="practice-text")continue;
      const t=placedHeads.get(a.targets[0]);if(!t)continue;
      primitives.push({kind:"practice",objectId:id,text:a.payload.text,x:t.x,y:t.y+28});
    }
    for(const [id,r] of Object.entries(s.relations)){
      const support=supportOf(r.kind);
      if(["beam","tie","slur","tuplet","grace","hairpin","octave","alternation"].includes(r.kind))continue;
      unsupported.push({id,kind:r.kind,reason:support.note});
    }
    const top=Math.min(...primitives.filter(p=>p.measureId===measureId||p.kind==="beam").flatMap(p=>[p.y,p.y1,p.y2,p.cy,p.box?.y].filter(finite)),staffTop0);
    const bot=Math.max(...primitives.flatMap(p=>[p.y,p.y1,p.y2,p.cy,p.box?p.box.y+p.box.h:null].filter(finite)),yCursor);
    systems.push({measureId,staffBands,top,bottom:bot});
    yCursor=bot+24;
  }
  if(selected){
    const head=placedHeads.get(selected);
    if(head)primitives.push({kind:"selection",objectId:selected,box:box(head.x-HEAD_W/2-2,head.y-HEAD_H/2-2,HEAD_W+4,HEAD_H+4)});
    else{
      const hit=hits.find(item=>item.objectId===selected);
      if(hit)primitives.push({kind:"selection",objectId:selected,box:hit.box});
    }
  }
  if(caret?.measureId&&caret.offset){
    const col=columns.find(c=>c.measureId===caret.measureId&&c.offset.num===caret.offset.num&&c.offset.den===caret.offset.den);
    const system=systems.find(item=>item.measureId===caret.measureId);
    const band=system?.staffBands.find(item=>item.staffId===caret.staffId)??system?.staffBands[0];
    if(col&&band)primitives.push({kind:"caret",measureId:caret.measureId,x:col.x,y1:band.staffTop-8,y2:band.staffBottom+8});
  }
  const height=Math.ceil(yCursor+16),sceneWidth=Math.ceil(maxRight);
  const scene={width:sceneWidth,height,scroll,zoom:1,systems,columns,primitives,hits,conflicts,unsupported,
    staffTop:systems[0]?.staffBands[0]?.staffTop??48,staffBottom:systems.at(-1)?.staffBands.at(-1)?.staffBottom??88,
    heads:[...placedHeads.values()]};
  const scaled=scaleScene(scene,zoom);scaled.zoom=zoom;
  scaled.hit=(x,y,opt)=>hitTest(scaled,x,y,opt);
  return freeze(scaled);
}
export {hitTest};
