import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createEmptySnapshot,openSnapshot} from "./static/score-v3/domain/document.js";
import {inspectScore} from "./static/score-v3/validation/inspect.js";
import {buildExportReport} from "./static/score-v3/validation/export-report.js";
import {migrateLegacy} from "./static/score-v3/adapters/legacy-migration.js";
import {planReviewChange} from "./static/score-v3/commands/review.js";
import {createRepository} from "./static/score-v3/storage/repository.js";
import {memoryDatabase} from "./test_helpers/score_v3_memory_db.mjs";
import {openEditSession} from "./static/score-v3/commands/session.js";
const schema=JSON.parse(readFileSync("docs/score-v3/document.schema.json"));
const f=(num,den=1)=>({num:String(num),den:String(den)});
const ids=doc=>({m:doc.score.measureOrder[0],staff:Object.keys(doc.score.staves)[0],voice:Object.keys(doc.score.voices)[0]});
function rest(doc,staff,voice,measure,offset,duration){
  const id="obj-"+doc.identity.nextId++;
  doc.score.events[id]={kind:"rest",voice,staff,position:{kind:"time",measure,offset,side:"after"},duration};
  return id;
}
function header(doc,staff,measure,value){
  const id="obj-"+doc.identity.nextId++;
  doc.score.marks[id]={anchor:{kind:"time",measure,offset:f(0),side:"after"},scope:{kind:"staff",id:staff},value};
  return id;
}
function filled(){
  const doc=createEmptySnapshot("s64-clean"),{m,staff,voice}=ids(doc);
  doc.score.measures[m]={label:"1",length:f(1),mode:"regular"};
  rest(doc,staff,voice,m,f(0),{kind:"exact",value:f(1)});
  header(doc,staff,m,{kind:"clef",sign:"G",line:2,octaves:0});
  header(doc,staff,m,{kind:"key",alterations:[]});
  return doc;
}
async function sessionFor(doc,assets=new Map()){
  const repo=createRepository(memoryDatabase().connect(),schema);
  assert.equal((await repo.stageSnapshot(doc,assets,{commandId:"import"})).status,"staged");
  assert.equal((await repo.publishStage(doc.id,"import")).status,"committed");
  return {repo,session:await openEditSession(repo,schema,doc.id),docId:doc.id};
}
async function commit(session,repo,docId,command){
  const head=await repo.openLatest(docId);
  const view=await session.prepare({commandId:"s64-"+crypto.randomUUID(),expectedRevision:head.revision,expectedDigest:head.digest,command});
  assert.equal(view.status,"prepared",view.message);
  assert.equal((await session.commit(view.commandId)).status,"committed");
  return repo.openLatest(docId);
}
test("S6.4 rhythm and notation confirmations stay distinct and findings block until accepted",async()=>{
  const doc=filled(),opened=openSnapshot(doc,schema),{repo,session,docId}=await sessionFor(opened.document);
  const measure=opened.document.score.measureOrder[0];
  assert.equal(inspectScore(opened,{schema}).findings.filter(item=>item.grade!=="suggestion").length,0);
  const notationFirst=await session.prepare({commandId:"s64-n0",expectedRevision:0,expectedDigest:(await repo.openLatest(docId)).digest,command:{kind:"confirmMeasure",measureId:measure,scope:"notation"}});
  assert.equal(notationFirst.status,"blocked");
  let head=await commit(session,repo,docId,{kind:"confirmMeasure",measureId:measure,scope:"rhythm"});
  assert.deepEqual(head.document.review.confirmations.map(item=>item.scope),["rhythm"]);
  head=await commit(session,repo,docId,{kind:"confirmMeasure",measureId:measure,scope:"notation"});
  assert.deepEqual(head.document.review.confirmations.map(item=>item.scope).sort(),["notation","rhythm"]);
  const report=buildExportReport(head,{schema});
  assert.equal(report.complete,true);
  await repo.close();
});
test("S6.4 accept original suppresses only that finding; edit invalidates only the affected measure",async()=>{
  const fixture=await migrateLegacy(readFileSync("docs/score-v3/fixtures/old-autosave.json"),schema);
  assert.equal(fixture.status,"ready");
  const {repo,session,docId}=await sessionFor(fixture.document,fixture.assets);
  let head=await repo.openLatest(docId);
  const missing=inspectScore(head,{schema}).findings.find(item=>item.rule==="recognition.original-file-missing");
  head=await commit(session,repo,docId,{kind:"acceptFinding",rule:missing.rule,targets:missing.targets,reason:"符合原谱"});
  assert.equal(inspectScore(head,{schema}).findings.some(item=>item.rule==="recognition.original-file-missing"),false);
  const gap=inspectScore(head,{schema}).findings.find(item=>item.rule==="rhythm.unknown-gap");
  const other=head.document.score.measureOrder.find(id=>id!==gap.locate.measureId&&!head.document.review.confirmations.some(item=>item.measure===id));
  const blocked=planReviewChange(head,{kind:"confirmMeasure",measureId:gap.locate.measureId,scope:"rhythm"});
  assert.equal(blocked.status,"blocked");
  head=await commit(session,repo,docId,{kind:"acceptFinding",rule:gap.rule,targets:gap.targets,reason:"符合原谱"});
  assert.equal(inspectScore(head,{schema}).findings.some(item=>item.id===gap.id),false);
  const remain=inspectScore(head,{schema}).findings.find(item=>item.rule==="rhythm.unknown-gap");
  head=await commit(session,repo,docId,{kind:"acceptFinding",rule:remain.rule,targets:remain.targets,reason:"符合原谱"});
  head=await commit(session,repo,docId,{kind:"confirmMeasure",measureId:gap.locate.measureId,scope:"rhythm"});
  head=await commit(session,repo,docId,{kind:"confirmMeasure",measureId:other,scope:"rhythm"});
  const headId=Object.keys(head.document.score.heads).find(id=>head.index.positionOf(head.document.score.heads[id].event)?.measure===other);
  const pitch=head.document.score.heads[headId];
  head=await commit(session,repo,docId,{kind:"changePitch",headId,pitch:{step:pitch.step,octave:pitch.octave,alter:pitch.alter===0?1:0}});
  assert.equal(head.document.review.confirmations.some(item=>item.measure===other&&item.scope==="rhythm"),false);
  assert.equal(head.document.review.confirmations.some(item=>item.measure===gap.locate.measureId&&item.scope==="rhythm"),true);
  const draft=buildExportReport(head,{schema,complete:false});
  assert.equal(draft.complete,false);assert.ok(draft.summary.includes("草稿可导出"));
  const packed=await repo.exportLatest(docId);
  assert.ok(packed.byteLength>0);
  await repo.close();
});
