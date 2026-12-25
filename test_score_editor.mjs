import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {ScoreEditor,pitchInfo,parsePitchName,staffBottom,beatFraction} from "./static/score-editor.js";
const data=JSON.parse(readFileSync("omr/benchmark/bach-bwv1006-menuet1.result.json","utf8"));

test("Bach benchmark: correct the 18th bar with a dotted quarter and remove duplicate",()=>{
  const e=new ScoreEditor(data);
  const bar=e.bar(18); assert.equal(bar.length,7);
  assert.ok(e.warnings(18).some(w=>w.includes("重复")));
  e.mark(18,true);
  e.update(bar.find(n=>n.midi===73)._id,{duration:1.5},{shiftFollowing:true});
  e.remove(e.bar(18).filter(n=>n.midi===68).at(-1)._id);
  assert.equal(e.bar(18).length,6);
  assert.equal(e.reviewed.has(18),false);
  assert.equal(e.warnings(18).length,0);
  assert.deepEqual(e.bar(18).filter(n=>n.voice==="1a").map(n=>[n.midi,n.onset,n.duration]),[[73,0,1.5],[76,1.5,.5],[75,2,.5],[78,2.5,.5]]);
  // Independent LilyPond reference, not the predicted results.
  const corrected=e.export();delete corrected.preview;
  const report=JSON.parse(execFileSync("python3",["-c",`
import sys,json
sys.path.insert(0,"omr/benchmark")
from evaluate_bach_menuet import ground_truth, model_events, metrics, ROOT, BASE
ref=ground_truth((ROOT/(BASE+".ly")).read_text())
print(json.dumps(metrics(ref,model_events(json.load(sys.stdin)))))
`],{input:JSON.stringify(corrected),encoding:"utf8"}));
  assert.equal(report.exact_pitch_onset_duration.matched,214);
  assert.equal(report.exact_pitch_onset_duration.f1,1);
  e.undo();assert.equal(e.bar(18).length,7);
  e.undo();assert.equal(e.reviewed.has(18),true);
  e.redo();e.redo();assert.equal(e.bar(18).length,6);
});
test("pitch editing, fractional timing, and draft reload",()=>{
  const e=new ScoreEditor(data),n=e.bar(1)[0];
  assert.equal(pitchInfo({midi:73,token:"4cc#"}).name,"C♯5");
  assert.equal(pitchInfo({midi:61,spelling:"Db4"}).name,"D♭4");
  assert.equal(staffBottom("G2"),30);assert.equal(staffBottom("F4"),18);
  assert.equal(beatFraction(1/3),"1/3");
  e.mark(1,true);
  e.update(n._id,{midi:75,spelling:"Eb5"});
  assert.equal(e.note(n._id).token,undefined);
  assert.equal(pitchInfo(e.note(n._id)).name,"E♭5");
  assert.equal(e.reviewed.has(1),false);
  const id=e.add({measure:1,staff:1,midi:69,onset:1/3,duration:.25});
  assert.equal(e.note(id).onsetFraction,"1/3");
  assert.throws(()=>e.update(id,{midi:200}));
  e.mark(1,true);
  const reloaded=new ScoreEditor(JSON.parse(JSON.stringify(e.export())));
  assert.equal(reloaded.notes.length,216);assert.equal(reloaded.reviewed.has(1),true);
  assert.equal(reloaded.export().reviewed,false);
  assert.equal(reloaded.source.originalKern,data.kern);
});

test("violin annotations preserve OMR note and review state, survive export and undo",()=>{
  const e=new ScoreEditor(data), n=e.bar(1)[0], id=n._id;
  e.mark(1,true);
  e.annotate(id,{bow:"down",bowZone:"frog",accent:"accent",articulation:"detaché",finger:"0",string:"A",position:"1",dynamic:"mf",text:"右手放松"});
  assert.deepEqual(e.note(id).annotation,{bow:"down",bowZone:"frog",accent:"accent",articulation:"detaché",finger:"0",string:"A",position:"1",dynamic:"mf",text:"右手放松"});
  assert.equal(e.note(id).token,n.token);
  assert.equal(e.note(id).midi,n.midi);assert.equal(e.note(id).duration,n.duration);
  assert.equal(e.reviewed.has(1),true);
  e.measureNote(1,"弓根换弓时保持音量");
  assert.equal(e.measureNotes[1],"弓根换弓时保持音量");assert.equal(e.reviewed.has(1),true);
  e.undo();assert.equal(e.measureNotes[1],undefined);assert.equal(e.note(id).annotation.finger,"0");
  e.undo();assert.equal(e.note(id).annotation,undefined);
  e.redo();e.redo();
  const reloaded=new ScoreEditor(JSON.parse(JSON.stringify(e.export())));
  assert.equal(reloaded.bar(1)[0].annotation.bow,"down");assert.equal(reloaded.measureNotes[1],"弓根换弓时保持音量");
  assert.equal(reloaded.reviewed.has(1),true);
  e.annotate(id,{bow:"up",bowZone:"tip",finger:"invalid",text:""});
  assert.equal(e.note(id).annotation.bow,"up");assert.equal(e.note(id).annotation.bowZone,"tip");
  assert.equal(e.note(id).annotation.finger,undefined);assert.equal(e.note(id).annotation.text,undefined);
  e.update(id,{midi:n.midi+1});
  assert.equal(e.note(id).annotation.bow,"up");assert.equal(e.reviewed.has(1),false);
  e.remove(id);assert.equal(e.note(id),undefined);
  e.undo();assert.equal(e.note(id).annotation.bow,"up");
});

