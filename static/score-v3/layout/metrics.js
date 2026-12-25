// Staff geometry and duration flags. Pixel values never write back to
// notation time, pitch spelling, or stored duration fields.
const ORDER={C:0,D:1,E:2,F:3,G:4,A:5,B:6};
export const STEP=10,HALF=5,HEAD_W=12,HEAD_H=10,ACC_W=12,DOT_W=8,MIN_GAP=16,GRACE_W=16;
export const CLEF_BOTTOM={
  "G:2":4*7+2,"F:4":2*7+4,"C:3":3*7+3,"C:4":4*7+1,"G:1":4*7+0,"F:3":2*7+3,"C:1":3*7+1,"C:2":3*7+5,"C:5":4*7+3
};
export function diatonic(step,octave){return octave*7+(ORDER[step]??0);}
export function clefBottom(clef){
  const key=(clef?.sign??"G")+":"+(clef?.line??2);
  return (CLEF_BOTTOM[key]??CLEF_BOTTOM["G:2"])+(clef?.octaves??0)*7;
}
export function staffStep(head,clef){return diatonic(head.step,head.octave)-clefBottom(clef);}
export function writtenFlags(duration){
  if(duration?.kind!=="written"||duration.base.num!=="1")return 0;
  const n=BigInt(duration.base.den);
  return n>0n&&(n&(n-1n))===0n?Math.min(5,n.toString(2).length-1):0;
}
export function unbeamedFlags(event,index,id){
  const written=writtenFlags(event.duration);
  if(written)return written;
  const d=index.durationOf(id);
  if(!d||d.num==="0")return event.position.kind==="grace"?1:0;
  const q=Number(d.num)/Number(d.den);
  if(!(q>0))return 0;
  return Math.max(0,Math.min(5,Math.floor(Math.log2(1/q)+1e-9)));
}
export function dotsOf(duration){return duration?.kind==="written"?duration.dots:0;}
export function finite(n){return Number.isFinite(n);}
export function box(x,y,w,h){return {x,y,w,h};}
export function contains(b,x,y){return x>=b.x&&y>=b.y&&x<=b.x+b.w&&y<=b.y+b.h;}
export function center(b){return {x:b.x+b.w/2,y:b.y+b.h/2};}
export function expand(b,p){return {x:b.x-p,y:b.y-p,w:b.w+2*p,h:b.h+2*p};}
export function union(a,b){
  if(!a)return b;if(!b)return a;
  const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
  return {x,y,w:Math.max(a.x+a.w,b.x+b.w)-x,h:Math.max(a.y+a.h,b.y+b.h)-y};
}
export function durationWeight(index,id){
  const d=index.durationOf(id);
  if(!d||d.num==="0")return 0.25;
  return Math.max(0.25,Number(d.num)/Number(d.den));
}
export function measureLength(measure,meter){
  if(measure?.length)return measure.length;
  if(meter?.groups&&meter.unit){
    const beats=meter.groups.reduce((a,b)=>a+b,0);
    return {num:String(beats*4),den:String(meter.unit)};
  }
  return null;
}
