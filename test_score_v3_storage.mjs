import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {migrateLegacy} from "./static/score-v3/adapters/legacy-migration.js";
import {exportProjectPackage,restoreProjectPackage} from "./static/score-v3/adapters/project-package.js";
import {createRepository,openTestRepository} from "./static/score-v3/storage/repository.js";
import {memoryDatabase} from "./test_helpers/score_v3_memory_db.mjs";
const schema=JSON.parse(readFileSync("docs/score-v3/document.schema.json"));
const source=readFileSync("docs/score-v3/fixtures/old-autosave.json");
const fixture=await migrateLegacy(source,schema);
assert.equal(fixture.status,"ready");

const repo=db=>createRepository(db.connect(),schema);
const docId=fixture.document.id;
async function seed(r,commandId="import-0"){
  assert.equal((await r.stageSnapshot(fixture.document,fixture.assets,{commandId})).status,"staged");
  const result=await r.publishStage(docId,commandId);
  assert.equal(result.status,"committed",result.message);
  return result.receipt;
}
function changed(current,label){
  const d=JSON.parse(JSON.stringify(current.document));
  d.revision++;
  d.score.measures[d.score.measureOrder[0]].label=label;
  return d;
}
const based=(receipt,commandId)=>({expectedRevision:receipt.revision,expectedDigest:receipt.digest,commandId});

test("stage alone leaves no visible head; reopen resumes and verifies source bytes",async()=>{
  const db=memoryDatabase(),a=repo(db);
  const staged=await a.stageSnapshot(fixture.document,fixture.assets,{commandId:"first-import"});
  assert.equal(staged.status,"staged",staged.message);
  assert.equal((await a.openLatest(docId)).status,"missing");
  assert.equal((await a.listHeads()).length,0);
  assert.equal((await a.listStages()).length,1);
  a.close();const b=repo(db);
  const result=await b.publishStage(docId,"first-import");
  assert.equal(result.status,"committed",result.message);
  assert.equal((await b.listStages()).length,0);
  b.close();const c=repo(db),opened=await c.openLatest(docId);
  assert.equal(opened.status,"ready",opened.message);
  assert.deepEqual(opened.document,fixture.document);
  assert.deepEqual(Buffer.from(opened.assets.get(opened.report.sourceAsset)),source);
  assert.equal(Object.keys(opened.document.score.heads).length,44);
  assert.ok(opened.missing.some(x=>x.kind==="original"));
  assert.equal(opened.editable,false);
});

test("duplicate imports and duplicate command IDs do not duplicate document or resources",async()=>{
  const db=memoryDatabase(),r=repo(db),receipt=await seed(r);
  const assetCount=db.count("assets"),writes=db.writes.get("assets");
  assert.equal((await r.publishStage(docId,"import-0")).status,"already-committed");
  assert.equal((await r.stageSnapshot(fixture.document,fixture.assets,{commandId:"import-0"})).status,"already-committed");
  assert.equal((await r.stageSnapshot(fixture.document,new Map(),{commandId:"import-other"})).status,"already-present");
  assert.equal(db.count("heads"),1);assert.equal(db.count("snapshots"),1);assert.equal(db.count("assets"),assetCount);assert.equal(db.writes.get("assets"),writes);
  const current=await r.openLatest(docId);
  const bad=await r.stageSnapshot(changed(current,"changed"),new Map(),based(receipt,"import-0"));
  assert.equal(bad.status,"conflict");
});