test("annotation signs render in staff layer; personal text is escaped; can hide marks",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const e=new ScoreEditor(data),n=e.bar(1)[0];
  e.annotate(n._id,{bow:"up",bowZone:"tip",accent:"accent",finger:"3",text:"<test>"});
  const visible=staffSVG(e,1,1,n._id,true);
  assert.ok(visible.includes("score-annotation-mark"));
  assert.ok(visible.includes("弓尖"));
  assert.ok(visible.includes("3 指"));
  assert.ok(visible.includes("&lt;test&gt;"));
  assert.ok(!visible.includes("<test>"));
  assert.ok(!staffSVG(e,1,1,n._id,false).includes("score-annotation-mark"));
});

test("staff SVG has intrinsic dimensions and preserves minimum readable width",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const svg=staffSVG(new ScoreEditor(data),1,1,null);
  const dimensions=svg.match(/viewBox="0 0 (\d+) (\d+)" width="(\d+)" height="(\d+)" style="min-width:(\d+)px"/);
  assert.ok(dimensions);
  assert.equal(dimensions[1],dimensions[3]);
  assert.equal(dimensions[2],dimensions[4]);
  assert.equal(dimensions[1],dimensions[5]);
  assert.ok(Number(dimensions[2])>100);
});

test("staff draws recognized key signature, stacked meter and only necessary accidentals",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const e=new ScoreEditor(data), svg=staffSVG(e,1,1,null);
  const signature=svg.match(/<g class="score-key-signature"[^>]*>(.*?)<\/g>/)[1];
  assert.equal((signature.match(/♯/g)||[]).length,4);
  assert.match(svg,/<g class="score-time-signature"[^>]*>.*>3<\/text>.*>4<\/text>/);
  assert.doesNotMatch(svg,/class="score-note-accidental"/);
  const other=new ScoreEditor({measures:2,headers:[{measure:1,staff:1,type:"key",value:"b-e-"}],events:[
    {measure:1,staff:1,voice:"1",midi:70,onset:0,duration:1,spelling:"Bb4"},
    {measure:1,staff:1,voice:"1",midi:71,onset:1,duration:1,spelling:"B4"},
    {measure:1,staff:1,voice:"1",midi:70,onset:2,duration:1,spelling:"Bb4"},
    {measure:2,staff:1,voice:"1",midi:70,onset:0,duration:1,spelling:"Bb4"}
  ]});
  const flat=staffSVG(other,1,1,null);
  assert.equal((flat.match(/<g class="score-key-signature"[^>]*>(.*?)<\/g>/)[1].match(/♭/g)||[]).length,2);
  assert.deepEqual([...flat.matchAll(/class="score-note-accidental"[^>]*>(.*?)<\/text>/g)].map(x=>x[1]),["♮","♭"]);
  assert.doesNotMatch(staffSVG(other,2,1,null),/class="score-note-accidental"/);
});

