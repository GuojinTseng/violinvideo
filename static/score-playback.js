import {pitchInfo,meterLength} from "./score-editor.js";

export const A4=442;
const FIFTHS={F:-4,C:-3,G:-2,D:-1,A:0,E:1,B:2};
const EPS=1e-6;
// Pythagorean tuning: the written spelling determines the position on the
// pure-fifth chain; normalize by octaves to the written MIDI register.
export function pureFifthHz(note,key="") {
  const p=pitchInfo(note,key);
  if(!p)throw Error("无效音高");
  const alteration=p.accidental[0]==="#"?p.accidental.length:p.accidental[0]==="b"?-p.accidental.length:0;
  const fifths=FIFTHS[p.letter]+7*alteration;
  const raw=A4*(3/2)**fifths;
  const target=A4*2**((note.midi-69)/12);
  return raw*2**Math.round(Math.log2(target/raw));
}
export function playbackPlan(editor,{from=1,to=editor.measures,bpm=80,phrase=null,expressive=true}={}){
  const seconds=60/bpm;
  if(!Number.isFinite(seconds)||bpm<20||bpm>300)throw Error("速度须在 20–300 BPM 之间。");
  const bars=[],notes=[],byMeasure=new Map();
  for(const n of editor.notes){if(!byMeasure.has(n.measure))byMeasure.set(n.measure,[]);byMeasure.get(n.measure).push(n);}
  const staves=[...new Set([...editor.notes.map(n=>n.staff),...editor.headers.map(h=>h.staff)])];
  let cursor=0;
  for(let measure=1;measure<=editor.measures;measure++){
    const bar=byMeasure.get(measure)||[];
    const meter=Math.max(0,...staves.map(s=>meterLength(editor.header(measure,s,"meter"))||0));
    const end=Math.max(0,...bar.filter(n=>!n.grace).map(n=>n.onset+n.duration));
    const length=Math.max(meter,end)||4;
    bars.push({measure,start:cursor,end:cursor+length*seconds});
    const graceGroups=new Map();
    for(const n of bar.filter(n=>n.grace)){
      const key=[n.staff,n.voice,n.onset].join("/");
      if(!graceGroups.has(key))graceGroups.set(key,[]);
      graceGroups.get(key).push(n);
    }
    for(const n of bar){
      const key=[n.staff,n.voice,n.onset].join("/"),graces=(graceGroups.get(key)||[]).slice().sort((a,b)=>Number(a._id.slice(1))-Number(b._id.slice(1))).filter((x,i,a)=>!x.chordId||a.findIndex(y=>y.chordId===x.chordId)===i);
      const main=bar.filter(x=>!x.grace&&x.staff===n.staff&&x.voice===n.voice&&x.onset===n.onset);
      // Approximate graces within the main note's time; never lengthen the bar.
      const allowance=graces.length?Math.min(.125*graces.length,main.length?Math.min(...main.map(x=>x.duration))/3:.125*graces.length,Math.max(0,length-n.onset)):0;
      const step=graces.length?allowance/graces.length:0;
      const onset=n.onset+(n.grace?Math.max(0,graces.findIndex(x=>x._id===n._id||n.chordId&&x.chordId===n.chordId))*step:allowance);
      const duration=n.grace?step:Math.max(0,n.duration-allowance);
      if(duration<=0)continue;
      const start=cursor+onset*seconds, stop=start+duration*seconds;
      notes.push({...n,start,end:stop,hz:pureFifthHz(n,editor.header(measure,n.staff,"key"))});
    }
    cursor+=length*seconds;
  }
  notes.sort((a,b)=>a.start-b.start||a.midi-b.midi);
  const index=new Map(notes.map(n=>[n._id,n]));
  const lines=(editor.ranges||[]).map(r=>({r,a:index.get(r.start),b:index.get(r.end)})).filter(x=>x.a&&x.b);
  const slurs=new Map(), originalSlurs=new Map();
  const notation=(editor.notationSlurs||[]).map(r=>({...r,type:"slur"}));
  for(const r of [...lines.filter(x=>x.r.type==="slur").map(x=>x.r),...notation]){
    const members=editor.rangeNotes(r).filter(n=>index.has(n._id));
    const onsets=[...new Set(members.map(n=>n.measure+"/"+n.onset))];
    for(const n of members){const i=onsets.indexOf(n.measure+"/"+n.onset);const target=notation.includes(r)?originalSlurs:slurs,prior=target.get(n._id);target.set(n._id,{in:!!prior?.in||i>0,out:!!prior?.out||i<onsets.length-1});}
  }
  const intensity={pp:25,p:40,mp:52,mf:65,f:82,ff:100,sfz:89};
  const marks=new Map(),markTimes=new Map();
  function gainAt(n,time,base,lastMark){
    const curve=lines.find(({r,a,b})=>(r.type==="crescendo"||r.type==="diminuendo")&&time>=a.start-EPS&&time<=b.end+EPS);
    if(curve){const {r,a,b}=curve;return (r.from+(r.to-r.from)*Math.max(0,Math.min(1,(time-a.start)/Math.max(EPS,b.end-a.start))))/65;}
    const prior=lines.filter(({r,b})=>(r.type==="crescendo"||r.type==="diminuendo")&&b.end<=time+EPS&&b.end>=lastMark).sort((a,b)=>b.b.end-a.b.end)[0];
    return prior?prior.r.to/65:base;
  }
  const voices=[],pending=new Map();
  for(const n of notes){
    const lane=n.staff+"/"+n.voice;
    if(n.annotation?.dynamic){marks.set(lane,intensity[n.annotation.dynamic]||65);markTimes.set(lane,n.start);}
    const base=(marks.get(lane)||65)/65;
    const factor=expressive?(n.annotation?.accent==="marcato"?1.35:n.annotation?.accent==="accent"?1.18:1):1;
    const gainFrom=expressive?gainAt(n,n.start,base,markTimes.get(lane)??-Infinity)*factor:1;
    const gainTo=expressive?gainAt(n,n.end,base,markTimes.get(lane)??-Infinity):1;
    const naturalSlur=originalSlurs.get(n._id), plannedSlur=expressive?slurs.get(n._id):null;
    const slur={in:naturalSlur?.in||plannedSlur?.in,out:naturalSlur?.out||plannedSlur?.out};
    const key=[n.staff,n.voice,n.midi].join("/");
    const previous=pending.get(key);
    if(n.tieClose&&previous&&Math.abs(previous.end-n.start)<EPS&&Math.abs(previous.hz-n.hz)<EPS){
      previous.end=n.end;previous.gainTo=gainTo;previous.legatoOut=!!slur?.out;
      if(!n.tieOpen)pending.delete(key);
    }else{
      const tone={start:n.start,end:n.end,hz:n.hz,midi:n.midi,gainFrom,gainTo,legatoIn:!!slur?.in,legatoOut:!!slur?.out};
      voices.push(tone);
      if(n.tieOpen)pending.set(key,tone);else pending.delete(key);
    }
  }
  let start=bars.find(b=>b.measure===from)?.start??0,end=bars.find(b=>b.measure===to)?.end??cursor;
  if(phrase){
    const a=index.get(phrase.start),b=index.get(phrase.end);
    if(!a||!b||b.end<=a.start)throw Error("练习区间没有有效音符。");
    start=a.start;end=Math.max(b.end,a.end);
  }
  const clip=items=>items.filter(n=>n.start<end-EPS&&n.end>start+EPS).map(n=>{
    const left=Math.max(n.start,start),right=Math.min(n.end,end);
    const clipped={...n,start:left-start,end:right-start};
    if(n.gainFrom!=null){const t=x=>(x-n.start)/Math.max(EPS,n.end-n.start);clipped.gainFrom=n.gainFrom+(n.gainTo-n.gainFrom)*t(left);clipped.gainTo=n.gainFrom+(n.gainTo-n.gainFrom)*t(right);}
    return clipped;
  });
  return {bars:clip(bars),notes:clip(notes),voices:clip(voices),duration:Math.max(0,end-start)};
}