test("new snapshot reuses attachments without rewriting them; retains old revision",async()=>{
  const db=memoryDatabase(),r=repo(db),receipt=await seed(r),head=await r.openLatest(docId),writes=db.writes.get("assets");
  assert.equal((await r.stageSnapshot(changed(head,"revised"),new Map(),based(receipt,"edit-one"))).status,"staged");
  const staged=await r.openLatest(docId);assert.equal(staged.revision,0);
  const published=await r.publishStage(docId,"edit-one");
  assert.equal(published.status,"committed");
  const next=await r.openLatest(docId);
  assert.equal(next.revision,1);assert.equal(next.document.score.measures[next.document.score.measureOrder[0]].label,"revised");
  assert.equal(db.writes.get("assets"),writes);assert.equal(db.count("snapshots"),2);
  const old=await r.loadRevision(docId,0);assert.deepEqual(old.document,fixture.document);
});

test("two connections race: one commit wins, losing staged draft is retained",async()=>{
  const db=memoryDatabase(),a=repo(db),b=repo(db),base=await seed(a),current=await a.openLatest(docId);
  assert.equal((await a.stageSnapshot(changed(current,"A"),new Map(),based(base,"edit-A"))).status,"staged");
  assert.equal((await b.stageSnapshot(changed(current,"B"),new Map(),based(base,"edit-B"))).status,"staged");
  const results=await Promise.all([a.publishStage(docId,"edit-A"),b.publishStage(docId,"edit-B")]);
  assert.deepEqual(results.map(x=>x.status).sort(),["committed","conflict"]);
  const head=await a.openLatest(docId);assert.equal(head.revision,1);
  const winner=results[0].status==="committed"?"A":"B";
  assert.equal(head.document.score.measures[head.document.score.measureOrder[0]].label,winner);
  assert.equal((await b.listStages()).length,1);
  assert.equal((await b.stageSnapshot(changed(current,"stale"),new Map(),based(base,"edit-stale"))).status,"conflict");
  const wrongDigest={...based({revision:1,digest:"0".repeat(64)},"bad-digest")};
  assert.equal((await b.stageSnapshot(changed(head,"bad"),new Map(),wrongDigest)).status,"conflict");
});

test("quota failure during staging rolls all new resources back; no false ready head",async()=>{
  const db=memoryDatabase(),r=repo(db);
  db.inject((op,n)=>op==="add"&&n==="stages");
  const staged=await r.stageSnapshot(fixture.document,fixture.assets,{commandId:"retry"});
  assert.equal(staged.status,"blocked");
  assert.equal(db.count("assets"),0);assert.equal(db.count("stages"),0);
  assert.equal((await r.openLatest(docId)).status,"missing");
  assert.equal((await r.stageSnapshot(fixture.document,fixture.assets,{commandId:"retry"})).status,"staged");
  assert.equal((await r.publishStage(docId,"retry")).status,"committed");
});

test("failure after head put or at transaction completion does not publish partial revision",async()=>{
  const db=memoryDatabase(),r=repo(db),base=await seed(r),current=await r.openLatest(docId);
  assert.equal((await r.stageSnapshot(changed(current,"pending"),new Map(),based(base,"edit-fail"))).status,"staged");
  for(const fault of [(op,n)=>op==="delete"&&n==="stages",op=>op==="complete"]){
    db.inject(fault);
    assert.equal((await r.publishStage(docId,"edit-fail")).status,"blocked");
    assert.equal((await r.openLatest(docId)).revision,0);
    assert.equal(db.count("snapshots"),1);assert.equal(db.count("commits"),1);
    assert.equal((await r.listStages()).length,1);
  }
  assert.equal((await r.publishStage(docId,"edit-fail")).status,"committed");
  assert.equal((await r.openLatest(docId)).revision,1);
});

test("corrupt or missing staged attachment blocks promotion; old head unchanged",async()=>{
  const db=memoryDatabase(),r=repo(db);
  assert.equal((await r.stageSnapshot(fixture.document,fixture.assets,{commandId:"broken"})).status,"staged");
  const asset=fixture.document.assets[fixture.report.sourceAsset];
  db.corrupt("assets",asset.sha256,b=>{b[0]^=1;return b;});
  assert.equal((await r.publishStage(docId,"broken")).status,"blocked");
  assert.equal((await r.openLatest(docId)).status,"missing");assert.equal((await r.listStages()).length,1);
  db.remove("assets",asset.sha256);
  assert.equal((await r.publishStage(docId,"broken")).status,"blocked");
  assert.equal((await r.discardStage(docId,"broken")).status,"discarded");
  assert.equal((await r.listStages()).length,0);
});