test("original slurs load from recognition tokens and are separate from practice plans",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const e=new ScoreEditor(data);
  assert.ok(e.notationSlurs.length>0);
  assert.equal(e.ranges.length,0);
  assert.match(staffSVG(e,2,1,null,false),/score-notation-slur/);
  const r=e.notationSlurs.find(r=>e.note(r.start).measure===2);
  e.mark(2,true);
  e.removeNotationSlur(r.start,r.end);
  assert.equal(e.reviewed.has(2),false);
  assert.ok(!new ScoreEditor(e.export()).notationSlurs.some(x=>x.start===r.start&&x.end===r.end));
  e.undo();assert.ok(e.notationSlurs.some(x=>x.start===r.start&&x.end===r.end));
  e.redo();e.addNotationSlur(r.start,r.end);
  assert.equal(e.ranges.length,0);
  assert.throws(()=>e.addNotationSlur(r.end,r.start));
});
test("tie flags render independently from original slurs and practice marks",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const e=new ScoreEditor({events:[{measure:1,staff:1,voice:"1",midi:69,onset:0,duration:1,tieOpen:true},{measure:1,staff:1,voice:"1",midi:69,onset:1,duration:1,tieClose:true}]});
  assert.match(staffSVG(e,1,1,null,false),/score-notation-tie/);
});

test("pitch name input supports printed accidentals and preserves enharmonic spelling",()=>{
  assert.deepEqual(parsePitchName("D5"),{midi:74,spelling:"D5"});
  assert.deepEqual(parsePitchName(" e♭5 "),{midi:75,spelling:"Eb5"});
  assert.deepEqual(parsePitchName("D♯5"),{midi:75,spelling:"D#5"});
  assert.deepEqual(parsePitchName("F♮5"),{midi:77,spelling:"Fn5"});
  assert.deepEqual(parsePitchName("C𝄪5"),{midi:74,spelling:"C##5"});
  assert.throws(()=>parsePitchName("74"));assert.throws(()=>parsePitchName("C#b5"));assert.throws(()=>parsePitchName("C10"));
  const e=new ScoreEditor(data),id=e.bar(1)[0]._id;
  e.update(id,parsePitchName("E♭5"));assert.equal(pitchInfo(e.note(id)).name,"E♭5");
  e.undo();assert.equal(e.note(id).midi,e.bar(1)[0].midi);
});

