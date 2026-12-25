import {test} from "node:test";
import assert from "node:assert/strict";
import {ScoreEditor} from "./static/score-editor.js";
import {playbackPlan} from "./static/score-playback.js";
import {practiceFrame,summarizePractice,practiceTraceSVG,recurringPractice} from "./static/score-practice.js";
import {staffSVG} from "./static/score.js";
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
const event=(measure,midi,onset,duration,voice="1")=>({measure,midi,onset,duration,staff:1,voice});
function editor(){return new ScoreEditor({measures:3,headers:[{measure:1,staff:1,type:"meter",value:"M3/4"}],events:[
  event(2,76,0,1),event(1,69,1,2),event(2,78,1,2),event(3,81,0,1),event(1,60,1,1,"2")
]});}
test("cross-measure bow group allocates amount proportional to note length and can be manually overridden",()=>{
  const e=editor(),a=e.notes[1],b=e.notes[2];
  e.mark(1,true);const r=e.addRange({type:"slur",start:a._id,end:b._id,from:10,to:90});
  const travels=e.rangeNotes(e.ranges[0]).map(n=>e.bowTravel(n._id));
  assert.equal(travels.length,3);close(travels[0].from,10);close(travels[0].to,42);
  close(travels[1].from,42);close(travels[1].to,58);close(travels[2].to,90);
  e.annotate(e.notes[0]._id,{bowFrom:30,bowTo:60,shift:"up"});
  assert.deepEqual(e.bowTravel(e.notes[0]._id),{from:30,to:60,manual:true});
  assert.equal(e.reviewed.has(1),true);
  assert.throws(()=>e.addRange({type:"slur",start:a._id,end:e.notes[4]._id,from:0,to:100}));
  e.addRange({type:"slur",start:a._id,end:b._id,from:100,to:0},r);
  assert.equal(e.ranges.length,1);close(e.bowTravel(a._id).to,60);
  const json=e.export(),reloaded=new ScoreEditor(json);
  assert.equal(reloaded.ranges[0].start,a._id);assert.equal(reloaded.note(a._id).midi,69);assert.equal(reloaded.note(b._id).midi,78);
  assert.equal(reloaded.note(e.notes[0]._id).annotation.shift,"up");
  assert.match(staffSVG(reloaded,1,1,a._id),/连弓 100→0%/);
  assert.match(staffSVG(reloaded,2,1,b._id),/← 连弓/);
  assert.doesNotMatch(staffSVG(reloaded,1,1,a._id,false),/score-range-mark/);
  reloaded.remove(a._id);assert.equal(reloaded.ranges.length,0);reloaded.undo();assert.equal(reloaded.ranges.length,1);
});
test("exact phrase range includes partial bars; expressive curves and legato preserve pitch and timing",()=>{
  const e=editor(),a=e.notes[1],b=e.notes[2];
  e.addRange({type:"slur",start:a._id,end:b._id,from:0,to:100});
  e.addRange({type:"crescendo",start:a._id,end:b._id,from:20,to:80});
  const id=e.addRange({type:"phrase",start:a._id,end:e.notes[0]._id,label:"跨小节"});
  const phrase=e.ranges.find(r=>r.id===id);
  const full=playbackPlan(e,{bpm:60});
  const first=full.voices.find(n=>n.midi===69),last=full.voices.find(n=>n.midi===78);
  assert.equal(first.legatoOut,true);assert.equal(last.legatoIn,true);close(first.gainFrom,20/65);close(last.gainTo,80/65);
  close(full.voices.find(n=>n.midi===81).gainFrom,80/65);
  const flat=playbackPlan(e,{bpm:60,expressive:false});
  assert.equal(flat.voices.find(n=>n.midi===69).gainFrom,1);
  assert.equal(flat.voices.find(n=>n.midi===69).hz,first.hz);
  const slice=playbackPlan(e,{bpm:60,phrase});
  close(slice.duration,3);assert.equal(slice.bars[0].start,0);assert.equal(slice.bars[1].end,3);
  assert.deepEqual(slice.notes.map(n=>n.midi),[60,69,76]);
  assert.throws(()=>e.addRange({type:"diminuendo",start:a._id,end:b._id,from:10,to:90}));
});
test("tempo-aligned practice: chord/rest exclusion, signed cents and relative volume, persistence and repeated issues",()=>{
  const e=editor(),plan=playbackPlan(e,{bpm:60});
  const rest=practiceFrame(plan,.2,{pitch:442,db:-25});assert.equal(rest.reason,"rest");assert.equal(rest.cents,null);
  const chord=practiceFrame(plan,1.1,{pitch:442,db:-25});assert.equal(chord.reason,"chord");assert.equal(chord.cents,null);
  const frames=[rest,chord];
  for(let i=0;i<4;i++)frames.push(practiceFrame(plan,2.1+i*.1,{pitch:442*2**(20/1200),db:-25-i*4}));
  frames.push(practiceFrame(plan,2.7,{pitch:null,db:-Infinity}));
  const stats=summarizePractice(frames,plan);
  close(stats.meanAbs,20);close(stats.coverage,4/5);close(stats.within16,0);close(stats.notes[0].dbSpread,12);
  assert.match(practiceTraceSVG(frames,9,"cents"),/音分偏差/);
  for(let i=0;i<2;i++)e.addSession({id:"p"+i,date:"2026-12-23T00:00:00Z",label:"练习",duration:9,frames,summary:stats});
  const saved=new ScoreEditor(e.export());
  assert.equal(saved.sessions.length,2);close(saved.sessions[0].summary.meanAbs,20);
  const repeated=recurringPractice(saved.sessions);assert.equal(repeated[0].pitchRuns,2);assert.equal(repeated[0].volumeRuns,2);
  saved.removeSession("p0");assert.equal(saved.sessions.length,1);
});