test("corrupt newest snapshot returns verified predecessor without rewriting head",async()=>{
  const db=memoryDatabase(),r=repo(db),base=await seed(r),current=await r.openLatest(docId);
  assert.equal((await r.stageSnapshot(changed(current,"second"),new Map(),based(base,"second"))).status,"staged");
  await r.publishStage(docId,"second");
  db.corrupt("snapshots",[docId,1],record=>({...record,text:record.text+" "}));
  const recovery=await r.openLatest(docId);
  assert.equal(recovery.status,"recovery",recovery.message);
  assert.equal(recovery.revision,0);assert.equal(recovery.currentRevision,1);
  assert.deepEqual(recovery.document,fixture.document);
  assert.equal((await r.listHeads())[0].revision,1);
  await assert.rejects(r.exportLatest(docId),/explicit recovery/);
});

test("export current, restore into empty repository, reject missing package attachment",async()=>{
  const a=repo(memoryDatabase());await seed(a);
  const bytes=await a.exportLatest(docId);
  const verified=await restoreProjectPackage(bytes,schema);
  assert.equal(verified.status,"ready");
  const db=memoryDatabase(),b=repo(db);
  assert.equal((await b.importPackage(bytes,{commandId:"restore"})).status,"staged");
  assert.equal((await b.openLatest(docId)).status,"missing");
  assert.equal((await b.publishStage(docId,"restore")).status,"committed");
  const opened=await b.openLatest(docId);
  assert.deepEqual(opened.document,fixture.document);
  assert.deepEqual(Buffer.from(opened.assets.get(opened.report.sourceAsset)),source);
  const raw=JSON.parse(new TextDecoder().decode(bytes));raw.attachments.pop();
  assert.equal((await b.importPackage(new TextEncoder().encode(JSON.stringify(raw)),{commandId:"bad"})).status,"blocked");
  assert.equal(db.count("heads"),1);assert.equal(db.count("snapshots"),1);
});

