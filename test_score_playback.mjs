import {test} from "node:test";
import assert from "node:assert/strict";
import {ScoreEditor} from "./static/score-editor.js";
import {pureFifthHz,playbackPlan,ScorePlayer} from "./static/score-playback.js";
import {readFileSync} from "node:fs";
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
test("A442 and exactly pure open-string fifths, octaves, spelling",()=>{
  const strings=[55,62,69,76].map(midi=>pureFifthHz({midi}));
  close(strings[2],442);close(strings[0],442*4/9);close(strings[1],442*2/3);close(strings[3],663);
  for(let i=1;i<strings.length;i++)close(strings[i]/strings[i-1],1.5);
  close(pureFifthHz({midi:81}),884);
  const cs=pureFifthHz({midi:73,spelling:"C#5"}),db=pureFifthHz({midi:73,spelling:"Db5"});
  close(1200*Math.log2(cs/db),1200*Math.log2(531441/524288));
});
const note=(measure,midi,onset,duration,flags={})=>({measure,midi,onset,duration,staff:1,voice:"1",...flags});
test("playback preserves duration, silent gaps, chords, tie duration and meter changes",()=>{
  const editor=new ScoreEditor({measures:4,headers:[
    {measure:1,staff:1,type:"meter",value:"M3/4"},
    {measure:3,staff:1,type:"meter",value:"M2/4"}
  ],events:[
    note(1,69,1,2,{tieOpen:true}),
    note(1,76,1,1.5,{voice:"2"}),
    note(2,69,0,1,{tieClose:true}),
    note(3,74,0,0,{grace:true}),note(3,76,0,1),
    note(4,71,1,.5)
  ]});
  const plan=playbackPlan(editor,{bpm:60});
  assert.deepEqual(plan.bars.map(b=>[b.start,b.end]),[[0,3],[3,6],[6,8],[8,10]]);
  assert.equal(plan.notes.length,6);
  const tied=plan.voices.find(n=>n.midi===69);
  close(tied.start,1);close(tied.end,4);assert.equal(plan.voices.filter(n=>n.midi===69).length,1);
  close(plan.notes.find(n=>n.grace).end,6.125);
  close(plan.notes.find(n=>n.measure===3&&!n.grace).start,6.125);
  close(plan.notes.find(n=>n.measure===3&&!n.grace).end,7);
  close(plan.duration,10);
  const range=playbackPlan(editor,{from:4,to:4,bpm:120});close(range.duration,1);close(range.notes[0].start,.5);
});
test("Bach benchmark uses all recognized notes and original 3/4 meter",()=>{
  const editor=new ScoreEditor(JSON.parse(readFileSync("omr/benchmark/bach-bwv1006-menuet1.result.json","utf8")));
  const plan=playbackPlan(editor,{bpm:60});
  assert.equal(plan.notes.length,215);assert.equal(plan.bars.length,34);close(plan.duration,102);
  assert.ok(plan.notes.every(n=>Number.isFinite(n.hz)&&n.end>n.start));
});
test("sample oscillator playback rate targets exact frequency and stops/cleans",()=>{
  let source;
  const param=()=>({setValueAtTime(){},linearRampToValueAtTime(){}});
  const gain=()=>({gain:param(),connect(){return this;},disconnect(){}});
  const player=new ScorePlayer(()=>{},()=>{});
  player.context={createBufferSource(){source={playbackRate:{},connect(){return this;},disconnect(){},start(t){this.startAt=t;},stop(t){this.endAt=t;}};return source;},createGain:gain};
  player.master=gain();
  player.samples=[{low:0,high:127,loopHz:232.10526315789474,buffer:{}}];
  player.tone({midi:69,hz:442},2,1);
  close(source.playbackRate.value*player.samples[0].loopHz,442);
  assert.equal(source.loop,true);close(source.startAt,2);close(source.endAt,3.005);
  player.stop();assert.equal(player.sources.size,0);
});
