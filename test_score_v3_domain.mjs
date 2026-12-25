import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {createEmptySnapshot, allocateId, validateSnapshot, openSnapshot} from "./static/score-v3/domain/document.js";
const schema=JSON.parse(readFileSync("docs/score-v3/document.schema.json","utf8"));
const f=(num,den=1)=>({num:String(num),den:String(den)});
const time=(measure,offset=f(0))=>({kind:"time",measure,offset,side:"after"});

test("empty document has one stable empty bar and independent immutable snapshot",()=>{
  const d=createEmptySnapshot("doc");
  assert.equal(d.schemaVersion,3);assert.equal(d.revision,0);
  assert.equal(d.score.measureOrder.length,1);
  const m=d.score.measureOrder[0];
  assert.deepEqual(validateSnapshot(d,schema),[]);
  const opened=openSnapshot(d,schema);
  assert.equal(opened.document.score.measures[m].length,null);
  assert.ok(Object.isFrozen(opened.document.score.measures[m]));
  d.score.measures[m].label="changed";
  assert.notEqual(opened.document.score.measures[m].label,"changed");
  const one=allocateId(d);d.identity.nextId=one.nextId;d.identity.retiredIds.push(one.id);
  const two=allocateId(d);
  assert.notEqual(two.id,one.id);
});

