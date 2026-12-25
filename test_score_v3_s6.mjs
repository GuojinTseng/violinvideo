import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createEmptySnapshot,openSnapshot} from "./static/score-v3/domain/document.js";
import {inspectScore} from "./static/score-v3/validation/inspect.js";
import {migrateLegacy} from "./static/score-v3/adapters/legacy-migration.js";
const schema=JSON.parse(readFileSync("docs/score-v3/document.schema.json"));
const f=(num,den=1)=>({num:String(num),den:String(den)});
const ids=doc=>({m:doc.score.measureOrder[0],staff:Object.keys(doc.score.staves)[0],voice:Object.keys(doc.score.voices)[0]});
const checked=doc=>{const opened=openSnapshot(doc,schema);assert.equal(opened.document!==null,true,JSON.stringify(opened.diagnostics));return opened;};
function rest(doc,staff,voice,measure,offset,duration){
  const id="obj-"+doc.identity.nextId++;
  doc.score.events[id]={kind:"rest",voice,staff,position:{kind:"time",measure,offset,side:"after"},duration};
  return id;
}
function note(doc,staff,voice,measure,offset,duration,step="A",octave=4){
  const eid="obj-"+doc.identity.nextId++,hid="obj-"+doc.identity.nextId++;
  doc.score.events[eid]={kind:"noteGroup",voice,staff,position:{kind:"time",measure,offset,side:"after"},duration,stem:"auto"};
  doc.score.heads[hid]={event:eid,step,octave,alter:0,display:"auto",shape:"normal"};
  return {eid,hid};
}
function header(doc,staff,measure,value){
  const id="obj-"+doc.identity.nextId++;
  doc.score.marks[id]={anchor:{kind:"time",measure,offset:f(0),side:"after"},scope:{kind:"staff",id:staff},value};
  return id;
}
const rules=report=>report.findings.map(item=>item.rule);
test("S6 filled bar with clef and key produces no rhythm or context finding and writes nothing",()=>{
  const doc=createEmptySnapshot("s6-clean"),{m,staff,voice}=ids(doc);
  doc.score.measures[m]={label:"1",length:f(1),mode:"regular"};
  rest(doc,staff,voice,m,f(0),{kind:"exact",value:f(1)});
  header(doc,staff,m,{kind:"clef",sign:"G",line:2,octaves:0});
  header(doc,staff,m,{kind:"key",alterations:[]});
  const before=structuredClone(doc),opened=checked(doc),report=inspectScore(opened,{schema});
  assert.deepEqual(rules(report).filter(rule=>rule.startsWith("rhythm.")||rule.startsWith("context.")),[]);
  assert.equal(report.findings.some(item=>item.grade==="structure"),false);
  assert.deepEqual(opened.document.review.confirmations,[]);
  assert.deepEqual(opened.document,before?openSnapshot(before,schema).document:null);
});
test("S6 unknown gap, overlap, overfull and unknown length stay separate and do not invent rests",()=>{
  const doc=createEmptySnapshot("s6-rhythm"),{m,staff,voice}=ids(doc);
  doc.score.measures[m]={label:"1",length:f(1),mode:"regular"};
  const m2="obj-"+doc.identity.nextId++,m3="obj-"+doc.identity.nextId++,m4="obj-"+doc.identity.nextId++;
  doc.score.measures[m2]={label:"2",length:f(2),mode:"regular"};
  doc.score.measures[m3]={label:"3",length:f(1),mode:"regular"};
  doc.score.measures[m4]={label:"4",length:null,mode:"unknown"};
  doc.score.measureOrder.push(m2,m3,m4);
  rest(doc,staff,voice,m2,f(0),{kind:"exact",value:f(1)});
  rest(doc,staff,voice,m2,f(0),{kind:"exact",value:f(1)});
  rest(doc,staff,voice,m3,f(0),{kind:"exact",value:f(2)});
  rest(doc,staff,voice,m4,f(0),{kind:"exact",value:f(1)});
  const opened=checked(doc),report=inspectScore(opened,{schema});
  const gap=report.findings.filter(item=>item.rule==="rhythm.unknown-gap");
  assert.equal(gap.length,2);
  assert.ok(gap.some(item=>item.locate.measureId===m&&item.targets.includes(m)));
  assert.equal(report.findings.filter(item=>item.rule==="rhythm.overlap"&&item.locate.measureId===m2).length,1);
  assert.equal(report.findings.filter(item=>item.rule==="rhythm.overfull"&&item.locate.measureId===m3).length,1);
  assert.equal(report.findings.some(item=>item.rule.startsWith("rhythm.")&&item.locate.measureId===m4),false);
  assert.equal(opened.document.score.events[Object.keys(opened.document.score.events).find(id=>opened.document.score.events[id].position.measure===m4)].kind,"rest");
});
test("S6 same-onset duplicate pitch is one review finding",()=>{
  const doc=createEmptySnapshot("s6-unison"),{m,staff,voice}=ids(doc);
  doc.score.measures[m]={label:"1",length:f(1),mode:"regular"};
  note(doc,staff,voice,m,f(0),{kind:"exact",value:f(1,2)});
  note(doc,staff,voice,m,f(0),{kind:"exact",value:f(1,2)});
  const report=inspectScore(checked(doc),{schema});
  const unison=report.findings.filter(item=>item.rule==="pitch.unison");
  assert.equal(unison.length,1);assert.equal(unison[0].targets.length,2);assert.equal(unison[0].grade,"review");
});
test("S6 broken tie, beam, tuplet, repeat and jump are repair findings without rejecting the draft",()=>{
  const doc=createEmptySnapshot("s6-repair"),{m,staff,voice}=ids(doc);
  doc.score.measures[m]={label:"1",length:f(2),mode:"regular"};
  const m2="obj-"+doc.identity.nextId++;
  doc.score.measures[m2]={label:"2",length:f(2),mode:"regular"};doc.score.measureOrder.push(m2);
  const a=note(doc,staff,voice,m,f(0),{kind:"exact",value:f(1,2)}),b=note(doc,staff,voice,m,f(1),{kind:"exact",value:f(1,2)});
  const c=note(doc,staff,voice,m,f(0),{kind:"written",base:f(1,2),dots:0}),d=note(doc,staff,voice,m,f(1,2),{kind:"written",base:f(1,2),dots:0}),e=note(doc,staff,voice,m,f(1),{kind:"written",base:f(1,2),dots:0});
  const tie="obj-"+doc.identity.nextId++,beam="obj-"+doc.identity.nextId++,tuplet="obj-"+doc.identity.nextId++,repeat="obj-"+doc.identity.nextId++,jump="obj-"+doc.identity.nextId++;
  doc.score.relations[tie]={kind:"tie",start:{kind:"head",id:a.hid},end:{kind:"head",id:b.hid}};
  doc.score.relations[beam]={kind:"beam",members:[a.eid,b.eid],levels:[1],hooks:[],fan:"none",mixed:false};
  doc.score.relations[tuplet]={kind:"tuplet",members:[c.eid,d.eid,e.eid].map(id=>({kind:"event",id})),actual:3,normal:2,unit:f(1),bracket:"show",number:"ratio",direction:"auto"};
  doc.score.relations[repeat]={kind:"repeat",start:{kind:"boundary",measure:m2,side:"right"},end:{kind:"boundary",measure:m,side:"left"},passes:2};
  doc.score.relations[jump]={kind:"jump",start:{kind:"time",measure:m,offset:f(0),side:"after"},end:{kind:"time",measure:m,offset:f(0),side:"after"},instruction:"dal segno"};
  const opened=checked(doc),report=inspectScore(opened,{schema});
  for(const rule of ["relation.tie","relation.beam","relation.tuplet-ratio","relation.repeat-unclosed","relation.jump-target"])assert.equal(report.findings.filter(item=>item.rule===rule).length,1,rule);
  assert.ok(report.findings.filter(item=>item.rule.startsWith("relation.")).every(item=>item.grade==="repair"));
  assert.equal(opened.document.score.relations[tie].kind,"tie");
  const fixed=createEmptySnapshot("s6-tuplet-ok"),ids0=ids(fixed);
  fixed.score.measures[ids0.m]={label:"1",length:f(2),mode:"regular"};
  const members=[f(0),f(1,2),f(1)].map(offset=>note(fixed,ids0.staff,ids0.voice,ids0.m,offset,{kind:"written",base:f(1,2),dots:0}).eid);
  fixed.score.relations["obj-"+fixed.identity.nextId++]={kind:"tuplet",members:members.map(id=>({kind:"event",id})),actual:3,normal:2,unit:f(1,2),bracket:"show",number:"ratio",direction:"auto"};
  assert.equal(inspectScore(checked(fixed),{schema}).findings.some(item=>item.rule==="relation.tuplet-ratio"),false);
});
test("S6 accepted exception suppresses the same targets and incremental scope matches the full set",()=>{
  const doc=createEmptySnapshot("s6-scope"),{m,staff,voice}=ids(doc);
  doc.score.measures[m]={label:"1",length:f(1),mode:"regular"};
  const m2="obj-"+doc.identity.nextId++;
  doc.score.measures[m2]={label:"2",length:f(1),mode:"regular"};doc.score.measureOrder.push(m2);
  const left=note(doc,staff,voice,m,f(0),{kind:"exact",value:f(1,2)}),right=note(doc,staff,voice,m2,f(1),{kind:"exact",value:f(1,2)});
  doc.score.relations["obj-"+doc.identity.nextId++]={kind:"tie",start:{kind:"head",id:left.hid},end:{kind:"head",id:right.hid}};
  const opened=checked(doc),full=inspectScore(opened,{schema}),part=inspectScore(opened,{schema,measures:[m2]});
  assert.deepEqual(part.findings.map(item=>item.id).sort(),full.findings.filter(item=>item.measures.includes(m2)).map(item=>item.id).sort());
  assert.ok(part.findings.some(item=>item.rule==="relation.tie"));
  const gap=full.findings.find(item=>item.rule==="rhythm.unknown-gap"&&item.locate.measureId===m);
  const issue="obj-"+doc.identity.nextId++;
  doc.review.issues[issue]={rule:gap.rule,level:"review",targets:gap.targets,regions:[],state:"accepted",reason:"符合原谱",revision:0};
  const again=inspectScore(checked(doc),{schema});
  assert.equal(again.findings.some(item=>item.id===gap.id),false);
  assert.equal(again.findings.some(item=>item.rule==="rhythm.unknown-gap"&&item.locate.measureId===m2),true);
  assert.deepEqual(again.next(part.findings.find(item=>item.rule==="relation.tie").id)?.grade==="repair"?true:again.findings[0].grade==="repair"||again.findings.some(item=>item.grade==="repair"),true);
});
test("S6 locate walks from repair to later grades and an illegal snapshot stays structural",()=>{
  const doc=createEmptySnapshot("s6-order"),{m,staff,voice}=ids(doc);
  doc.score.measures[m]={label:"1",length:f(2),mode:"regular"};
  const a=note(doc,staff,voice,m,f(0),{kind:"exact",value:f(1,2)}),b=note(doc,staff,voice,m,f(1),{kind:"exact",value:f(1,2)});
  doc.score.relations["obj-"+doc.identity.nextId++]={kind:"tie",start:{kind:"head",id:a.hid},end:{kind:"head",id:b.hid}};
  const report=inspectScore(checked(doc),{schema});
  const repair=report.findings.find(item=>item.grade==="repair");
  let cursor=repair.id,seen=[repair.grade];
  for(let i=0;i<report.findings.length;i++){const next=report.next(cursor);if(!next)break;seen.push(next.grade);cursor=next.id;}
  const rank={structure:0,repair:1,review:2,suggestion:3};
  assert.ok(seen.every((grade,i)=>i===0||rank[grade]>=rank[seen[i-1]]));
  assert.equal(report.findings.some(item=>item.rule==="evidence.missing"&&item.grade==="suggestion"),true);
  const bad=createEmptySnapshot("s6-bad"),badIds=ids(bad);
  bad.score.measures[badIds.m]={label:"1",length:f(1),mode:"regular"};
  bad.score.events["obj-"+bad.identity.nextId++]={kind:"rest",voice:"missing",staff:badIds.staff,position:{kind:"time",measure:badIds.m,offset:f(0),side:"after"},duration:{kind:"exact",value:f(1)},stem:"auto"};
  const structural=inspectScore(bad,{schema});
  assert.ok(structural.findings.length);assert.ok(structural.findings.every(item=>item.grade==="structure"&&item.level==="error"));
  assert.equal(structural.findings.some(item=>item.rule.startsWith("rhythm.")),false);
});
test("S6 truncated source, duplicate candidates and layout conflicts stay locatable suggestions or reviews",async()=>{
  const doc=createEmptySnapshot("s6-source"),{m,staff,voice}=ids(doc);
  doc.score.measures[m]={label:"1",length:f(1),mode:"regular"};
  const head=note(doc,staff,voice,m,f(0),{kind:"exact",value:f(1)}).hid;
  const truncated="obj-"+doc.identity.nextId++,duplicate="obj-"+doc.identity.nextId++;
  doc.review.issues[truncated]={rule:"migration.source-truncated",level:"review",targets:[m],regions:[],state:"open",reason:"Recognition output was marked truncated",revision:0};
  doc.review.issues[duplicate]={rule:"migration.duplicate-note-id",level:"review",targets:[head],regions:[],state:"open",reason:"Legacy evidence retained; verify noteId",revision:0};
  const report=inspectScore(checked(doc),{schema,layout:false});
  assert.equal(report.findings.filter(item=>item.rule==="recognition.truncated").length,1);
  assert.equal(report.findings.filter(item=>item.rule==="recognition.duplicate").length,1);
  assert.equal(report.findings.some(item=>item.rule==="layout.conflict"),false);
  const fixture=await migrateLegacy(readFileSync("docs/score-v3/fixtures/old-autosave.json"),schema);
  const before=structuredClone(fixture.document.score);
  const narrow=inspectScore(fixture,{schema,width:320});
  assert.ok(narrow.findings.some(item=>item.rule==="layout.conflict"&&item.grade==="suggestion"));
  assert.equal(narrow.next(narrow.findings[0].id)?.id??null,narrow.findings[1]?.id??null);
  assert.deepEqual(fixture.document.score,before);
});