export class ScorePlayer {
  constructor(onFrame,onState){
    this.onFrame=onFrame;this.onState=onState;this.state="stopped";this.position=0;this.generation=0;this.sources=new Set();
  }
  async prepare(){
    if(!this.context){
      const C=globalThis.AudioContext||globalThis.webkitAudioContext;
      if(!C)throw Error("当前浏览器不支持音频播放。");
      this.context=new C();
      this.master=this.context.createGain();this.master.gain.value=.5;
      this.compressor=this.context.createDynamicsCompressor();this.master.connect(this.compressor).connect(this.context.destination);
    }
    await this.context.resume();
    if(!this.loading){
      const context=this.context;
      this.loading=(async()=>{
        try{
          const response=await fetch("/violin-samples",{signal:AbortSignal.timeout(3000)});
          if(!response.ok)throw Error("音色库不可用");
          const data=await response.json();
          this.samples=data.regions.map(r=>{
            const raw=atob(r.pcm),buffer=context.createBuffer(1,r.loopLength,r.sampleRate),channel=buffer.getChannelData(0);
            // Use only the steady sampled bow loop, free from attack pitch drift.
            for(let i=0;i<channel.length;i++){
              const j=r.loopStart+i;
              channel[i]=r.bits===8?(raw.charCodeAt(j)-128)/128:((raw.charCodeAt(j*2)|raw.charCodeAt(j*2+1)<<8)<<16>>16)/32768;
            }
            const mean=channel.reduce((a,b)=>a+b,0)/channel.length;
            const peak=channel.reduce((a,b)=>Math.max(a,Math.abs(b-mean)),.01);
            for(let i=0;i<channel.length;i++)channel[i]=(channel[i]-mean)/peak*.8;
            return {...r,buffer};
          });
        }catch{this.samples=[];}
      })();
    }
    await this.loading;
  }
  setVolume(value){this.volume=value;if(this.master)this.master.gain.value=value;}
  tone(note,when,length){
    if(length<=0)return;
    const c=this.context, sample=this.samples?.find(r=>r.low<=note.midi&&r.high>=note.midi);
    let source;
    if(sample){
      source=c.createBufferSource();source.buffer=sample.buffer;source.loop=true;
      source.playbackRate.value=note.hz/sample.loopHz;
    }else{
      source=c.createOscillator();
      // Bow-like harmonic spectrum; deliberately no frequency vibrato.
      const harmonics=Float32Array.from([0,1,.7,.42,.3,.24,.36,.2,.14,.1,.08,.06]);
      source.setPeriodicWave(c.createPeriodicWave(new Float32Array(harmonics.length),harmonics));
      source.frequency.value=note.hz;
    }
    const gain=c.createGain(),end=when+length,attack=Math.min(note.legatoIn ? .008 : .035,length*.24),release=Math.min(note.legatoOut ? .008 : .045,length*.22);
    const from=.23*Math.max(0,Math.min(2,note.gainFrom??1)),to=.23*Math.max(0,Math.min(2,note.gainTo??1));
    gain.gain.setValueAtTime(0,when);gain.gain.linearRampToValueAtTime(from,when+attack);
    gain.gain.linearRampToValueAtTime(to,end-release);gain.gain.linearRampToValueAtTime(0,end);
    source.connect(gain).connect(this.master);
    this.sources.add(source);
    source.onended=()=>{this.sources.delete(source);source.disconnect();gain.disconnect();};
    source.start(when);source.stop(end+.005);
  }
  clear(){
    clearInterval(this.timer);this.timer=null;
    for(const source of this.sources){try{source.stop();}catch{}}
    this.sources.clear();
  }
  async play(plan,{loop=false,resume=false}={}){
    this.clear();const generation=++this.generation;
    this.state="loading";this.onState(this.state);
    try{await this.prepare();}catch(e){if(generation===this.generation){this.state="stopped";this.onState(this.state,e.message);}return;}
    if(generation!==this.generation)return;
    if(!resume){this.plan=plan;this.loop=loop;this.position=0;}
    if(!this.plan?.voices.length){this.stop("没有可播放的音符");return;}
    this.master.gain.value=this.volume??.5;
    this.startAt=this.context.currentTime+.06-this.position;
    this.index=0;this.state="playing";this.onState(this.state);
    this.tick();this.timer=setInterval(()=>this.tick(),25);
  }
  tick(){
    const now=this.context.currentTime,position=Math.max(0,now-this.startAt),plan=this.plan;
    if(position>=plan.duration-EPS){
      if(!this.loop){this.onFrame(plan.duration,plan);this.stop("播放完毕");return;}
      this.clear();this.startAt=now+.06;this.index=0;this.position=0;
      this.timer=setInterval(()=>this.tick(),25);this.onFrame(0,plan);return;
    }
    while(this.index<plan.voices.length&&plan.voices[this.index].start<=position+.13){
      const n=plan.voices[this.index++],when=Math.max(now+.002,this.startAt+n.start);
      this.tone(n,Math.max(when,this.startAt),this.startAt+n.end-Math.max(when,this.startAt));
    }
    this.position=position;
    this.onFrame(position,plan);
  }
  pause(){if(this.state!=="playing")return;this.generation++;this.position=Math.max(0,this.context.currentTime-this.startAt);this.clear();this.state="paused";this.onState(this.state);}
  stop(message=""){this.generation++;this.clear();this.position=0;this.plan=null;this.state="stopped";this.onState(this.state,message);}
  async audition(note){
    this.stop();const generation=++this.generation;this.state="loading";this.onState(this.state);
    try{await this.prepare();if(generation!==this.generation)return;this.master.gain.value=this.volume??.5;this.tone(note,this.context.currentTime+.02,.85);this.state="stopped";this.onState(this.state,note.hz.toFixed(2)+" Hz");}
    catch(e){if(generation===this.generation){this.state="stopped";this.onState(this.state,e.message);}}
  }
  close(){this.generation++;this.clear();this.context?.close().catch(()=>{});}
}
