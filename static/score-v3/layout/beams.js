// Beam geometry after connections are already stored. Infeasible mixed
// stems keep the original relation and report a uniform-stem fallback.
import {finite} from "./metrics.js";
const vote=(events,stems)=>{
  let n=0;
  for(const id of events){const d=stems.get(id);if(d==="up")n++;else if(d==="down")n--;}
  return n>0?"up":n<0?"down":"auto";
};
function fit(members,firstX,span){
  const maxSlope=Math.min(.25,14/Math.max(1,span)),candidates=[];
  const slopes=members.length===1?[0]:Array.from({length:33},(_,i)=>(i-16)*maxSlope/16);
  for(const slope of slopes){
    let lo=-Infinity,hi=Infinity;
    for(const p of members){
      const len=(p.grace?19:27)+Math.max(0,p.flags-1)*7,delta=slope*(p.x-firstX);
      if(p.up)hi=Math.min(hi,p.high-len-delta);else lo=Math.max(lo,p.low+len-delta);
    }
    if(lo>hi)continue;
    const origin=Number.isFinite(lo)&&Number.isFinite(hi)?(lo+hi)/2:Number.isFinite(hi)?hi:lo;
    const cost=members.reduce((sum,p)=>sum+Math.abs(origin+slope*(p.x-firstX)-(p.up?p.high:p.low)),0)+Math.abs(slope)*span*.4;
    candidates.push({origin,slope,cost});
  }
  return candidates.sort((a,b)=>a.cost-b.cost)[0]??null;
}
function placeStems(local,beamY){
  const stemsOut=[];
  for(const p of local){
    const ordered=[...p.heads].sort((a,b)=>p.up?b.y-a.y:a.y-b.y),sign=p.up?1:-1;
    let shifted=false;
    for(const [i,h] of ordered.entries()){
      shifted=i>0&&Math.abs(ordered[i-1].y-h.y)<=5&&!shifted;
      h.x=p.x+(shifted?sign*12:0);h.up=p.up;h.stemX=p.x+sign*(h.grace?4:6);h.stemY=beamY(h.stemX);h.drawStem=i===0;
      stemsOut.push(h);
    }
    p.sx=ordered[0].stemX;p.up=ordered[0].up;
  }
  return stemsOut;
}
export function layoutBeam(beam,placed,options={}){
  const members=beam.members.map((id,index)=>{
    const heads=(placed.headsByEvent.get(id)??[]).filter(h=>Number.isFinite(h.x));
    if(!heads.length){
      const rest=placed.events.get(id);
      return rest?{id,index,rest:true,x:rest.x,high:rest.y,low:rest.y,flags:0,grace:false,staff:rest.staff,heads:[]}:null;
    }
    return {id,index,rest:false,x:heads[0].x,high:Math.min(...heads.map(h=>h.y)),low:Math.max(...heads.map(h=>h.y)),
      flags:heads[0].flags,grace:heads[0].grace,staff:heads[0].staff,heads,stem:heads[0].stem};
  });
  const local=members.filter(p=>p&&!p.rest);
  const leftX=Number.isFinite(options.leftX)?options.leftX:null,rightX=Number.isFinite(options.rightX)?options.rightX:null;
  if(!local.length||local.length<2&&leftX===null&&rightX===null)return {status:"skip",paths:[],stems:[],conflicts:[]};
  const stems=new Map(local.map(p=>[p.id,p.stem]));
  const explicit=vote(local.map(p=>p.id),stems);
  const mean=local.reduce((s,p)=>s+(p.high+p.low)/2,0)/local.length;
  const staffs=[...new Set(local.map(p=>p.staff))],cross=staffs.length>1;
  const mixed=!!beam.mixed,uniform=explicit!=="auto"?explicit==="up":mean<placed.midY;
  for(const p of local){
    const dir=stems.get(p.id);
    p.up=mixed?(dir==="up"||dir==="down"?dir==="up":cross?p.staff!==staffs[0]:(p.high+p.low)/2<placed.midY):uniform;
  }
  const first=local[0],last=local.at(-1),span=Math.max(1,(rightX??last.x)-(leftX??first.x));
  let fitted=fit(local,first.x,Math.max(1,last.x-first.x)),fallback=null;
  if(!fitted){
    fallback="uniform-stem";
    local.forEach(p=>p.up=uniform);
    fitted=fit(local,first.x,Math.max(1,last.x-first.x));
  }
  if(!fitted)return {status:"conflict",paths:[],stems:[],conflicts:[{code:"beam-geometry",targets:[options.id,...beam.members],
    message:"符梁几何无可行解，已保留连接与用户方向意图",fallback:"straight-stub",intent:{mixed:beam.mixed,fan:beam.fan}}]};
  const {origin,slope}=fitted,beamY=x=>origin+slope*(x-first.x);
  const spacing=(i)=>beam.fan==="accelerate"?7-4*(i/Math.max(1,beam.members.length-1)):beam.fan==="decelerate"?3+4*(i/Math.max(1,beam.members.length-1)):5;
  const paths=[],conflicts=[];
  if(fallback)conflicts.push({code:"beam-geometry",targets:[options.id,...beam.members],
    message:"混合符干间距不足，当前显示统一方向；用户设定未改",fallback,intent:{mixed:beam.mixed,fan:beam.fan,stems:Object.fromEntries(stems)}});
  const stemsOut=placeStems(local,beamY);
  const levelY=(x,i,up,level)=>beamY(x)+(up?1:-1)*level*spacing(i);
  const stub=(x1,x2,up,level,i)=>{
    if(!(x2>x1)||!finite(x1)||!finite(x2))return;
    const y1=levelY(x1,i,up,level),y2=levelY(x2,i,up,level);
    if(finite(y1)&&finite(y2))paths.push({x1,y1,x2,y2,level:level+1,continuation:true,fan:beam.fan,hook:false});
  };
  if(local.length===1){
    const p=local[0],levels=Math.max(beam.levels[p.index-1]??0,beam.levels[p.index]??0,1);
    if(leftX!==null)for(let level=0;level<levels;level++)stub(leftX,p.sx,p.up,level,p.index);
    if(rightX!==null)for(let level=0;level<levels;level++)stub(p.sx,rightX,p.up,level,p.index);
    return {status:fallback?"fallback":"ok",paths,stems:stemsOut,conflicts,direction:uniform?"up":"down"};
  }
  if(leftX!==null){
    const edge=beam.levels[Math.max(0,local[0].index-1)]??beam.levels[0]??1;
    for(let level=0;level<edge;level++)stub(leftX,local[0].sx,local[0].up,level,local[0].index);
  }
  for(let i=0;i<beam.levels.length;i++){
    const a=members[i],b=members[i+1];
    if(!a&&!b)continue;
    if(a&&!local.includes(a)&&!(a.rest&&local.some(p=>p.index===i||p.index===i+1)))continue;
    if(b&&!local.includes(b)&&!(b.rest&&local.some(p=>p.index===i||p.index===i+1)))continue;
    const left=a&&!a.rest?a:local.find(p=>p.index<i)??local[0];
    const right=b&&!b.rest?b:local.find(p=>p.index>i)??local.at(-1);
    if(!left||!right)continue;
    const x1=a?.sx??a?.x??left.sx,x2=b?.sx??b?.x??right.sx;
    if(!(x2>x1))continue;
    const up=a?.up??b.up,other=b?.up??a.up;
    for(let level=0;level<beam.levels[i];level++){
      const y1=levelY(x1,i,up,level),y2=levelY(x2,i+1,up,level);
      if(!finite(y1)||!finite(y2))continue;
      paths.push({x1,y1,x2,y2,level:level+1,continuation:!!options.continuation,fan:beam.fan,hook:false});
      if(b&&!b.rest&&other!==up&&level)for(const h of b.heads)h.stemY=other?Math.min(h.stemY,y2):Math.max(h.stemY,y2);
    }
  }
  if(rightX!==null){
    const edge=beam.levels[local.at(-1).index]??beam.levels.at(-1)??1;
    for(let level=0;level<edge;level++)stub(local.at(-1).sx,rightX,local.at(-1).up,level,local.at(-1).index);
  }
  for(const p of local){
    const l=beam.levels[p.index-1]??0,r=beam.levels[p.index]??0;
    for(let level=Math.max(l,r);level<p.flags;level++){
      const hook=beam.hooks.find(h=>h.event===p.id&&h.level===level+1);
      const toRight=hook?hook.side==="right":!l?true:!r?false:r>=l;
      const neighbor=members[p.index+(toRight?1:-1)],target=neighbor?.sx??neighbor?.x??(toRight?p.sx+18:p.sx-18);
      const dx=target-p.sx,len=Math.sign(dx|| (toRight?1:-1))*Math.min(p.grace?9:14,Math.abs(dx||14)*.35||14);
      paths.push({x1:p.sx,y1:levelY(p.sx,p.index,p.up,level),x2:p.sx+len,y2:levelY(p.sx+len,p.index,p.up,level),level:level+1,hook:true,fan:beam.fan,continuation:false});
    }
  }
  return {status:fallback?"fallback":"ok",paths,stems:stemsOut,conflicts,direction:uniform?"up":"down"};
}
export function unbeamedStem(heads){
  if(!heads.length)return [];
  const up=heads[0].stem==="up"||heads[0].stem!=="down"&&heads[0].staffStep<4;
  const ordered=[...heads].sort((a,b)=>up?b.y-a.y:a.y-b.y),sign=up?1:-1,x=heads[0].x;
  let shifted=false;
  return ordered.map((h,i)=>{
    shifted=i>0&&Math.abs(ordered[i-1].y-h.y)<=5&&!shifted;
    const grace=h.grace,stemX=x+sign*(grace?4:6);
    return {...h,x:x+(shifted?sign*12:0),up,stemX,stemY:(up?Math.min(...heads.map(n=>n.y)):Math.max(...heads.map(n=>n.y)))-sign*(grace?19:30),drawStem:i===0,unbeamed:true};
  });
}