test("manual stem and flag directions persist, preserve pitch and duration, and support undo",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const e=new ScoreEditor({events:[
    {measure:1,staff:1,voice:"1",midi:79,onset:0,duration:.5,token:"8gg/"},
    {measure:1,staff:1,voice:"1",midi:60,onset:1,duration:.5,token:"8c"+String.fromCharCode(92)},
    {measure:1,staff:1,voice:"1",midi:76,onset:2,duration:4}
  ]});
  const [a,b,c]=e.bar(1);
  const noteSVG=(editor,n)=>staffSVG(editor,1,1,n._id).split('data-note="'+n._id+'"')[1].split("</g>")[0];
  assert.equal(a.stemDirection,"up");assert.equal(b.stemDirection,"down");
  assert.match(noteSVG(e,a),/score-note-stem" data-direction="up"/);
  assert.match(noteSVG(e,a),/score-note-flag" data-direction="up"/);
  assert.match(noteSVG(e,b),/score-note-stem" data-direction="down"/);
  assert.doesNotMatch(noteSVG(e,c),/score-note-stem/);
  e.mark(1,true);e.update(a._id,{stemDirection:"down"});
  assert.equal(e.reviewed.has(1),false);
  assert.match(noteSVG(e,a),/score-note-stem" data-direction="down"/);
  assert.match(noteSVG(e,a),/score-note-flag" data-direction="down"/);
  assert.equal(e.note(a._id).midi,a.midi);assert.equal(e.note(a._id).duration,a.duration);
  const loaded=new ScoreEditor(e.export());assert.equal(loaded.note(a._id).stemDirection,"down");
  e.undo();assert.equal(e.note(a._id).stemDirection,"up");assert.equal(e.reviewed.has(1),true);
  e.redo();e.update(a._id,{stemDirection:"auto"});
  assert.equal(new ScoreEditor(e.export()).note(a._id).stemDirection,"auto");
  assert.match(noteSVG(e,a),/score-note-stem" data-direction="down"/);
  assert.throws(()=>e.update(a._id,{stemDirection:"left"}));
});

test("recognized beams render primary and secondary connections, then can be split and joined independently of slurs",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const e=new ScoreEditor(data);
  const notes=e.bar(5).filter(n=>n.voice==="1a"&&n.onset>=2);
  const [a,b,c]=notes;
  assert.equal(notes.length,3);
  assert.equal(e.beamNeighbor(a._id,1).levels,1);
  assert.equal(e.beamNeighbor(b._id,1).levels,2);
  const svg=staffSVG(e,5,1,b._id,false);
  assert.equal((svg.match(/class="score-note-beam"/g)||[]).length,3);
  assert.match(svg,/data-level="2"/);
  assert.match(svg,/score-notation-slur/);
  assert.doesNotMatch(svg,/<rect[^>]*fill="#e4d9ff"/);
  assert.match(svg,/class="score-note-hit"[^>]*fill="transparent"/);
  e.mark(5,true);
  e.setBeam(b._id,c._id,1);
  const partial=staffSVG(e,5,1,b._id);
  assert.match(partial,/data-level="2" data-hook="true"/);
  assert.equal(e.reviewed.has(5),false);
  assert.equal(e.beamGroup(a._id).length,3);
  e.setBeam(a._id,b._id,0);
  assert.equal(e.beamGroup(a._id).length,1);
  assert.match(staffSVG(e,5,1,a._id),/score-note-flag/);
  const reloaded=new ScoreEditor(e.export());
  assert.equal(reloaded.beamNeighbor(a._id,1).levels,0);
  assert.equal(reloaded.beamNeighbor(b._id,1).levels,1);
  e.undo();e.undo();
  assert.equal(e.reviewed.has(5),true);
  assert.equal(e.beamNeighbor(b._id,1).levels,2);
  e.update(b._id,{stemDirection:"down"});
  assert.ok(e.beamGroup(a._id).every(n=>n.stemDirection==="down"));
  assert.throws(()=>e.setBeam(a._id,b._id,2));
  assert.throws(()=>e.setBeam(a._id,c._id,1));
  e.remove(b._id);
  assert.equal(e.beamGroup(a._id).length,1);
  assert.equal(e.beamGroup(c._id).length,1);
});

// Rhythm-only fixtures: arbitrary repeated pitches test notation, not composition.
function beamFixture(durations,directions=[],tokens=[]){
  let onset=0;
  return durations.map((duration,i)=>{const event={measure:1,staff:1,voice:"1",midi:71,onset,duration,stemDirection:directions[i]||"auto",...(tokens[i]?{token:tokens[i]}:{})};onset+=duration;return event;});
}
test("long primary beam contains alternating secondary and tertiary groups; direction conflict never breaks topology",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const e=new ScoreEditor({events:beamFixture([.5,.25,.125,.125,.25,.5],["up","down","down","up","down","up"], ["8bL","16bL","32bL","32bJ","16bJ","8bJ"])});
  const notes=e.bar(1),group=e.beamGroups(1,1)[0];
  assert.equal(group.events.length,6);assert.deepEqual(group.links.map(x=>x.levels),[1,2,3,2,1]);
  assert.equal(e.beamGroupDirection(notes[0]._id),"auto");
  const svg=staffSVG(e,1,1,notes[0]._id);
  assert.equal((svg.match(/class="score-note-beam" data-level="1"/g)||[]).length,5);
  assert.equal((svg.match(/class="score-note-beam" data-level="2"/g)||[]).length,3);
  assert.equal((svg.match(/class="score-note-beam" data-level="3"/g)||[]).length,1);
  assert.equal(new Set([...svg.matchAll(/score-note-stem" data-direction="(up|down)"/g)].map(m=>m[1])).size,1);
  e.update(notes[2]._id,{stemDirection:"up"});assert.equal(e.beamGroupDirection(notes[5]._id),"up");
  e.undo();assert.equal(e.beamGroupDirection(notes[2]._id),"auto");
  e.setBeam(notes[2]._id,notes[3]._id,1);assert.equal(e.beamGroup(notes[0]._id).length,6);
  assert.equal(e.beamNeighbor(notes[2]._id,1).levels,1);
});

test("chord events share one stem and one beam edge, no matter which notehead is selected",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const events=beamFixture([.5,.25,.25],[],["8bL","16bL","16bJJ"]);
  events.push({...events[0],midi:72},{...events[1],midi:74});
  const e=new ScoreEditor({events}),chord=e.bar(1).filter(n=>n.onset===0),second=e.bar(1).filter(n=>n.onset===.5);
  assert.equal(e.beamGroups(1,1)[0].events.length,3);assert.equal(e.beamGroup(chord[1]._id).length,5);
  assert.equal(e.beamNeighbor(chord[1]._id,1).levels,1);
  assert.equal((staffSVG(e,1,1,chord[1]._id).match(/class="score-note-stem"/g)||[]).length,3);
  e.setBeam(chord[1]._id,second[1]._id,0);assert.equal(e.beamNeighbor(chord[0]._id,1).levels,0);
  e.undo();e.update(chord[1]._id,{stemDirection:"down"});assert.equal(e.beamGroupDirection(chord[0]._id),"down");
  const loaded=new ScoreEditor(e.export());assert.equal(loaded.beamGroup(chord[1]._id).length,5);
});

test("unpaired inner hooks can flip without affecting primary beam or duration",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const e=new ScoreEditor({events:beamFixture([.5,.25,.5],[],["8bL","16b","8bJ"])}),[a,b,c]=e.bar(1);
  const hook=()=>{const m=/data-hook="true" d="M([\d.]+) [\d.]+L([\d.]+)/.exec(staffSVG(e,1,1,b._id));return Number(m[2])-Number(m[1]);};
  assert.ok(e.beamHookEditable(b._id));assert.ok(!e.beamHookEditable(a._id));
  e.update(b._id,{beamHookDirection:"left"});assert.ok(hook()<0);
  e.update(b._id,{beamHookDirection:"right"});assert.ok(hook()>0);
  assert.equal(e.note(b._id).duration,.25);assert.equal(e.beamNeighbor(b._id,1).levels,1);
  assert.equal(new ScoreEditor(e.export()).note(b._id).beamHookDirection,"right");
  e.undo();assert.ok(hook()<0);
});

test("gaps, long values, different voice/staff/bar, grace and incompatible chord durations never create accidental beams",()=>{
  const base=beamFixture([.5,.5]);
  for(const patch of [{onset:1},{onset:.25},{duration:1},{voice:"2"},{staff:2},{measure:2,onset:0},{grace:true}]){
    const e=new ScoreEditor({events:[base[0],{...base[1],...patch}]}),[a,b]=e.notes;
    assert.equal(e.beamNeighbor(a._id,1),null);assert.throws(()=>e.setBeam(a._id,b._id,1));
  }
  const e=new ScoreEditor({events:[...base,{...base[0],midi:74,duration:.25}]});assert.equal(e.beamNeighbor(e.notes[0]._id,1),null);
});

test("systematic combinations of 1–3 beam levels and mixed directions retain all valid connections",async()=>{
  const {staffSVG}=await import("./static/score.js");
  // All 3^4 duration configurations x 3 direction patterns; each edge is checked at every legal depth.
  for(let config=0;config<81;config++)for(const direction of [["auto","auto","auto","auto"],["up","down","up","down"],["down","up","down","down"]]){
    const flags=Array.from({length:4},(_,i)=>1+Math.floor(config/3**i)%3);
    const e=new ScoreEditor({events:beamFixture(flags.map(x=>2**-x),direction)}),notes=e.bar(1);
    const levels=flags.slice(1).map((x,i)=>Math.min(x,flags[i]));
    for(const [i,max] of levels.entries())for(let depth=1;depth<=max;depth++){
      e.setBeam(notes[i]._id,notes[i+1]._id,depth);assert.equal(e.beamNeighbor(notes[i]._id,1).levels,depth);
    }
    assert.equal(e.beamGroups(1,1).length,1);assert.deepEqual(e.beamGroups(1,1)[0].links.map(x=>x.levels),levels);
    const svg=staffSVG(e,1,1,notes[0]._id);
    assert.doesNotMatch(svg,/NaN|Infinity/);
    assert.equal((svg.match(/class="score-note-beam" data-level="1"/g)||[]).length,3);
    for(let level=2;level<=3;level++){
      const expected=levels.filter(x=>x>=level).length;
      assert.equal((svg.match(new RegExp(`class="score-note-beam" data-level="${level}" d=`,"g"))||[]).length,expected);
    }
  }
});

test("deleting one chord head preserves the rhythmic event's beam; removing the whole event breaks it",()=>{
  const events=beamFixture([.5,.5],[],["8bL","8bJ"]);events.push({...events[0],midi:74});
  const e=new ScoreEditor({events}),[a,b,c]=e.notes;
  e.remove(a._id);assert.equal(e.beamNeighbor(c._id,1).levels,1);assert.equal(e.beamGroup(b._id).length,2);
  e.remove(c._id);assert.equal(e.beamGroup(b._id).length,1);
  e.undo();assert.equal(e.beamNeighbor(c._id,1).levels,1);
});

test("beam count handles dotted values, tuplets and original tokens after a non-rhythm edit",async()=>{
  const {flagCount}=await import("./static/score-editor.js");
  for(const [duration,token,flags] of [[.75,"8.b",1],[.875,"8..b",1],[1/3,"12b",1],[1/6,"24b",2],[2/3,"6b",0],[.125,"32b",3],[.0625,"64b",4],[.03125,"128b",5],[1.5,"4.b",0]]){
    assert.equal(flagCount({duration,token}),flags);
    assert.equal(flagCount({duration,originalToken:token}),flags);
  }
  assert.equal(flagCount({duration:.5,originalToken:"32b"}),1);
});

test("two overlapping voices retain independent beams and automatically choose opposite sides",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const high=beamFixture([.5,.5],[],["8bL","8bJ"]).map(n=>({...n,midi:79,token:n.token.replace("b","gg")}));
  const low=beamFixture([.5,.5],[],["8bL","8bJ"]).map(n=>({...n,voice:"2",midi:60,token:n.token.replace("b","c")}));
  const e=new ScoreEditor({events:[...high,...low]}),svg=staffSVG(e,1,1,e.notes[0]._id);
  assert.equal(e.beamGroups(1,1).length,2);
  for(const n of e.notes){const shape=svg.split(`data-note="${n._id}"`)[1].split("</g>")[0];assert.match(shape,new RegExp(`data-direction="${n.voice==="1"?"up":"down"}"`));}
});

test("adjacent bars retain a beam and render continuation strokes, with undo and review invalidation",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const e=new ScoreEditor({events:[{...beamFixture([.5])[0],onset:2.5,token:"8bL"},{...beamFixture([.5])[0],measure:2,token:"8bJ"}],headers:[{measure:1,staff:1,type:"meter",value:"3/4"}]});
  const [a,b]=e.notes;assert.equal(e.beamNeighbor(a._id,1).levels,1);assert.equal(e.beamNeighbor(b._id,-1).note.measure,1);
  for(const m of [1,2]){const svg=staffSVG(e,m,1,a._id);assert.match(svg,/data-continuation="true"/);assert.doesNotMatch(svg,/NaN|Infinity/);}
  e.mark(1,true);e.mark(2,true);e.setBeam(a._id,b._id,0);assert.equal(e.reviewed.size,0);e.undo();assert.equal(e.reviewed.size,2);
  e.update(b._id,{onset:.5});assert.equal(e.beamLinks.length,0);assert.equal(e.reviewed.size,0);
});

test("confirmed rest beam is explicit, drawn as a rest without adding playable notes, invalidated when gap changes",async()=>{
  const {staffSVG}=await import("./static/score.js"),{playbackPlan}=await import("./static/score-playback.js");
  const e=new ScoreEditor({events:[...beamFixture([.5]),{...beamFixture([.5])[0],onset:1}]});const [a,b]=e.notes;
  assert.equal(e.beamNeighbor(a._id,1),null);assert.equal(e.specialBeamCandidate(a._id,b._id,"rest").gap,.5);
  const before=playbackPlan(e).notes.map(n=>[n.start,n.end,n.midi]);e.setBeam(a._id,b._id,1,"rest");assert.equal(e.beamLinks[0].restDuration,.5);
  assert.match(staffSVG(e,1,1,a._id),/score-beam-rest/);assert.deepEqual(playbackPlan(e).notes.map(n=>[n.start,n.end,n.midi]),before);
  const loaded=new ScoreEditor(e.export());assert.equal(loaded.beamNeighbor(b._id,-1).kind,"rest");loaded.update(b._id,{onset:1.25});assert.equal(loaded.beamLinks.length,0);
  e.undo();assert.equal(e.beamLinks.length,0);
});

test("grace events at the same onset have ordered separate heads and may beam independently of main note",async()=>{
  const {staffSVG}=await import("./static/score.js");const note=beamFixture([.5])[0];
  const e=new ScoreEditor({events:[{...note,grace:true,duration:0,token:"16bqL"},{...note,grace:true,duration:0,midi:72,token:"16ccqJ"},note]});
  const [a,b,c]=e.notes;assert.equal(e.beamNeighbor(a._id,1).levels,1);assert.equal(e.beamNeighbor(b._id,1),null);assert.equal(e.beamGroup(c._id).length,1);
  const svg=staffSVG(e,1,1,b._id);const heads=[...svg.matchAll(/class="score-note-head[^\"]*" cx="([\d.]+)"/g)].map(v=>Number(v[1]));assert.equal(new Set(heads).size,3);assert.doesNotMatch(svg,/NaN|Infinity/);
});

test("mixed directions stay connected when feasible; impossible geometry falls back with warning",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const e=new ScoreEditor({events:beamFixture([.5,.5],["down","up"],[]).map((n,i)=>({...n,midi:i?48:96}))});const [a,b]=e.notes;
  e.setBeam(a._id,b._id,1);e.update(a._id,{beamMixed:true});
  const svg=staffSVG(e,1,1,a._id);assert.match(svg,/score-note-stem" data-direction="up"/);assert.match(svg,/score-note-stem" data-direction="down"/);assert.doesNotMatch(svg,/score-beam-layout-warning/);
  e.update(a._id,{midi:71});e.update(b._id,{midi:71});assert.match(staffSVG(e,1,1,a._id),/score-beam-layout-warning/);
  e.update(b._id,{stemDirection:"down"});assert.equal(e.note(a._id).stemDirection,"down");assert.equal(e.beamGroup(a._id).length,2);
});

test("feathered beam varies spacing and saves without changing rhythm",async()=>{
  const {staffSVG}=await import("./static/score.js");const e=new ScoreEditor({events:beamFixture([.25,.25],[],["16bLL","16bJJ"])});const [a,b]=e.notes;
  e.update(a._id,{beamFan:"accelerate"});const svg=staffSVG(e,1,1,a._id),paths=[...svg.matchAll(/data-level="(\d+)" data-fan="accelerate" d="M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)"/g)];
  assert.equal(paths.length,2);assert.notEqual(Math.abs(+paths[0][3]-+paths[1][3]),Math.abs(+paths[0][5]-+paths[1][5]));
  assert.equal(new ScoreEditor(e.export()).beamGroupInfo(b._id).fan,"accelerate");assert.equal(e.note(a._id).duration,.25);
});

test("cross-staff connection shares one coordinate system and supports independent directions",async()=>{
  const {scoreSystemSVG}=await import("./static/score.js");const events=beamFixture([.25,.25]);events[1].staff=2;events[1].voice="2";
  const e=new ScoreEditor({events}),[a,b]=e.notes;assert.equal(e.beamNeighbor(a._id,1),null);e.setBeam(a._id,b._id,2,"crossStaff");
  const svg=scoreSystemSVG(e,1,[1,2],a._id);assert.match(svg,/跨谱表符梁/);assert.match(svg,/score-cross-staff-stem" data-direction="up"/);assert.match(svg,/score-cross-staff-stem" data-direction="down"/);assert.equal((svg.match(/class="score-note-beam"/g)||[]).length,2);assert.doesNotMatch(svg,/NaN|Infinity/);
  assert.equal(new ScoreEditor(e.export()).beamNeighbor(a._id,1).kind,"crossStaff");e.setBeam(a._id,b._id,0);assert.equal(e.beamLinks.length,0);
});

test("multiple short-beam levels can be adjusted independently",async()=>{
  const {staffSVG}=await import("./static/score.js"),e=new ScoreEditor({events:beamFixture([.5,.125,.5],[],["8bL","32b","8bJ"])}),[a,b,c]=e.notes;
  assert.deepEqual(e.beamHookLevels(b._id),[2,3]);e.setBeamHookLevel(b._id,2,"left");e.setBeamHookLevel(b._id,3,"right");
  const svg=staffSVG(e,1,1,b._id);const hooks=[...svg.matchAll(/data-level="([23])" data-hook="true" d="M([\d.]+) [\d.]+L([\d.]+)/g)];assert.equal(hooks.length,2);assert.ok(+hooks[0][3]<+hooks[0][2]);assert.ok(+hooks[1][3]>+hooks[1][2]);
  assert.deepEqual(new ScoreEditor(e.export()).note(b._id).beamHookLevels,{2:"left",3:"right"});
});

test("multi-head correction: add two at once, change group rhythm once, transpose/delete and undo/reload",async()=>{
  const {staffSVG}=await import("./static/score.js");
  // Use existing benchmark pitches as structural test inputs.
  const source=new ScoreEditor(data).bar(1);
  const base={measure:1,staff:1,voice:"1",midi:source[0].midi,onset:0,duration:1};
  const editor=new ScoreEditor({events:[base,{...base,midi:source[1].midi,onset:1},{...base,voice:"2",onset:1}]});
  const id=editor.notes[0]._id;
  const unique=[...new Set(source.map(n=>n.midi))].filter(m=>m!==base.midi);
  const added=editor.addHeads(id,unique.slice(0,2).map(midi=>({midi})));
  assert.equal(editor.chordMembers(added).length,3);
  assert.equal(editor.undoStack.length,1);
  assert.throws(()=>editor.addHeads(id,[{midi:base.midi}]));
  let svg=staffSVG(editor,1,1,id,false);
  assert.equal((svg.match(/class="score-note-stem"/g)||[]).length,3); // chord + 2 independent
  editor.update(added,{duration:.5},{shiftFollowing:true});
  assert.ok(editor.chordMembers(id).every(n=>n.duration===.5));
  assert.equal(editor.notes[1].onset,.5);assert.equal(editor.notes[2].onset,1);
  editor.transposeGroup(id,1);assert.equal(editor.note(id).midi,base.midi+1);
  editor.removeMany(editor.chordMembers(id).filter(n=>n._id!==id).map(n=>n._id));assert.equal(editor.chordMembers(id).length,1);
  editor.undo();assert.equal(editor.chordMembers(id).length,3);
  assert.equal(new ScoreEditor(editor.export()).chordMembers(id).length,3);
});

test("four-head un-beamed chord has one stem, offsets seconds, supports marks and independent accidental columns",async()=>{
  const {staffSVG}=await import("./static/score.js");
  const e=new ScoreEditor({events:[{measure:1,staff:1,voice:"1",midi:61,spelling:"C#4",onset:0,duration:.75}]});
  const id=e.notes[0]._id;e.addHeads(id,[parsePitchName("Eb4"),parsePitchName("F#4"),parsePitchName("G#4")]);
  e.update(id,{arpeggio:"up"});e.update(id,{tremolo:2});
  const svg=staffSVG(e,1,1,id,false);
  assert.equal((svg.match(/class="score-note-head/g)||[]).length,4);
  assert.equal((svg.match(/class="score-note-stem"/g)||[]).length,1);
  assert.equal((svg.match(/class="score-note-flag"/g)||[]).length,1);
  assert.equal((svg.match(/class="score-note-dot"/g)||[]).length,4);
  assert.equal((svg.match(/class="score-tremolo"/g)||[]).length,2);
  assert.match(svg,/class="score-arpeggio"/);
  const xs=[...svg.matchAll(/class="score-note-accidental" x="([^"]+)"/g)].map(m=>m[1]);assert.ok(new Set(xs).size>1);
  e.update(id,{duration:4});assert.doesNotMatch(staffSVG(e,1,1,id,false),/class="score-note-stem"/);
});

test("splitting canonical chord head preserves beam and slur on surviving head; merge and copy are reversible",()=>{
  const events=beamFixture([.5,.5],[],["8bL","8bJ"]);events.push({...events[0],midi:74});
  const e=new ScoreEditor({events}),[a,b,c]=e.notes;
  e.addNotationSlur(a._id,b._id);
  e.splitHead(a._id);assert.equal(e.chordMembers(c._id).length,1);
  assert.equal(e.beamNeighbor(c._id,1).levels,1);assert.equal(e.notationSlurs[0].start,c._id);
  e.mergeHead(a._id,c._id);assert.equal(e.chordMembers(a._id).length,2);
  assert.throws(()=>e.duplicateGroup(a._id,.5));
  const copy=e.duplicateGroup(a._id,1);assert.equal(e.chordMembers(copy).length,2);
  e.undo();assert.equal(e.note(copy),undefined);
  e.remove(a._id);assert.equal(e.notationSlurs.length,1);
});

test("explicit grace chord and cross-staff chord stay distinct from independent simultaneous voices",async()=>{
  const {staffSVG,scoreSystemSVG}=await import("./static/score.js");
  const {playbackPlan}=await import("./static/score-playback.js");
  const base={measure:1,staff:1,voice:"1",midi:69,onset:0,duration:0,grace:true};
  const e=new ScoreEditor({events:[base,{...base,midi:71},{...base,midi:76,duration:1,grace:false}]});
  const id=e.notes[0]._id,added=e.addHeads(id,[{midi:72}]);
  assert.equal(e.chordMembers(id).length,2);assert.equal(e.chordMembers(e.notes[1]._id).length,1);
  const plan=playbackPlan(e,{bpm:60});assert.equal(plan.notes.find(n=>n._id===id).start,plan.notes.find(n=>n._id===added).start);
  const x=new ScoreEditor({events:[{...base,grace:false,duration:1},{...base,staff:2,midi:76,grace:false,duration:1}]});
  x.mergeHead(x.notes[1]._id,x.notes[0]._id);assert.equal(x.chordMembers(x.notes[0]._id).length,2);
  const svg=scoreSystemSVG(x,1,[1,2],null,false);assert.equal((svg.match(/score-cross-staff-stem/g)||[]).length,1);
  assert.doesNotMatch(svg,/NaN|Infinity/);
  assert.doesNotMatch(staffSVG(e,1,1,id,false),/NaN|Infinity/);
});