function structuralFixture(){
  const d=createEmptySnapshot("testdoc");
  const s=d.score,m=s.measureOrder[0],v=Object.keys(s.voices)[0],staff=Object.keys(s.staves)[0];
  // Structural rest-only fixture, no invented melody.
  s.measures[m].length=f(3);
  s.events.e1={kind:"rest",staff,voice:v,position:time(m),duration:{kind:"written",base:f(1),dots:1}};
  s.events.e2={kind:"rest",staff,voice:v,position:time(m,f(3,2)),duration:{kind:"exact",value:f(3,2)}};
  s.relations.rep={kind:"repeat",start:{kind:"boundary",measure:m,side:"left"},end:{kind:"boundary",measure:m,side:"right"},passes:2};
  return {d,s,m,v,staff};
}
test("hard reference failures block the live graph and preserve input",()=>{
  const {d,s,m}=structuralFixture();
  assert.deepEqual(validateSnapshot(d,schema),[]); // legitimate repeat
  s.events.e1.position.measure="missing";
  s.measures.e2={label:"duplicate",mode:"unknown",length:null};
  s.measureOrder.push("e2");
  s.events.e2.duration.value=f(2,4);
  s.relations.rep.start.measure="missing";
  const before=JSON.stringify(d);
  const codes=validateSnapshot(d,schema).map(x=>x.code);
  for(const code of ["duplicate-id","missing-reference","fraction"])assert.ok(codes.includes(code),code);
  assert.equal(openSnapshot(d,schema).document,null);
  assert.equal(JSON.stringify(d),before);
});
test("nested containment cannot loop; quarantined relationship stays outside live graph",()=>{
  const {d,s}=structuralFixture();
  const tuple=(members)=>({kind:"tuplet",members,actual:3,normal:2,unit:f(1),bracket:"auto",number:"auto",direction:"auto"});
  s.relations.t1=tuple([{kind:"relation",id:"t2"}]);s.relations.t2=tuple([{kind:"relation",id:"t1"}]);
  assert.ok(validateSnapshot(d,schema).some(x=>x.code==="tuplet-cycle"));
  d.pending.t1={reason:"cycle",formerTargets:["t2"],raw:s.relations.t1};
  d.pending.t2={reason:"cycle",formerTargets:["t1"],raw:s.relations.t2};
  delete s.relations.t1;delete s.relations.t2;
  assert.deepEqual(validateSnapshot(d,schema),[]);
  assert.equal(openSnapshot(d,schema).document.pending.t1.raw.members[0].id,"t2");
});
test("read-only index keeps separate event identity and exact timing",()=>{
  const {d,s,m,v}=structuralFixture();
  s.relations.t1={kind:"tuplet",members:[{kind:"event",id:"e1"},{kind:"event",id:"e2"}],actual:3,normal:2,unit:f(1),bracket:"auto",number:"auto",direction:"auto"};
  d.assets.scan={kind:"preview",mediaType:"image/png",bytes:null,sha256:null,availability:"unknown"};
  d.evidence.pages.page={asset:"scan",number:1};
  d.evidence.regions.region={page:"page",box:null,token:null,confidence:null};
  d.evidence.links.push({region:"region",target:"e1"});
  const {document,index,diagnostics}=openSnapshot(d,schema);
  assert.deepEqual(diagnostics,[]);
  assert.deepEqual(index.eventsInMeasure(m,v),["e1","e2"]);
  assert.deepEqual(index.eventsAt(m,f(3,2),v),["e2"]);
  assert.deepEqual(index.durationOf("e1"),f(1));assert.deepEqual(index.durationOf("e2"),f(3,2)); // exact bypass
  assert.deepEqual(index.relationsFor("e1"),["t1"]);
  assert.deepEqual(index.regionsFor("e1"),["region"]);assert.deepEqual(index.targetsFor("region"),["e1"]);
  assert.deepEqual(index.regionsOnPage("page"),["region"]);
  assert.ok(Object.isFrozen(index.eventsInMeasure(m,v)));
  assert.equal(document.evidence.regions.region.box,null);
  // Reorder a new copy, rebuild; stable event and measure IDs do not change.
  d.score.measureOrder.unshift("other");d.score.measures.other={label:"1",mode:"unknown",length:null};
  const rebuilt=openSnapshot(d,schema).index;
  assert.deepEqual(rebuilt.eventsInMeasure("other"),[]);
  assert.deepEqual(rebuilt.eventsInMeasure(m,v),["e1","e2"]);
  assert.equal(rebuilt.measureOrdinal(m),1);assert.equal(index.measureOrdinal(m),0);
});
test("required unknown extension is preserved but cannot grant edit support",()=>{
  const d=createEmptySnapshot("extensions");
  d.extensions["example.opaque"]={version:4,requiredForEdit:true,payload:{unknown:[1,2]}};
  const o=openSnapshot(d,schema);
  assert.deepEqual(o.diagnostics,[]);
  assert.deepEqual(o.compatibility.editBlockers,[{code:"required-extension",name:"example.opaque",version:4}]);
  assert.deepEqual(o.document.extensions["example.opaque"],d.extensions["example.opaque"]);
  assert.equal(o.editable,false);
  d.score.events.unsupported={kind:"unknown"};
  assert.equal(openSnapshot(d,schema).document,null);
});
test("asset evidence must not claim postprocessed kern is model raw",()=>{
  const d=createEmptySnapshot("assetdoc");
  d.assets.processed={kind:"postprocessed",mediaType:"text/plain",bytes:null,sha256:null,availability:"unknown"};
  d.evidence.runs.r={pages:[],rawAsset:"processed",postprocessedAsset:"processed",candidateAsset:null,model:null,parser:null,diagnostics:[]};
  assert.ok(validateSnapshot(d,schema).some(x=>x.code==="asset-kind"));
  d.evidence.runs.r.rawAsset=null;
  assert.deepEqual(validateSnapshot(d,schema),[]);
});
test("invalid graph input cannot throw during open: malformed, sparse, future version, derived fields",()=>{
  const {d,s}=structuralFixture();
  s.events.e1.midi=66;assert.equal(openSnapshot(d,schema).document,null);delete s.events.e1.midi;
  d.schemaVersion=99;assert.equal(openSnapshot(d,schema).document,null);d.schemaVersion=3;
  s.measureOrder.length=2;assert.equal(openSnapshot(d,schema).document,null);
  assert.equal(openSnapshot(null,schema).document,null);
});
test("existing Bach candidate heads retain independent IDs; rests may not own heads",()=>{
  const d=createEmptySnapshot("bach-test");
  const {score:s}=d,m=s.measureOrder[0],v=Object.keys(s.voices)[0],staff=Object.keys(s.staves)[0];
  // Existing authorized local score, use two already present simultaneous notes
  // solely to verify head ownership; no generated score or playback.
  const old=JSON.parse(readFileSync("docs/score-v3/fixtures/old-v2.json","utf8"));
  const pair=old.events.find(a=>old.events.some(b=>b!==a&&b.measure===a.measure&&b.onset===a.onset&&b.midi!==a.midi));
  assert.ok(pair);
  const other=old.events.find(b=>b!==pair&&b.measure===pair.measure&&b.onset===pair.onset&&b.midi!==pair.midi);
  // Only structural pitch spelling, from existing data. The fixture checks
  // identities, not source chord inference.
  const pitches=[pair,other].map(n=>{
    const pc=((n.midi%12)+12)%12,letters=["C","C","D","D","E","F","F","G","G","A","A","B"],alters=[0,1,0,1,0,0,1,0,1,0,1,0];
    return {step:letters[pc],alter:alters[pc],octave:Math.floor(n.midi/12)-1};
  });
  s.events.e={kind:"noteGroup",staff,voice:v,position:time(m),duration:{kind:"exact",value:f(1)},stem:"auto"};
  for(const [i,p] of pitches.entries())s.heads["h"+i]={event:"e",...p,display:"unknown",shape:"normal"};
  let opened=openSnapshot(d,schema);
  assert.deepEqual(opened.diagnostics,[]);assert.deepEqual(opened.index.headsFor("e"),["h0","h1"]);
  assert.deepEqual(opened.index.eventsInMeasure(m),["e"]); // one event, two heads
  s.events.e={kind:"rest",staff,voice:v,position:time(m),duration:{kind:"exact",value:f(1)}};
  assert.ok(validateSnapshot(d,schema).some(x=>x.code==="head-count"));
});
test("grace position is anchored independently of the main time axis",()=>{
  const {d,s,m,v,staff}=structuralFixture();
  // Existing structural rest event represents the main anchor. Grace fixture
  // uses a rest member solely to test the generic allowed grace-position shape.
  s.events.g={kind:"rest",voice:v,staff,position:{kind:"grace",group:"gr"},duration:{kind:"written",base:f(1,8),dots:0}};
  s.relations.gr={kind:"grace",main:{kind:"event",id:"e2"},side:"before",members:["g"],style:"unknown"};
  const o=openSnapshot(d,schema);
  assert.deepEqual(o.diagnostics,[]);
  assert.deepEqual(o.index.eventsInMeasure(m),["e1","g","e2"]);
  assert.deepEqual(o.index.eventsAt(m,f(3,2)),["e2"]);
  assert.deepEqual(o.index.positionOf("g"),{measure:m,offset:f(3,2),phase:-1,graceOrder:0});
  assert.deepEqual(o.index.durationOf("g"),f(0));
  s.relations.gr.main={kind:"event",id:"g"};
  assert.ok(validateSnapshot(d,schema).some(x=>x.code==="grace-main"));
});
test("cross-part voice, dangling mark scope and source box fail without rewriting data",()=>{
  const {d,s,m}=structuralFixture();
  s.parts.other={name:"Other"};s.voices.otherVoice={part:"other",label:"1"};
  s.events.e1.voice="otherVoice";
  s.marks.clef={anchor:time(m),scope:{kind:"staff",id:"missing"},value:{kind:"clef",sign:"G",line:2,octaves:0}};
  d.assets.scan={kind:"preview",mediaType:"image/png",bytes:null,sha256:null,availability:"unknown"};
  d.evidence.pages.page={asset:"scan",number:1};
  d.evidence.regions.region={page:"page",box:[.9,.2,.2,.1],token:null,confidence:null};
  const errors=validateSnapshot(d,schema);
  for(const code of ["part","missing-reference","region-box"])assert.ok(errors.some(e=>e.code===code),code);
  assert.equal(openSnapshot(d,schema).document,null);
});
test("retired identity cannot become live; detached practice may retain historic target",()=>{
  const {d,s}=structuralFixture();
  d.identity.retiredIds.push("oldHead");
  d.practice.annotations.note={targets:["oldHead"],state:"detached",payload:{text:"test"}};
  assert.deepEqual(validateSnapshot(d,schema),[]);
  d.practice.annotations.note.state="active";
  assert.ok(validateSnapshot(d,schema).some(x=>x.code==="annotation-target"));
  d.practice.annotations.note.state="detached";
  s.measures.oldHead={label:"2",mode:"unknown",length:null};s.measureOrder.push("oldHead");
  assert.ok(validateSnapshot(d,schema).some(x=>x.code==="retired-id"));
});
test("registry covers every declared event, mark and relation kind",async()=>{
  const {OBJECT_KINDS,capability}=await import("./static/score-v3/domain/capabilities.js");
  const extract=xs=>xs.flatMap(x=>x.properties.kind.enum??[x.properties.kind.const]).sort();
  assert.deepEqual([...OBJECT_KINDS.event].sort(),extract(schema.$defs.event.oneOf));
  assert.deepEqual([...OBJECT_KINDS.mark].sort(),extract(schema.$defs.mark.properties.value.oneOf));
  assert.deepEqual([...OBJECT_KINDS.relation].sort(),extract(schema.$defs.relation.oneOf));
  assert.equal(capability("event","unknown").read,"opaque");
  assert.equal(capability("relation","repeat").playback,false);
});
test("independent reference schema agrees on representative valid and invalid shapes",()=>{
  const {d,s,m}=structuralFixture();
  const samples=[d,createEmptySnapshot("empty")];
  const changed=(patch)=>{const copy=JSON.parse(JSON.stringify(d));patch(copy);return copy;};
  samples.push(changed(x=>x.score.events.e1.duration.base.den="0"));
  samples.push(changed(x=>x.score.events.e1.duration.dots=65));
  samples.push(changed(x=>x.score.events.e1.position.extra="unknown"));
  samples.push(changed(x=>x.extensions["example.opaque"]={version:1,requiredForEdit:false,payload:{extra:"safe"}}));
  samples.push(changed(x=>x.assets.a={kind:"other",mediaType:"text/plain",bytes:null,sha256:null,availability:"unknown"}));
  const expected=[true,true,false,false,false,true,true];
  // The reference is the independent Python Draft 2020-12 validator.
  const result=JSON.parse(execFileSync("python3",["-c",`import json,sys
from jsonschema import Draft202012Validator
schema=json.load(open("docs/score-v3/document.schema.json"))
v=Draft202012Validator(schema)
print(json.dumps([v.is_valid(x) for x in json.load(sys.stdin)]))`],{input:JSON.stringify(samples),encoding:"utf8"}));
  assert.deepEqual(result,expected);
  assert.deepEqual(samples.map(x=>validateSnapshot(x,schema).length===0),expected);
});