test("native adapter rejects production database names and unavailable IndexedDB",async()=>{
  await assert.rejects(openTestRepository("xianjian.score.v3",schema,{factory:null}),/Only isolated/);
  await assert.rejects(openTestRepository("xianjian.score.v3.test.unavailable",schema,{factory:null}),/unavailable/);
});
test("same content is stored once across logical asset IDs and documents",async()=>{
  const {createEmptySnapshot}=await import("./static/score-v3/domain/document.js");
  const {digest}=await import("./static/score-v3/adapters/project-package.js");
  const bytes=new TextEncoder().encode("fixture-only attachment"),sha=await digest(bytes);
  const d=createEmptySnapshot("dedup-a");
  const metadata={kind:"other",mediaType:"text/plain",bytes:bytes.length,sha256:sha,availability:"available"};
  d.assets.a={...metadata};d.assets.b={...metadata};
  const db=memoryDatabase(),r=repo(db);
  assert.equal((await r.stageSnapshot(d,new Map([["a",bytes]]),{commandId:"a"})).status,"staged");
  assert.equal((await r.publishStage(d.id,"a")).status,"committed");
  const first=await r.openLatest(d.id);
  assert.deepEqual(first.assets.get("a"),first.assets.get("b"));assert.equal(db.count("assets"),1);
  const second=structuredClone(d);second.id="dedup-b";
  assert.equal((await r.stageSnapshot(second,new Map(),{commandId:"b"})).status,"staged");
  assert.equal((await r.publishStage(second.id,"b")).status,"committed");
  assert.equal(db.count("heads"),2);assert.equal(db.count("assets"),1);assert.equal(db.writes.get("assets"),1);
});
test("concurrent identical imports produce one revision; alias receipt is repeatable",async()=>{
  const db=memoryDatabase(),a=repo(db),b=repo(db);
  const staged=await Promise.all([a.stageSnapshot(fixture.document,fixture.assets,{commandId:"alias-a"}),b.stageSnapshot(fixture.document,fixture.assets,{commandId:"alias-b"})]);
  assert.ok(staged.every(x=>x.status==="staged"));
  const result=await Promise.all([a.publishStage(docId,"alias-a"),b.publishStage(docId,"alias-b")]);
  assert.deepEqual(result.map(x=>x.status).sort(),["already-present","committed"]);
  assert.equal(db.count("snapshots"),1);assert.equal((await b.listStages()).length,0);
  assert.equal((await a.publishStage(docId,"alias-a")).status,"already-committed");
  assert.equal((await b.publishStage(docId,"alias-b")).status,"already-committed");
});
test("unknown required extension can be archived, but cannot commit a new revision",async()=>{
  const d=structuredClone(fixture.document);d.extensions["example.critical"]={version:9,requiredForEdit:true,payload:{}};
  const db=memoryDatabase(),r=repo(db);
  assert.equal((await r.stageSnapshot(d,fixture.assets,{commandId:"future"})).status,"staged");
  const p=await r.publishStage(docId,"future");assert.equal(p.status,"committed");
  const current=await r.openLatest(docId);
  assert.equal(current.status,"ready");assert.equal(current.compatibility.editBlockers.length,1);
  assert.equal((await r.stageSnapshot(changed(current,"new"),new Map(),based(p.receipt,"blocked-edit"))).status,"blocked");
  assert.equal((await r.openLatest(docId)).revision,0);
});
test("cannot remove an unknown required extension or write over a corrupt base",async()=>{
  const d=structuredClone(fixture.document);d.extensions["example.critical"]={version:1,requiredForEdit:true,payload:{}};
  const db=memoryDatabase(),r=repo(db);
  assert.equal((await r.stageSnapshot(d,fixture.assets,{commandId:"critical"})).status,"staged");
  const p=await r.publishStage(docId,"critical");
  const current=await r.openLatest(docId),next=changed(current,"removed-extension");
  delete next.extensions["example.critical"];
  assert.equal((await r.stageSnapshot(next,new Map(),based(p.receipt,"remove-critical"))).status,"blocked");

  const db2=memoryDatabase(),r2=repo(db2),receipt=await seed(r2),before=await r2.openLatest(docId);
  db2.corrupt("snapshots",[docId,0],record=>({...record,text:record.text+" "}));
  const staged=await r2.stageSnapshot(changed(before,"bad-base"),new Map(),based(receipt,"bad-base"));
  assert.equal(staged.status,"blocked");assert.equal((await r2.listHeads())[0].revision,0);
});

test("same command submitted and published concurrently is idempotent",async()=>{
  const db=memoryDatabase(),a=repo(db),b=repo(db),base=await seed(a);
  const d=changed(await a.openLatest(docId),"repeat command");
  const intent=based(base,"same-edit");
  const stages=await Promise.all([a.stageSnapshot(d,new Map(),intent),b.stageSnapshot(d,new Map(),intent)]);
  assert.deepEqual(stages.map(s=>s.status),["staged","staged"]);
  const results=await Promise.all([a.publishStage(docId,intent.commandId),b.publishStage(docId,intent.commandId)]);
  assert.deepEqual(results.map(s=>s.status).sort(),["already-committed","committed"]);
  assert.deepEqual(results[0].receipt,results[1].receipt);
  assert.equal((await a.stageSnapshot(d,new Map(),intent)).status,"already-committed");
  assert.equal((await b.openLatest(docId)).revision,base.revision+1);
  assert.equal(db.count("snapshots"),2);
});
