import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {migrateLegacy} from "./static/score-v3/adapters/legacy-migration.js";
import {createRepository} from "./static/score-v3/storage/repository.js";
import {memoryDatabase} from "./test_helpers/score_v3_memory_db.mjs";
import {openEditSession} from "./static/score-v3/commands/session.js";

const schema=JSON.parse(readFileSync("docs/score-v3/document.schema.json","utf8"));
const fixture=await migrateLegacy(readFileSync("docs/score-v3/fixtures/old-autosave.json"),schema);
assert.equal(fixture.status,"ready");
async function setup(migrated=fixture){
  const db=memoryDatabase(),repo=createRepository(db.connect(),schema),docId=migrated.document.id;
  assert.equal((await repo.stageSnapshot(migrated.document,migrated.assets,{commandId:"seed"})).status,"staged");
  assert.equal((await repo.publishStage(docId,"seed")).status,"committed");
  const session=await openEditSession(repo,schema,docId),base=await repo.openLatest(docId);
  const headId=Object.keys(base.document.score.heads)[0],old=base.document.score.heads[headId];
  const pitch=old?{step:old.step,octave:old.octave,alter:old.alter===0?1:0}:null;
  const intent=(id,command={kind:"changePitch",headId,pitch},at=base)=>({commandId:id,expectedRevision:at.revision,expectedDigest:at.digest,command});
  return {db,repo,docId,session,base,headId,old,pitch,intent};
}
test("prepare and preview show a corrected head without writing the existing draft; cancel is side-effect free",async()=>{
  const {repo,docId,session,base,headId,pitch,intent}=await setup();
  const p=await session.prepare(intent("preview-only"));
  assert.equal(p.status,"prepared",p.message);
  assert.equal(p.document.score.heads[headId].alter,pitch.alter);
  assert.equal(p.document.revision,base.revision+1);
  assert.equal(p.changes[0].id,headId);
  assert.ok(p.affectedMeasures.length>0);
  assert.ok(Object.isFrozen(p.document.score.heads[headId]));
  assert.equal((await session.preview("preview-only")).status,"prepared");
  assert.equal((await repo.openLatest(docId)).digest,base.digest);
  assert.deepEqual(await repo.listStages(),[]);
  assert.equal((await session.cancel("preview-only")).status,"cancelled");
  assert.equal((await session.commit("preview-only")).status,"blocked");
  assert.equal((await repo.openLatest(docId)).digest,base.digest);
});
test("commit persists one verified revision, invalidates only the affected confirmation, and is idempotent",async()=>{
  const {repo,docId,session,base,headId,pitch,intent}=await setup();
  const p=await session.prepare(intent("pitch-commit"));
  assert.equal(p.status,"prepared",p.message);
  assert.equal(p.invalidatedConfirmations.length,1);
  const saved=await session.commit("pitch-commit");
  assert.equal(saved.status,"committed",saved.message);
  const current=await repo.openLatest(docId);
  assert.equal(current.revision,base.revision+1);
  assert.equal(current.document.score.heads[headId].alter,pitch.alter);
  assert.equal(current.document.review.confirmations.length,0);
  assert.deepEqual(current.document.evidence,base.document.evidence);
  assert.deepEqual(current.document.practice,base.document.practice);
  assert.deepEqual(current.document.score.relations,base.document.score.relations);
  assert.deepEqual(current.document.identity,base.document.identity);
  assert.deepEqual((await repo.loadRevision(docId,base.revision)).document,base.document);
  assert.equal((await session.commit("pitch-commit")).status,"already-committed");
  assert.equal((await repo.openLatest(docId)).revision,current.revision);
});
test("undo and redo restore head and confirmation content while revision only increases",async()=>{
  const {repo,docId,session,base,headId,old,pitch,intent}=await setup();
  assert.equal((await session.prepare(intent("edit-a"))).status,"prepared");
  assert.equal((await session.commit("edit-a")).status,"committed");
  const edited=await repo.openLatest(docId);
  assert.equal((await session.undo({commandId:"undo-a",expectedRevision:edited.revision,expectedDigest:edited.digest})).status,"committed");
  const undone=await repo.openLatest(docId);
  assert.equal(undone.revision,edited.revision+1);
  assert.deepEqual(undone.document.score.heads[headId],old);
  assert.deepEqual(undone.document.review.confirmations,base.document.review.confirmations);
  assert.deepEqual(undone.document.practice,base.document.practice);
  assert.equal((await session.redo({commandId:"redo-a",expectedRevision:undone.revision,expectedDigest:undone.digest})).status,"committed");
  const redone=await repo.openLatest(docId);
  assert.equal(redone.revision,undone.revision+1);
  assert.equal(redone.document.score.heads[headId].alter,pitch.alter);
  assert.deepEqual(redone.document.review.confirmations,edited.document.review.confirmations);
});
test("two sessions cannot overwrite a newer committed version or falsely report a stale preview saved",async()=>{
  const {db,docId,repo,session,base,headId,pitch,intent}=await setup();
  const otherRepo=createRepository(db.connect(),schema),other=await openEditSession(otherRepo,schema,docId);
  assert.equal((await session.prepare(intent("window-a"))).status,"prepared");
  assert.equal((await other.prepare(intent("window-b",{kind:"changePitch",headId,pitch:{...pitch,octave:pitch.octave+1}}))).status,"prepared");
  assert.equal((await session.commit("window-a")).status,"committed");
  const lost=await other.commit("window-b");
  assert.equal(lost.status,"conflict");
  const current=await repo.openLatest(docId);
  assert.equal(current.revision,base.revision+1);
  assert.equal(current.document.score.heads[headId].alter,pitch.alter);
  assert.equal((await other.preview("window-b")).status,"prepared");
  assert.equal((await other.cancel("window-b")).status,"cancelled");
  assert.equal((await other.prepare(intent("stale"))).status,"conflict");
});
test("failed atomic publish keeps the original head, preserves preview and stage, and can retry once",async()=>{
  const {db,repo,docId,session,base,intent}=await setup();
  assert.equal((await session.prepare(intent("fault"))).status,"prepared");
  db.inject((op,store)=>op==="put"&&store==="heads");
  const failure=await session.commit("fault");
  assert.equal(failure.status,"blocked");
  assert.equal((await repo.openLatest(docId)).digest,base.digest);
  assert.equal((await repo.listStages()).length,1);
  assert.equal((await session.preview("fault")).status,"prepared");
  assert.equal((await session.cancel("fault")).status,"blocked");
  assert.equal((await session.commit("fault")).status,"committed");
  assert.equal((await repo.openLatest(docId)).revision,base.revision+1);
  assert.equal((await repo.listStages()).length,0);
});
test("new edit after undo cuts the redo branch and reused command IDs do not claim a different action",async()=>{
  const {repo,docId,session,base,headId,pitch,intent}=await setup();
  assert.equal((await session.prepare(intent("e1"))).status,"prepared");
  assert.equal((await session.commit("e1")).status,"committed");
  const first=await repo.openLatest(docId);
  assert.equal((await session.undo({commandId:"e1",expectedRevision:first.revision,expectedDigest:first.digest})).status,"conflict");
  assert.equal((await session.undo({commandId:"u1",expectedRevision:first.revision,expectedDigest:first.digest})).status,"committed");
  const undone=await repo.openLatest(docId);
  assert.equal((await session.prepare(intent("e2",{kind:"changePitch",headId,pitch:{...pitch,octave:pitch.octave+1}},undone))).status,"prepared");
  assert.equal((await session.commit("e2")).status,"committed");
  const newHead=await repo.openLatest(docId);
  assert.equal((await session.redo({commandId:"r1",expectedRevision:newHead.revision,expectedDigest:newHead.digest})).status,"blocked");
  assert.equal((await repo.openLatest(docId)).revision,base.revision+3);
});
test("invalid or unchanged edit cannot create a revision or mark a confirmation",async()=>{
  const {repo,docId,session,base,headId,old,intent}=await setup();
  assert.equal((await session.prepare(intent("bad",{kind:"changePitch",headId,pitch:{step:"H",octave:4,alter:0}}))).status,"blocked");
  assert.equal((await session.prepare(intent("no-change",{kind:"changePitch",headId,pitch:{alter:old.alter,octave:old.octave,step:old.step}}))).status,"unchanged");
  assert.equal((await repo.openLatest(docId)).digest,base.digest);
  assert.deepEqual(await repo.listStages(),[]);
});
test("simultaneous commit attempts serialize through storage; exactly one wins",async()=>{
  const {db,repo,docId,session,base,headId,pitch,intent}=await setup();
  const other=await openEditSession(createRepository(db.connect(),schema),schema,docId);
  assert.equal((await session.prepare(intent("race-a"))).status,"prepared");
  assert.equal((await other.prepare(intent("race-b",{kind:"changePitch",headId,pitch:{...pitch,octave:pitch.octave+1}}))).status,"prepared");
  const result=await Promise.all([session.commit("race-a"),other.commit("race-b")]);
  assert.deepEqual(result.map(x=>x.status).sort(),["committed","conflict"]);
  assert.equal((await repo.openLatest(docId)).revision,base.revision+1);
});
test("pitch change on an existing tie archives the original before committing",async()=>{
  const d=JSON.parse(readFileSync("docs/score-v3/fixtures/old-v2.json","utf8"));
  const a=d.events.find(n=>d.events.some(b=>b!==n&&b.measure===n.measure&&b.voice===n.voice&&b.midi===n.midi&&Math.abs(n.onset+n.duration-b.onset)<1e-9));
  const b=d.events.find(n=>n!==a&&n.measure===a.measure&&n.voice===a.voice&&n.midi===a.midi&&Math.abs(a.onset+a.duration-n.onset)<1e-9);
  a.tieOpen=true;b.tieClose=true;
  const tied=await migrateLegacy(JSON.stringify(d),schema);
  assert.equal(tied.status,"ready");
  const [tieId,tie]=Object.entries(tied.document.score.relations).find(([,r])=>r.kind==="tie");
  const {repo,docId,session,base,intent}=await setup(tied);
  const h=base.document.score.heads[tie.start.id];
  const p=await session.prepare(intent("tied",{kind:"changePitch",headId:tie.start.id,pitch:{step:h.step,octave:h.octave,alter:h.alter===0?1:0}}));
  assert.equal(p.status,"prepared");assert.deepEqual(p.relationIds,[tieId]);
  assert.deepEqual(p.document.pending[tieId].raw.value,tie);
  assert.deepEqual((await repo.openLatest(docId)).document.score.relations,base.document.score.relations);
});
test("malformed preview requests are rejected while a valid prepared command remains intact",async()=>{
  const {session,intent}=await setup();
  assert.equal((await session.prepare(intent("valid"))).status,"prepared");
  const bad=intent("bad");bad.command.pitch.step=bad;
  assert.equal((await session.prepare(bad)).status,"blocked");
  assert.equal((await session.preview("valid")).status,"prepared");
});

test("changeDuration modifies the shared rhythmic event, keeps the original heads and all other events",async()=>{
  const {repo,docId,session,base,headId,intent}=await setup();
  const eventId=base.document.score.heads[headId].event;
  const command={kind:"changeDuration",eventId,duration:{kind:"written",base:{num:"1",den:"2"},dots:0}};
  const p=await session.prepare(intent("shorten",command));
  assert.equal(p.status,"prepared",p.message);
  assert.deepEqual(p.document.score.events[eventId].duration,command.duration);
  assert.deepEqual(p.document.score.heads,base.document.score.heads);
  for(const [id,e] of Object.entries(base.document.score.events))if(id!==eventId)assert.deepEqual(p.document.score.events[id],e);
  assert.deepEqual(p.document.score.relations,base.document.score.relations);
  assert.equal((await session.commit("shorten")).status,"committed");
  const saved=await repo.openLatest(docId);
  assert.deepEqual(saved.index.durationOf(eventId),{num:"1",den:"2"});
  assert.equal((await session.undo({commandId:"undo-duration",expectedRevision:saved.revision,expectedDigest:saved.digest})).status,"committed");
  const undone=await repo.openLatest(docId);
  assert.deepEqual(undone.document.score.events,base.document.score.events);
  assert.deepEqual(undone.document.review.confirmations,base.document.review.confirmations);
  assert.equal((await session.redo({commandId:"redo-duration",expectedRevision:undone.revision,expectedDigest:undone.digest})).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).index.durationOf(eventId),{num:"1",den:"2"});
});

test("moveEvent uses exact fractions, changes only the selected event position, and leaves a gap unknown",async()=>{
  const {repo,docId,session,base,headId,intent}=await setup();
  const eventId=base.document.score.heads[headId].event,measureId=base.document.score.events[eventId].position.measure;
  const duration={kind:"exact",value:{num:"1",den:"3"}};
  assert.equal((await session.prepare(intent("short",{kind:"changeDuration",eventId,duration}))).status,"prepared");
  assert.equal((await session.commit("short")).status,"committed");
  const shorter=await repo.openLatest(docId);
  const p=await session.prepare(intent("move",{kind:"moveEvent",eventId,measureId,offset:{num:"1",den:"3"}},shorter));
  assert.equal(p.status,"prepared",p.message);
  assert.ok(p.warnings.some(w=>w.code==="possible-gap"));
  assert.ok(p.warnings.some(w=>w.code==="unknown-measure-length"));
  assert.deepEqual(p.document.score.measureOrder,base.document.score.measureOrder);
  assert.deepEqual(p.document.score.measures,base.document.score.measures);
  for(const [id,e] of Object.entries(shorter.document.score.events))if(id!==eventId)assert.deepEqual(p.document.score.events[id],e);
  assert.equal((await session.commit("move")).status,"committed");
  const moved=await repo.openLatest(docId);
  assert.deepEqual(moved.index.positionOf(eventId).offset,{num:"1",den:"3"});
  assert.deepEqual(moved.index.durationOf(eventId),{num:"1",den:"3"});
  assert.deepEqual(moved.document.score.heads,base.document.score.heads);
  assert.equal((await session.undo({commandId:"undo-move",expectedRevision:moved.revision,expectedDigest:moved.digest})).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.score.events,shorter.document.score.events);
});
test("rhythm commands reject invalid exact durations and increased same-voice overlap without staging a revision",async()=>{
  const {repo,docId,session,base,headId,intent}=await setup();
  const eventId=base.document.score.heads[headId].event,measureId=base.document.score.events[eventId].position.measure;
  for(const value of [{num:"0",den:"1"},{num:"2",den:"4"},{num:"1",den:"0"}]){
    const r=await session.prepare(intent("invalid",{kind:"changeDuration",eventId,duration:{kind:"exact",value}}));
    assert.equal(r.status,"blocked");
  }
  const longer=await session.prepare(intent("overlap",{kind:"changeDuration",eventId,duration:{kind:"written",base:{num:"1",den:"1"},dots:1}}));
  assert.equal(longer.status,"blocked");assert.match(longer.message,/overlap/);
  const move=await session.prepare(intent("occupied",{kind:"moveEvent",eventId,measureId,offset:{num:"1",den:"2"}}));
  assert.equal(move.status,"blocked");assert.match(move.message,/overlap/);
  assert.equal((await repo.openLatest(docId)).digest,base.digest);
  assert.deepEqual(await repo.listStages(),[]);
});
test("linked rhythm edits fail closed with explicit connection IDs rather than breaking beams",async()=>{
  const {repo,docId,session,base,intent}=await setup();
  const [beamId,beam]=Object.entries(base.document.score.relations).find(([,r])=>r.kind==="beam");
  const eventId=beam.members[0];
  const p=await session.prepare(intent("linked",{kind:"changeDuration",eventId,duration:{kind:"written",base:{num:"1",den:"4"},dots:0}}));
  assert.equal(p.status,"blocked");assert.ok(p.relationIds.includes(beamId));
  assert.deepEqual((await repo.openLatest(docId)).document.score.relations,base.document.score.relations);
});
async function chordFixture(){
  const d=JSON.parse(readFileSync("docs/score-v3/fixtures/old-v2.json","utf8"));
  const a=d.events.find(n=>d.events.some(b=>b!==n&&b.measure===n.measure&&b.onset===n.onset&&b.duration===n.duration&&b.voice!==n.voice&&b.midi!==n.midi));
  const b=d.events.find(n=>n!==a&&n.measure===a.measure&&n.onset===a.onset&&n.duration===a.duration&&n.voice!==a.voice&&n.midi!==a.midi);
  const pair={...d,events:[{...a,chordId:"c0",stemDirection:"auto"},{...b,chordId:"c0",voice:a.voice,staff:2,stemDirection:"auto"}],
    staves:2,beamLinks:[],notationSlurs:[],reviewedMeasures:[],performanceRanges:[],measureNotes:{}};
  const result=await migrateLegacy(JSON.stringify(pair),schema);
  assert.equal(result.status,"ready",JSON.stringify(result.diagnostics));
  return result;
}
test("cross-staff chord shares one rhythm event; move to another bar affects both old and new measures",async()=>{
  const grouped=await chordFixture(),{repo,docId,session,base,intent}=await setup(grouped);
  const eventId=Object.keys(base.document.score.events)[0],ids=base.index.headsFor(eventId);
  assert.equal(ids.length,2);
  assert.notEqual(base.document.score.heads[ids[0]].staff,base.document.score.heads[ids[1]].staff);
  const oldMeasure=base.document.score.events[eventId].position.measure;
  const measureId=base.document.score.measureOrder.find(m=>m!==oldMeasure);
  const duration={kind:"written",base:{num:"1",den:"2"},dots:1};
  const p=await session.prepare(intent("chord-duration",{kind:"changeDuration",eventId,duration}));
  assert.equal(p.status,"prepared",p.message);assert.deepEqual(p.document.score.heads,base.document.score.heads);
  assert.equal((await session.commit("chord-duration")).status,"committed");
  const shorter=await repo.openLatest(docId);
  assert.deepEqual(shorter.index.durationOf(eventId),{num:"3",den:"4"});
  const moved=await session.prepare(intent("cross-bar",{kind:"moveEvent",eventId,measureId,offset:{num:"1",den:"2"}},shorter));
  assert.equal(moved.status,"prepared",moved.message);
  assert.deepEqual(moved.affectedMeasures,[oldMeasure,measureId]);
  assert.deepEqual(moved.document.score.heads,base.document.score.heads);
  assert.equal((await session.commit("cross-bar")).status,"committed");
  const current=await repo.openLatest(docId);
  assert.deepEqual(current.index.headsFor(eventId),ids);
  assert.equal(current.index.positionOf(eventId).measure,measureId);
});
test("declared measure length cannot be overrun; no measure is silently enlarged",async()=>{
  const grouped=await chordFixture(),document=structuredClone(grouped.document);
  const eventId=Object.keys(document.score.events)[0],measureId=document.score.events[eventId].position.measure;
  document.score.measures[measureId].length={num:"3",den:"1"};
  const {session,repo,docId,base,intent}=await setup({...grouped,document});
  const p=await session.prepare(intent("too-long",{kind:"moveEvent",eventId,measureId,offset:{num:"5",den:"2"}}));
  assert.equal(p.status,"blocked");assert.match(p.message,/measure length/);
  assert.deepEqual((await repo.openLatest(docId)).document.score.measures,base.document.score.measures);
});
test("cross-bar move invalidates only source and destination confirmations and undo restores their exact original order",async()=>{
  const grouped=await chordFixture(),document=structuredClone(grouped.document);
  const eventId=Object.keys(document.score.events)[0],src=document.score.events[eventId].position.measure;
  const [dest,unrelated]=document.score.measureOrder.filter(m=>m!==src);
  document.review.confirmations=[
    {measure:dest,scope:"rhythm",revision:0},
    {measure:unrelated,scope:"notation",revision:0},
    {measure:src,scope:"rhythm",revision:0}
  ];
  const {session,repo,docId,base,intent}=await setup({...grouped,document});
  const p=await session.prepare(intent("move-review",{kind:"moveEvent",eventId,measureId:dest,offset:{num:"0",den:"1"}}));
  assert.equal(p.status,"prepared",p.message);
  assert.deepEqual(p.invalidatedConfirmations, [document.review.confirmations[0],document.review.confirmations[2]]);
  assert.deepEqual(p.document.review.confirmations,[document.review.confirmations[1]]);
  assert.equal((await session.commit("move-review")).status,"committed");
  const moved=await repo.openLatest(docId);
  assert.equal((await session.undo({commandId:"undo-review",expectedRevision:moved.revision,expectedDigest:moved.digest})).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.review.confirmations,base.document.review.confirmations);
});

const existingPitch=(doc,eventId)=>{
  const pc={C:0,D:2,E:4,F:5,G:7,A:9,B:11};
  const midi=h=>(h.octave+1)*12+pc[h.step]+h.alter;
  const all=Object.values(doc.score.heads),used=new Set(all.filter(h=>h.event===eventId).map(midi));
  const {step,octave,alter}=all.find(h=>!used.has(midi(h)));
  return {step,octave,alter};
};
const historyRequest=(commandId,base)=>({commandId,expectedRevision:base.revision,expectedDigest:base.digest});
test("add head to a beamed event preserves shared rhythm, identity and relation; undo/redo never reuse allocated IDs",async()=>{
  const {repo,docId,session,base,intent}=await setup();
  const beam=Object.values(base.document.score.relations).find(r=>r.kind==="beam");
  const eventId=beam.members[0],pitch=existingPitch(base.document,eventId);
  const command={kind:"addHead",eventId,pitch};
  const preview=await session.prepare(intent("add-preview",command));
  assert.equal(preview.status,"prepared",JSON.stringify(preview));
  const id=preview.changes[0].id;
  assert.equal(preview.document.provenance[id].origin,"manual");
  assert.deepEqual(preview.document.score.events,base.document.score.events);
  assert.deepEqual(preview.document.score.relations,base.document.score.relations);
  assert.deepEqual(preview.document.evidence,base.document.evidence);
  assert.deepEqual((await repo.openLatest(docId)).document.identity,base.document.identity);
  assert.equal((await session.cancel("add-preview")).status,"cancelled");
  const p=await session.prepare(intent("add",command));
  assert.equal(p.status,"prepared");assert.equal(p.changes[0].id,id);
  assert.equal((await session.commit("add")).status,"committed");
  const added=await repo.openLatest(docId);
  assert.deepEqual(added.index.headsFor(eventId),[...base.index.headsFor(eventId),id]);
  const deletion=await session.prepare(intent("delete-beamed-preview",{kind:"deleteHead",headId:id},added));
  assert.equal(deletion.status,"prepared");
  assert.deepEqual(deletion.document.score.relations,added.document.score.relations);
  assert.deepEqual(deletion.document.score.events,added.document.score.events);
  assert.equal((await session.cancel("delete-beamed-preview")).status,"cancelled");
  assert.equal((await session.undo(historyRequest("undo-add",added))).status,"committed");
  const undone=await repo.openLatest(docId);
  assert.deepEqual(undone.document.score.heads,base.document.score.heads);
  assert.ok(undone.document.identity.retiredIds.includes(id));
  assert.equal(undone.document.identity.nextId,added.document.identity.nextId);
  assert.equal((await session.redo(historyRequest("redo-add",undone))).status,"committed");
  const redone=await repo.openLatest(docId);
  assert.deepEqual(redone.document.score.heads[id],added.document.score.heads[id]);
  assert.ok(!redone.document.identity.retiredIds.includes(id));
  assert.equal((await session.undo(historyRequest("undo-again",redone))).status,"committed");
  const branch=await repo.openLatest(docId);
  const fresh=await session.prepare(intent("fresh-add",command,branch));
  assert.equal(fresh.status,"prepared");assert.notEqual(fresh.changes[0].id,id);
  assert.equal((await session.commit("fresh-add")).status,"committed");
  assert.equal((await session.redo(historyRequest("abandoned-redo",await repo.openLatest(docId)))).status,"blocked");
});
test("deleting a non-final cross-staff head retains its event, other head and timing; undo restores original ID",async()=>{
  const grouped=await chordFixture(),{repo,docId,session,base,intent}=await setup(grouped);
  const eventId=Object.keys(base.document.score.events)[0],[id,other]=base.index.headsFor(eventId);
  const p=await session.prepare(intent("delete-chord-head",{kind:"deleteHead",headId:id}));
  assert.equal(p.status,"prepared",JSON.stringify(p));
  assert.ok(!Object.hasOwn(p.document.score.heads,id));
  assert.ok(p.document.identity.retiredIds.includes(id));
  assert.deepEqual(p.document.score.heads[other],base.document.score.heads[other]);
  assert.deepEqual(p.document.score.events,base.document.score.events);
  assert.equal((await session.commit("delete-chord-head")).status,"committed");
  const removed=await repo.openLatest(docId);
  const last=await session.prepare(intent("last-head",{kind:"deleteHead",headId:other},removed));
  assert.equal(last.status,"prepared");
  assert.ok(!Object.hasOwn(last.document.score.events,eventId));
  assert.equal((await session.cancel("last-head")).status,"cancelled");
  assert.equal((await session.undo(historyRequest("undo-delete",removed))).status,"committed");
  const restored=await repo.openLatest(docId);
  assert.deepEqual(restored.document.score.heads,base.document.score.heads);
  assert.deepEqual(restored.document.evidence,base.document.evidence);
  assert.ok(!restored.document.identity.retiredIds.includes(id));
  assert.equal((await session.redo(historyRequest("redo-delete",restored))).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.score.heads,removed.document.score.heads);
});
test("duplicate pitch and nonexistent deletion fail without staging or allocating",async()=>{
  const {repo,docId,session,base,headId,old,intent}=await setup();
  const {step,octave,alter}=old;
  assert.equal((await session.prepare(intent("duplicate-head",{kind:"addHead",eventId:old.event,pitch:{step,octave,alter}}))).status,"blocked");
  assert.equal((await session.prepare(intent("unknown-head",{kind:"deleteHead",headId:"missing"}))).status,"blocked");
  assert.equal((await repo.openLatest(docId)).digest,base.digest);
  assert.deepEqual(await repo.listStages(),[]);
});
test("deleting a tied head archives only head-specific dependencies, detaches annotations and restores them on undo",async()=>{
  const d=JSON.parse(readFileSync("docs/score-v3/fixtures/old-v2.json","utf8"));
  const a=d.events.find(n=>d.events.some(b=>b!==n&&b.measure===n.measure&&b.voice===n.voice&&b.midi===n.midi&&Math.abs(n.onset+n.duration-b.onset)<1e-9));
  const b=d.events.find(n=>n!==a&&n.measure===a.measure&&n.voice===a.voice&&n.midi===a.midi&&Math.abs(a.onset+a.duration-n.onset)<1e-9);
  a.tieOpen=true;b.tieClose=true;
  const tied=await migrateLegacy(JSON.stringify(d),schema);
  const doc=structuredClone(tied.document),s=doc.score;
  const [tieId,tie]=Object.entries(s.relations).find(([,r])=>r.kind==="tie");
  const id=tie.start.id,eventId=s.heads[id].event;
  const allocate=()=> "obj-"+doc.identity.nextId++;
  const markId=allocate(),noteId=allocate(),relationNoteId=allocate(),otherNoteId=allocate(),slurId=allocate(),eventSlurId=allocate();
  const measure=s.events[eventId].position.measure;
  const [otherHead,other]=Object.entries(s.heads).find(([,h])=>s.events[h.event].position.measure!==measure);
  const otherMeasure=s.events[other.event].position.measure;
  s.marks[markId]={anchor:{kind:"head",id},scope:{kind:"score"},value:{kind:"fingering",symbol:"1"}};
  s.relations[slurId]={kind:"slur",start:{kind:"head",id},end:{kind:"head",id:otherHead},direction:"auto"};
  s.relations[eventSlurId]={kind:"slur",start:{kind:"event",id:eventId},end:{kind:"event",id:other.event},direction:"auto"};
  doc.practice.annotations[noteId]={state:"active",targets:[id],payload:{text:"test"}};
  doc.practice.annotations[relationNoteId]={state:"active",targets:[tieId,markId],payload:{text:"test dependency"}};
  doc.practice.annotations[otherNoteId]={state:"active",targets:[eventId],payload:{text:"test event"}};
  const unrelated=s.measureOrder.find(m=>m!==measure&&m!==otherMeasure);
  doc.review.confirmations=[measure,otherMeasure,unrelated].map(measure=>({measure,scope:"notation",revision:0}));
  const {session,repo,docId,base,intent}=await setup({...tied,document:doc});
  const add=await session.prepare(intent("add-to-tied",{kind:"addHead",eventId,pitch:existingPitch(doc,eventId)}));
  assert.equal(add.status,"prepared",JSON.stringify(add));
  assert.equal((await session.commit("add-to-tied")).status,"committed");
  const grouped=await repo.openLatest(docId);
  const sibling=add.changes[0].id;
  const otherDelete=await session.prepare(intent("delete-unrelated-head",{kind:"deleteHead",headId:sibling},grouped));
  assert.equal(otherDelete.status,"prepared");
  assert.deepEqual(otherDelete.document.score.relations,grouped.document.score.relations);
  assert.equal((await session.cancel("delete-unrelated-head")).status,"cancelled");
  const p=await session.prepare(intent("delete-tied-head",{kind:"deleteHead",headId:id},grouped));
  assert.equal(p.status,"prepared",JSON.stringify(p));
  assert.deepEqual(new Set(p.relationIds),new Set([tieId,slurId]));
  assert.deepEqual(new Set(p.affectedMeasures),new Set([measure,otherMeasure]));
  assert.deepEqual(p.document.review.confirmations,[{measure:unrelated,scope:"notation",revision:0}]);
  for(const [key,value] of [[tieId,tie],[slurId,s.relations[slurId]],[markId,s.marks[markId]]]){
    assert.deepEqual(p.document.pending[key].raw.value,value);
    assert.ok(!p.document.identity.retiredIds.includes(key));
  }
  assert.ok(p.document.identity.retiredIds.includes(id));
  assert.deepEqual(p.document.score.relations[eventSlurId],s.relations[eventSlurId]);
  assert.deepEqual(p.document.score.events,grouped.document.score.events);
  assert.deepEqual(p.document.evidence,grouped.document.evidence);
  assert.equal(p.document.practice.annotations[noteId].state,"detached");
  assert.deepEqual(p.document.practice.annotations[noteId].targets,[id]);
  assert.equal(p.document.practice.annotations[relationNoteId].state,"detached");
  assert.deepEqual(p.document.practice.annotations[otherNoteId],doc.practice.annotations[otherNoteId]);
  const issueIds=p.changes.filter(c=>c.kind==="issue").map(c=>c.id);
  assert.equal(issueIds.length,3);
  assert.equal((await session.commit("delete-tied-head")).status,"committed");
  const deleted=await repo.openLatest(docId);
  assert.equal((await session.undo(historyRequest("undo-tied",deleted))).status,"committed");
  const restored=await repo.openLatest(docId);
  assert.deepEqual(restored.document.score,grouped.document.score);
  assert.deepEqual(restored.document.pending,grouped.document.pending);
  assert.deepEqual(restored.document.practice,grouped.document.practice);
  assert.deepEqual(restored.document.review,grouped.document.review);
  for(const issue of issueIds)assert.ok(restored.document.identity.retiredIds.includes(issue));
  assert.equal(restored.document.identity.nextId,deleted.document.identity.nextId);
  assert.equal((await session.redo(historyRequest("redo-tied",restored))).status,"committed");
  const redone=await repo.openLatest(docId);
  assert.deepEqual(redone.document.pending,deleted.document.pending);
  assert.deepEqual(redone.document.review,deleted.document.review);
  assert.deepEqual(redone.document.practice,deleted.document.practice);
});

test("delete final head splits a six-member beam at the actual gap, preserves original evidence and restores exact relations",async()=>{
  const {repo,docId,session,base,intent}=await setup();
  const s=base.document.score,[beamId,beam]=Object.entries(s.relations).find(([,r])=>r.kind==="beam"&&r.members.length===6);
  const eventId=beam.members[2],heads=base.index.headsFor(eventId);
  assert.equal(heads.length,1);
  const p=await session.prepare(intent("remove-middle",{kind:"deleteHead",headId:heads[0]}));
  assert.equal(p.status,"prepared",p.message);
  assert.ok(!Object.hasOwn(p.document.score.events,eventId));
  assert.ok(!Object.hasOwn(p.document.score.heads,heads[0]));
  assert.deepEqual(p.document.score.events,Object.fromEntries(Object.entries(s.events).filter(([id])=>id!==eventId)));
  assert.deepEqual(p.document.score.heads,Object.fromEntries(Object.entries(s.heads).filter(([id])=>id!==heads[0])));
  assert.deepEqual(p.document.pending[beamId].raw.value,beam);
  const pieces=p.document.pending[beamId].raw.replacementIds;
  assert.equal(pieces.length,2);
  assert.deepEqual(pieces.map(id=>p.document.score.relations[id].members),[beam.members.slice(0,2),beam.members.slice(3)]);
  assert.deepEqual(pieces.map(id=>p.document.score.relations[id].levels),[beam.levels.slice(0,1),beam.levels.slice(3)]);
  assert.ok(!p.document.identity.retiredIds.includes(beamId));
  assert.ok(!Object.hasOwn(p.document.score.relations,beamId));
  assert.deepEqual(p.document.evidence,base.document.evidence);
  assert.deepEqual((await repo.openLatest(docId)).document,base.document);
  assert.equal((await session.commit("remove-middle")).status,"committed");
  const deleted=await repo.openLatest(docId);
  assert.equal((await session.undo(historyRequest("undo-remove",deleted))).status,"committed");
  const restored=await repo.openLatest(docId);
  assert.deepEqual(restored.document.score,s);
  assert.deepEqual(restored.document.pending,base.document.pending);
  assert.deepEqual(restored.document.review,base.document.review);
  for(const id of pieces)assert.ok(restored.document.identity.retiredIds.includes(id));
  assert.equal(restored.document.identity.nextId,deleted.document.identity.nextId);
  assert.equal((await session.redo(historyRequest("redo-remove",restored))).status,"committed");
  const redone=await repo.openLatest(docId);
  assert.deepEqual(redone.document.score,deleted.document.score);
  assert.deepEqual(redone.document.pending,deleted.document.pending);
  assert.deepEqual(redone.document.review,deleted.document.review);
  const reopened=await openEditSession(repo,schema,docId);
  assert.equal((await reopened.undo(historyRequest("new-session-undo",redone))).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.score,base.document.score);
});

test("delete whole cross-staff group removes every head, isolates event and head anchors, detaches affected notes only",async()=>{
  const grouped=await chordFixture(),doc=structuredClone(grouped.document),s=doc.score;
  const eventId=Object.keys(s.events)[0],heads=Object.keys(s.heads),measure=s.events[eventId].position.measure;
  const otherMeasure=s.measureOrder.find(id=>id!==measure);
  const alloc=()=>"obj-"+doc.identity.nextId++;
  const slurId=alloc(),markId=alloc(),eventMarkId=alloc(),timedMarkId=alloc(),annotationId=alloc(),keepAnnotationId=alloc();
  s.relations[slurId]={kind:"slur",start:{kind:"event",id:eventId},end:{kind:"time",measure:otherMeasure,offset:{num:"0",den:"1"},side:"after"},direction:"auto"};
  s.marks[markId]={anchor:{kind:"head",id:heads[0]},scope:{kind:"score"},value:{kind:"fingering",symbol:"1"}};
  s.marks[eventMarkId]={anchor:{kind:"event",id:eventId},scope:{kind:"score"},value:{kind:"bow",symbol:"down"}};
  s.marks[timedMarkId]={anchor:{kind:"time",measure,offset:{num:"0",den:"1"},side:"after"},scope:{kind:"score"},value:{kind:"text",symbol:"test time"}};
  doc.practice.annotations[annotationId]={state:"active",targets:[eventId,heads[1],slurId],payload:{text:"test"}};
  doc.practice.annotations[keepAnnotationId]={state:"active",targets:[timedMarkId],payload:{text:"test"}};
  doc.review.confirmations=[measure,otherMeasure].map(measure=>({measure,scope:"notation",revision:0}));
  const {session,repo,docId,intent,base}=await setup({...grouped,document:doc});
  const p=await session.prepare(intent("delete-group",{kind:"deleteEvent",eventId}));
  assert.equal(p.status,"prepared",p.message);
  assert.deepEqual(p.document.score.events,{});
  assert.deepEqual(p.document.score.heads,{});
  assert.deepEqual(p.document.score.measureOrder,s.measureOrder);
  for(const [id,value] of [[slurId,s.relations[slurId]],[markId,s.marks[markId]],[eventMarkId,s.marks[eventMarkId]]])
    assert.deepEqual(p.document.pending[id].raw.value,value);
  assert.deepEqual(p.document.score.marks[timedMarkId],s.marks[timedMarkId]);
  assert.deepEqual(new Set(p.affectedMeasures),new Set([measure,otherMeasure]));
  assert.deepEqual(p.document.review.confirmations,[]);
  assert.deepEqual(p.document.practice.annotations[annotationId],{...doc.practice.annotations[annotationId],state:"detached"});
  assert.deepEqual(p.document.practice.annotations[keepAnnotationId],doc.practice.annotations[keepAnnotationId]);
  for(const id of [eventId,...heads])assert.ok(p.document.identity.retiredIds.includes(id));
  assert.equal((await session.commit("delete-group")).status,"committed");
  const removed=await repo.openLatest(docId);
  assert.equal((await session.undo(historyRequest("undo-group",removed))).status,"committed");
  const restored=await repo.openLatest(docId);
  assert.deepEqual(restored.document.score,base.document.score);
  assert.deepEqual(restored.document.practice,base.document.practice);
  assert.deepEqual(restored.document.review,base.document.review);
});

test("delete isolated rest preserves the measure and leaves no invented replacement",async()=>{
  const grouped=await chordFixture(),doc=structuredClone(grouped.document),s=doc.score;
  const eventId=Object.keys(s.events)[0],event=s.events[eventId];
  const {stem,...rest}=event;
  s.events[eventId]={...rest,kind:"rest"};
  for(const id of Object.keys(s.heads)){delete s.heads[id];doc.identity.retiredIds.push(id);}
  for(const a of Object.values(doc.practice.annotations))if(a.targets.some(id=>doc.identity.retiredIds.includes(id)))a.state="detached";
  const {repo,docId,session,base,intent}=await setup({...grouped,document:doc});
  const p=await session.prepare(intent("remove-rest",{kind:"deleteEvent",eventId}));
  assert.equal(p.status,"prepared",p.message);
  assert.deepEqual(p.document.score.events,{});
  assert.deepEqual(p.document.score.measures,base.document.score.measures);
  assert.equal((await session.commit("remove-rest")).status,"committed");
  const removed=await repo.openLatest(docId);
  assert.equal((await session.undo(historyRequest("undo-rest",removed))).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.score.events,s.events);
});

test("one remaining beam member has no beam; ambiguous fan style is retained only in pending",async()=>{
  const doc=structuredClone(fixture.document);
  const [shortId,short]=Object.entries(doc.score.relations).find(([,r])=>r.kind==="beam"&&r.members.length===2);
  const [longId,long]=Object.entries(doc.score.relations).find(([,r])=>r.kind==="beam"&&r.members.length>=5);
  long.fan="accelerate";
  const {session,intent}=await setup({...fixture,document:doc});
  for(const [rid,beam] of [[shortId,short],[longId,long]]){
    const id="remove-"+rid,p=await session.prepare(intent(id,{kind:"deleteEvent",eventId:beam.members[0]}));
    assert.equal(p.status,"prepared",p.message);
    assert.deepEqual(p.document.pending[rid].raw.value,beam);
    assert.ok(!p.document.pending[rid].raw.replacementIds);
    assert.ok(!Object.hasOwn(p.document.score.relations,rid));
    assert.equal((await session.cancel(id)).status,"cancelled");
  }
});

test("tuplet and multi-rest membership block deletion before any stage is written",async()=>{
  const doc=structuredClone(fixture.document),s=doc.score,eventId=Object.keys(s.events)[0],measure=s.events[eventId].position.measure;
  const tupletId="obj-"+doc.identity.nextId++,multiId="obj-"+doc.identity.nextId++;
  s.relations[tupletId]={kind:"tuplet",members:[{kind:"event",id:eventId}],actual:3,normal:2,unit:{num:"1",den:"2"},bracket:"auto",number:"auto",direction:"auto"};
  s.relations[multiId]={kind:"multiRest",measures:[measure],scope:{kind:"score"}};
  const {repo,docId,session,base,intent}=await setup({...fixture,document:doc});
  const p=await session.prepare(intent("delete-tuplet",{kind:"deleteEvent",eventId}));
  assert.equal(p.status,"blocked");assert.ok(p.relationIds.includes(tupletId));
  const other=Object.keys(s.events).find(id=>id!==eventId&&s.events[id].position.measure===measure);
  const q=await session.prepare(intent("delete-multirest",{kind:"deleteEvent",eventId:other}));
  assert.equal(q.status,"blocked");assert.ok(q.relationIds.includes(multiId));
  assert.deepEqual(await repo.listStages(),[]);
  assert.equal((await repo.openLatest(docId)).digest,base.digest);
});
test("deleting a grace owner or grace event cannot orphan a group",async()=>{
  const doc=structuredClone(fixture.document),s=doc.score;
  const [main,grace]=Object.keys(s.events),group="obj-"+doc.identity.nextId++;
  s.events[grace].position={kind:"grace",group};
  s.relations[group]={kind:"grace",main:{kind:"event",id:main},side:"before",members:[grace],style:"unknown"};
  const {session,repo,docId,base,intent}=await setup({...fixture,document:doc});
  const owner=await session.prepare(intent("delete-grace-owner",{kind:"deleteEvent",eventId:main}));
  assert.equal(owner.status,"blocked");assert.ok(owner.relationIds.includes(group));
  assert.equal((await session.prepare(intent("delete-grace-member",{kind:"deleteEvent",eventId:grace}))).status,"blocked");
  assert.deepEqual(await repo.listStages(),[]);
  assert.equal((await repo.openLatest(docId)).digest,base.digest);
});

test("note-to-rest conversion preserves event timing, cuts original beam without bridging, and restores heads on undo",async()=>{
  const {repo,docId,session,base,intent}=await setup();
  const s=base.document.score,[beamId,beam]=Object.entries(s.relations).find(([,r])=>r.kind==="beam"&&r.members.length===6);
  const eventId=beam.members[2],event=s.events[eventId],headIds=base.index.headsFor(eventId);
  const p=await session.prepare(intent("convert-beamed",{kind:"convertToRest",eventId}));
  assert.equal(p.status,"prepared",p.message);
  const {stem,...rest}=event;
  assert.deepEqual(p.document.score.events[eventId],{...rest,kind:"rest"});
  assert.deepEqual(Object.keys(p.document.score.events),Object.keys(s.events));
  assert.ok(!p.document.identity.retiredIds.includes(eventId));
  for(const id of headIds){assert.ok(!Object.hasOwn(p.document.score.heads,id));assert.ok(p.document.identity.retiredIds.includes(id));}
  assert.deepEqual(p.document.pending[beamId].raw.value,beam);
  const pieces=p.document.pending[beamId].raw.replacementIds;
  assert.deepEqual(pieces.map(id=>p.document.score.relations[id].members),[beam.members.slice(0,2),beam.members.slice(3)]);
  assert.deepEqual(p.document.evidence,base.document.evidence);
  assert.equal((await session.commit("convert-beamed")).status,"committed");
  const converted=await repo.openLatest(docId);
  assert.deepEqual(converted.index.durationOf(eventId),base.index.durationOf(eventId));
  assert.equal((await session.undo(historyRequest("undo-convert",converted))).status,"committed");
  const restored=await repo.openLatest(docId);
  assert.deepEqual(restored.document.score,s);
  assert.deepEqual(restored.document.pending,base.document.pending);
  assert.equal((await session.redo(historyRequest("redo-convert",restored))).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.score,converted.document.score);
});

test("convert cross-staff group to rest and back with explicit existing pitches; preserve event-level contextual notes and isolate head/playing marks",async()=>{
  const grouped=await chordFixture(),doc=structuredClone(grouped.document),s=doc.score;
  const eventId=Object.keys(s.events)[0],oldHeads=Object.keys(s.heads);
  const pitches=oldHeads.map(id=>{const {step,octave,alter}=s.heads[id];return {step,octave,alter};});
  const alloc=()=>"obj-"+doc.identity.nextId++;
  const text=alloc(),bow=alloc(),headNote=alloc(),eventNote=alloc(),headMark=alloc();
  s.marks[text]={anchor:{kind:"event",id:eventId},scope:{kind:"score"},value:{kind:"text",symbol:"test"}};
  s.marks[bow]={anchor:{kind:"event",id:eventId},scope:{kind:"score"},value:{kind:"bow",symbol:"down"}};
  s.marks[headMark]={anchor:{kind:"head",id:oldHeads[0]},scope:{kind:"score"},value:{kind:"fingering",symbol:"1"}};
  doc.practice.annotations[headNote]={state:"active",targets:[oldHeads[0]],payload:{text:"test"}};
  doc.practice.annotations[eventNote]={state:"active",targets:[eventId],payload:{text:"test event"}};
  const {session,repo,docId,base,intent}=await setup({...grouped,document:doc});
  const p=await session.prepare(intent("to-rest",{kind:"convertToRest",eventId}));
  assert.equal(p.status,"prepared",p.message);
  assert.deepEqual(p.document.score.heads,{});
  assert.deepEqual(p.document.score.marks[text],s.marks[text]);
  assert.deepEqual(p.document.pending[bow].raw.value,s.marks[bow]);
  assert.deepEqual(p.document.pending[headMark].raw.value,s.marks[headMark]);
  assert.equal(p.document.practice.annotations[headNote].state,"detached");
  assert.deepEqual(p.document.practice.annotations[eventNote],doc.practice.annotations[eventNote]);
  assert.equal((await session.commit("to-rest")).status,"committed");
  const rested=await repo.openLatest(docId);
  assert.equal((await session.prepare(intent("no-pitch",{kind:"convertToNote",eventId,pitches:[]},rested))).status,"blocked");
  assert.equal((await session.prepare(intent("duplicate",{kind:"convertToNote",eventId,pitches:[pitches[0],pitches[0]]},rested))).status,"blocked");
  assert.equal((await session.prepare(intent("sparse-pitches",{kind:"convertToNote",eventId,pitches:new Array(1)},rested))).status,"blocked");
  const q=await session.prepare(intent("to-note",{kind:"convertToNote",eventId,pitches},rested));
  assert.equal(q.status,"prepared",q.message);
  assert.equal(q.document.score.events[eventId].kind,"noteGroup");
  const ids=Object.keys(q.document.score.heads);
  assert.equal(ids.length,pitches.length);
  assert.ok(ids.every(id=>!oldHeads.includes(id)&&q.document.provenance[id].origin==="manual"));
  assert.deepEqual(q.document.score.events[eventId].duration,s.events[eventId].duration);
  assert.deepEqual(q.document.score.events[eventId].position,s.events[eventId].position);
  assert.deepEqual(q.document.pending,rested.document.pending);
  assert.equal((await session.commit("to-note")).status,"committed");
  const noted=await repo.openLatest(docId);
  assert.equal((await session.undo(historyRequest("undo-note",noted))).status,"committed");
  const backRest=await repo.openLatest(docId);
  assert.deepEqual(backRest.document.score,rested.document.score);
  for(const id of ids)assert.ok(backRest.document.identity.retiredIds.includes(id));
  assert.equal((await session.undo(historyRequest("undo-rest",backRest))).status,"committed");
  const original=await repo.openLatest(docId);
  assert.deepEqual(original.document.score,base.document.score);
  assert.deepEqual(original.document.practice,base.document.practice);
  assert.deepEqual(original.document.pending,base.document.pending);
  assert.equal((await session.redo(historyRequest("redo-rest",original))).status,"committed");
  const reRest=await repo.openLatest(docId);
  assert.equal((await session.redo(historyRequest("redo-note",reRest))).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.score,noted.document.score);
});

test("insert explicitly supplied rest and note into an existing deleted slot; new identity, exact timing, no automatic links",async()=>{
  const grouped=await chordFixture(),{repo,docId,session,base,intent}=await setup(grouped);
  const eventId=Object.keys(base.document.score.events)[0],event=base.document.score.events[eventId];
  const pitches=base.index.headsFor(eventId).map(id=>{const {step,octave,alter}=base.document.score.heads[id];return {step,octave,alter};});
  const add={kind:"addEvent",eventKind:"rest",measureId:event.position.measure,voiceId:event.voice,staffId:event.staff,offset:event.position.offset,duration:event.duration,pitches:[]};
  assert.equal((await session.prepare(intent("occupied",add))).status,"blocked");
  assert.equal((await session.prepare(intent("delete-slot",{kind:"deleteEvent",eventId}))).status,"prepared");
  assert.equal((await session.commit("delete-slot")).status,"committed");
  const empty=await repo.openLatest(docId);
  const preview=await session.prepare(intent("insert-rest",add,empty));
  assert.equal(preview.status,"prepared",preview.message);
  const restId=preview.changes[0].id;
  assert.notEqual(restId,eventId);
  assert.equal(preview.document.provenance[restId].origin,"manual");
  assert.deepEqual(preview.document.score.heads,{});
  assert.equal((await session.cancel("insert-rest")).status,"cancelled");
  const p=await session.prepare(intent("insert-note",{...add,eventKind:"noteGroup",pitches},empty));
  assert.equal(p.status,"prepared",p.message);
  assert.equal(p.changes[0].id,restId);
  assert.deepEqual(p.document.score.relations,empty.document.score.relations);
  assert.equal((await session.commit("insert-note")).status,"committed");
  const added=await repo.openLatest(docId);
  assert.deepEqual(added.index.durationOf(restId),base.index.durationOf(eventId));
  assert.deepEqual(added.index.positionOf(restId),base.index.positionOf(eventId));
  assert.equal(added.index.headsFor(restId).length,pitches.length);
  assert.equal((await session.undo(historyRequest("undo-insert",added))).status,"committed");
  const undone=await repo.openLatest(docId);
  assert.deepEqual(undone.document.score,empty.document.score);
  assert.equal((await session.redo(historyRequest("redo-insert",undone))).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.score,added.document.score);
});

test("explicit rest insertion commits without heads, warns for unknown measure length, and retains other voices",async()=>{
  const grouped=await chordFixture(),doc=structuredClone(grouped.document),s=doc.score;
  const event=Object.values(s.events)[0],voiceId="obj-"+doc.identity.nextId++;
  s.voices[voiceId]={part:s.voices[event.voice].part,label:"test other voice"};
  const measure=event.position.measure;s.measures[measure].length=null;
  const {repo,docId,session,base,intent}=await setup({...grouped,document:doc});
  const command={kind:"addEvent",eventKind:"rest",measureId:measure,voiceId,staffId:event.staff,offset:event.position.offset,duration:event.duration,pitches:[]};
  const p=await session.prepare(intent("other-voice",command));
  assert.equal(p.status,"prepared",p.message);
  assert.ok(p.warnings.some(w=>w.code==="unknown-measure-length"));
  assert.deepEqual(p.document.score.heads,s.heads);
  assert.deepEqual(p.document.score.events[Object.keys(s.events)[0]],event);
  assert.equal((await session.commit("other-voice")).status,"committed");
  const added=await repo.openLatest(docId);
  assert.equal(added.document.score.events[p.changes[0].id].kind,"rest");
  assert.equal(added.index.headsFor(p.changes[0].id).length,0);
});

test("insertion rejects malformed, out-of-measure, wrong-part, and conflicting explicit placements without writes",async()=>{
  const grouped=await chordFixture(),doc=structuredClone(grouped.document),s=doc.score,event=Object.values(s.events)[0],measureId=event.position.measure;
  s.measures[measureId].length={num:"3",den:"1"};
  const partId="obj-"+doc.identity.nextId++,staffId="obj-"+doc.identity.nextId++;
  s.parts[partId]={name:"test part"};s.staves[staffId]={part:partId,order:1};
  const {repo,docId,session,base,intent}=await setup({...grouped,document:doc});
  const command={kind:"addEvent",eventKind:"rest",measureId,voiceId:event.voice,staffId:event.staff,offset:event.position.offset,duration:event.duration,pitches:[]};
  const cases=[command,{...command,offset:{num:"3",den:"1"}},{...command,offset:{num:"2",den:"2"}},
    {...command,staffId},{...command,staffId:"missing"},{...command,eventKind:"noteGroup"},
    {...command,duration:{kind:"measure"}},{...command,duration:{kind:"exact",value:{num:"0",den:"1"}}}];
  for(const [i,c] of cases.entries())assert.equal((await session.prepare(intent("invalid-insert-"+i,c))).status,"blocked");
  assert.equal((await repo.openLatest(docId)).digest,base.digest);
  assert.deepEqual(await repo.listStages(),[]);
});

test("structural conversion/insertion guards reject whole-measure rest and tuplet context",async()=>{
  const grouped=await chordFixture(),doc=structuredClone(grouped.document),s=doc.score;
  const eventId=Object.keys(s.events)[0],original=s.events[eventId],measure=original.position.measure;
  const {step,octave,alter}=Object.values(s.heads)[0];
  const tupletId="obj-"+doc.identity.nextId++;
  s.relations[tupletId]={kind:"tuplet",members:[{kind:"event",id:eventId}],actual:3,normal:2,unit:{num:"1",den:"2"},bracket:"auto",number:"auto",direction:"auto"};
  let ctx=await setup({...grouped,document:doc});
  assert.equal((await ctx.session.prepare(ctx.intent("tuplet-convert",{kind:"convertToRest",eventId}))).status,"blocked");
  const c={kind:"addEvent",eventKind:"rest",measureId:measure,voiceId:original.voice,staffId:original.staff,offset:{num:"0",den:"1"},duration:original.duration,pitches:[]};
  assert.equal((await ctx.session.prepare(ctx.intent("tuplet-insert",c))).status,"blocked");
  delete s.relations[tupletId];
  const {stem,...rest}=original;
  s.events[eventId]={...rest,kind:"rest",position:{...rest.position,offset:{num:"0",den:"1"}},duration:{kind:"measure"}};
  for(const id of Object.keys(s.heads)){delete s.heads[id];doc.identity.retiredIds.push(id);}
  for(const a of Object.values(doc.practice.annotations))if(a.targets.some(id=>doc.identity.retiredIds.includes(id)))a.state="detached";
  ctx=await setup({...grouped,document:doc});
  assert.equal((await ctx.session.prepare(ctx.intent("whole-measure",{kind:"convertToNote",eventId,pitches:[{step,octave,alter}]}))).status,"blocked");
  assert.deepEqual(await ctx.repo.listStages(),[]);
});

async function tiedFixture(){
  const d=JSON.parse(readFileSync("docs/score-v3/fixtures/old-v2.json","utf8"));
  const a=d.events.find(n=>d.events.some(b=>b!==n&&b.measure===n.measure&&b.voice===n.voice&&b.midi===n.midi&&Math.abs(n.onset+n.duration-b.onset)<1e-9));
  const b=d.events.find(n=>n!==a&&n.measure===a.measure&&n.voice===a.voice&&n.midi===a.midi&&Math.abs(a.onset+a.duration-n.onset)<1e-9);
  a.tieOpen=true;b.tieClose=true;
  const fixture=await migrateLegacy(JSON.stringify(d),schema);
  const [tieId,tie]=Object.entries(fixture.document.score.relations).find(([,r])=>r.kind==="tie");
  return {fixture,tieId,tie};
}
test("pitch change isolates a tie, rejects mismatched repair, then restores the original relation ID after explicit correction",async()=>{
  const {fixture,tieId,tie}=await tiedFixture(),{repo,docId,session,base,intent}=await setup(fixture);
  const h=base.document.score.heads[tie.start.id],pitch={step:h.step,octave:h.octave,alter:h.alter===0?1:0};
  const p=await session.prepare(intent("pitch-tied",{kind:"changePitch",headId:tie.start.id,pitch}));
  assert.equal(p.status,"prepared",p.message);assert.deepEqual(p.document.pending[tieId].raw.value,tie);
  assert.equal((await session.commit("pitch-tied")).status,"committed");
  const changed=await repo.openLatest(docId);
  const repair={kind:"repairRelation",relationId:tieId,startId:tie.start.id,endId:tie.end.id};
  assert.equal((await session.prepare(intent("bad-repair",repair,changed))).status,"blocked");
  const restorePitch={kind:"changePitch",headId:tie.start.id,pitch:{step:h.step,octave:h.octave,alter:h.alter}};
  assert.equal((await session.prepare(intent("fix-pitch",restorePitch,changed))).status,"prepared");
  assert.equal((await session.commit("fix-pitch")).status,"committed");
  const corrected=await repo.openLatest(docId);
  const r=await session.prepare(intent("rebind",repair,corrected));
  assert.equal(r.status,"prepared",r.message);
  assert.deepEqual(r.document.score.relations[tieId],tie);
  assert.ok(!Object.hasOwn(r.document.pending,tieId));
  const issueId=p.changes.find(c=>c.kind==="issue").id;
  assert.equal(r.document.review.issues[issueId].state,"resolved");
  assert.equal((await session.commit("rebind")).status,"committed");
  const repaired=await repo.openLatest(docId);
  const reopened=await openEditSession(repo,schema,docId);
  assert.equal((await reopened.undo(historyRequest("undo-rebind",repaired))).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.pending[tieId],corrected.document.pending[tieId]);
});

test("explicit unlink and relink distinguish tie and slur, reject duplicate or backwards endpoints",async()=>{
  const {fixture,tieId,tie}=await tiedFixture(),{repo,docId,session,base,intent}=await setup(fixture);
  const link={kind:"linkRelation",relationKind:"tie",startId:tie.start.id,endId:tie.end.id};
  assert.equal((await session.prepare(intent("duplicate-tie",link))).status,"blocked");
  const unlink=await session.prepare(intent("unlink-tie",{kind:"unlinkRelation",relationId:tieId}));
  assert.equal(unlink.status,"prepared",unlink.message);
  assert.ok(unlink.document.identity.retiredIds.includes(tieId));
  assert.deepEqual(unlink.document.score.heads,base.document.score.heads);
  assert.equal((await session.commit("unlink-tie")).status,"committed");
  const removed=await repo.openLatest(docId);
  const reverse=await session.prepare(intent("reverse-tie",{...link,startId:link.endId,endId:link.startId},removed));
  assert.equal(reverse.status,"blocked");
  const p=await session.prepare(intent("new-tie",link,removed));
  assert.equal(p.status,"prepared",p.message);assert.notEqual(p.changes[0].id,tieId);
  assert.equal((await session.commit("new-tie")).status,"committed");
  const saved=await repo.openLatest(docId);
  const slur={kind:"linkRelation",relationKind:"slur",startId:base.document.score.heads[tie.start.id].event,endId:base.document.score.heads[tie.end.id].event};
  const q=await session.prepare(intent("new-slur",slur,saved));
  assert.equal(q.status,"prepared",q.message);assert.deepEqual(q.document.score.relations[p.changes[0].id],p.changes[0].after);
  assert.equal((await session.commit("new-slur")).status,"committed");
});

test("reopened history restores undo/redo branch, selection hint and idempotent receipt",async()=>{
  const {db,repo,docId,session,base,headId,intent}=await setup();
  const request=intent("persist-edit");
  assert.equal((await session.prepare(request)).status,"prepared");
  const saved=await session.commit(request.commandId);
  assert.equal(saved.status,"committed");assert.match(saved.receipt.journalDigest,/^[0-9a-f]{64}$/);
  repo.close();
  const second=createRepository(db.connect(),schema),reopened=await openEditSession(second,schema,docId);
  assert.deepEqual(reopened.historyInfo(),{undo:1,redo:0,selection:headId});
  assert.deepEqual((await reopened.commit(request.commandId)).receipt,saved.receipt);
  const edited=await second.openLatest(docId),undo=historyRequest("persistent-undo",edited);
  assert.equal((await reopened.undo(undo)).status,"committed");
  const undone=await second.openLatest(docId);
  second.close();
  const third=createRepository(db.connect(),schema),afterUndo=await openEditSession(third,schema,docId);
  assert.deepEqual(afterUndo.historyInfo(),{undo:0,redo:1,selection:headId});
  assert.equal((await afterUndo.undo(undo)).status,"already-committed");
  assert.equal((await afterUndo.redo(historyRequest("persistent-redo",undone))).status,"committed");
  const final=await third.openLatest(docId);
  assert.deepEqual(final.document.score,edited.document.score);
  assert.deepEqual(final.document.review,edited.document.review);
  assert.deepEqual(final.document.practice,base.document.practice);
});

test("failed publish retains journal in stage without changing history; new process may explicitly recover it",async()=>{
  const {db,repo,docId,session,base,intent}=await setup();
  assert.equal((await session.prepare(intent("crash-journal"))).status,"prepared");
  db.inject((op,store)=>op==="put"&&store==="heads");
  assert.equal((await session.commit("crash-journal")).status,"blocked");
  assert.deepEqual(session.historyInfo(),{undo:0,redo:0,selection:null});
  repo.close();
  const other=createRepository(db.connect(),schema);
  const untouched=await openEditSession(other,schema,docId);
  assert.equal(untouched.historyInfo().undo,0);
  assert.equal((await other.openLatest(docId)).digest,base.digest);
  assert.equal((await other.publishStage(docId,"crash-journal")).status,"committed");
  const restored=await openEditSession(other,schema,docId);
  assert.equal(restored.historyInfo().undo,1);
  const current=await other.openLatest(docId);
  assert.equal((await restored.undo(historyRequest("recover-undo",current))).status,"committed");
  assert.deepEqual((await other.openLatest(docId)).document.score,base.document.score);
});

test("journal corruption or missing parent refuses history reconstruction without rewriting head",async()=>{
  const {db,repo,docId,session,base,intent}=await setup();
  assert.equal((await session.prepare(intent("corrupt-journal"))).status,"prepared");
  assert.equal((await session.commit("corrupt-journal")).status,"committed");
  const saved=await repo.openLatest(docId);
  db.corrupt("snapshots",[docId,saved.revision],r=>({...r,journalText:r.journalText+" "}));
  assert.equal((await repo.openLatest(docId)).status,"recovery");
  await assert.rejects(openEditSession(repo,schema,docId));
  const other=await setup();
  assert.equal((await other.session.prepare(other.intent("missing-parent"))).status,"prepared");
  assert.equal((await other.session.commit("missing-parent")).status,"committed");
  const current=await other.repo.openLatest(other.docId);
  other.db.remove("snapshots",[other.docId,other.base.revision]);
  await assert.rejects(openEditSession(other.repo,schema,other.docId),/parent unavailable/);
  assert.equal((await other.repo.openLatest(other.docId)).digest,current.digest);
});

test("batch of independent pitch corrections is one committed revision and one persistent undo",async()=>{
  const {repo,docId,session,base,headId,intent}=await setup();
  const h=base.document.score.heads[headId];
  const [otherId,other]=Object.entries(base.document.score.heads).find(([id,x])=>id!==headId&&x.event!==h.event);
  const c=(id,x)=>({kind:"changePitch",headId:id,pitch:{step:x.step,octave:x.octave,alter:x.alter===0?1:0}});
  const command={kind:"batch",commands:[c(headId,h),c(otherId,other)]};
  const p=await session.prepare(intent("batch-two",command));
  assert.equal(p.status,"prepared",p.message);assert.equal(p.changes.length,2);
  assert.equal((await session.commit("batch-two")).status,"committed");
  const saved=await repo.openLatest(docId);
  assert.equal(saved.revision,base.revision+1);
  const reopened=await openEditSession(repo,schema,docId);
  assert.equal(reopened.historyInfo().undo,1);
  assert.equal((await reopened.undo(historyRequest("undo-batch",saved))).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.score,base.document.score);
});

test("new persistent branch after undo remains cut on reopen; cross-window history CAS rejects stale undo",async()=>{
  const {db,repo,docId,session,base,headId,pitch,intent}=await setup();
  assert.equal((await session.prepare(intent("branch-first"))).status,"prepared");
  assert.equal((await session.commit("branch-first")).status,"committed");
  const edited=await repo.openLatest(docId);
  const other=await openEditSession(createRepository(db.connect(),schema),schema,docId);
  assert.equal((await session.undo(historyRequest("cut-first",edited))).status,"committed");
  assert.equal((await other.undo(historyRequest("stale-undo",edited))).status,"conflict");
  const undone=await repo.openLatest(docId);
  const p=await session.prepare(intent("branch-next",{kind:"changePitch",headId,pitch:{...pitch,octave:pitch.octave+1}},undone));
  assert.equal(p.status,"prepared");
  assert.equal((await session.commit("branch-next")).status,"committed");
  const reopened=await openEditSession(repo,schema,docId),saved=await repo.openLatest(docId);
  assert.equal(reopened.historyInfo().redo,0);
  assert.equal((await reopened.redo(historyRequest("no-redo",saved))).status,"blocked");
});

test("current-snapshot portable backup is an explicit history boundary, not a fabricated undo stack",async()=>{
  const {repo,docId,session,intent}=await setup();
  assert.equal((await session.prepare(intent("portable-edit"))).status,"prepared");
  assert.equal((await session.commit("portable-edit")).status,"committed");
  const latest=await repo.openLatest(docId),bytes=await repo.exportLatest(docId);
  const restored=createRepository(memoryDatabase().connect(),schema);
  assert.equal((await restored.importPackage(bytes,{commandId:"import-current"})).status,"staged");
  assert.equal((await restored.publishStage(docId,"import-current")).status,"committed");
  const reopened=await openEditSession(restored,schema,docId),result=await restored.openLatest(docId);
  assert.deepEqual(result.document,latest.document);
  assert.deepEqual(reopened.historyInfo(),{undo:0,redo:0,selection:null});
  assert.equal((await reopened.undo(historyRequest("no-old-history",result))).status,"blocked");
});

test("removing journal metadata from a committed record is detected by the atomic receipt",async()=>{
  const {db,repo,docId,session,intent}=await setup();
  assert.equal((await session.prepare(intent("strip-journal"))).status,"prepared");
  assert.equal((await session.commit("strip-journal")).status,"committed");
  const current=await repo.openLatest(docId);
  db.corrupt("snapshots",[docId,current.revision],r=>{delete r.journalText;delete r.journalDigest;return r;});
  const recovered=await repo.openLatest(docId);
  assert.equal(recovered.status,"recovery");
  assert.match(recovered.message,/journal receipt mismatch/);
});

test("full history archive restores every version, receipt, redo branch, and stale stage atomically",async()=>{
  const {repo,docId,session,base,intent}=await setup();
  const p=await session.prepare(intent("archive-edit"));
  assert.equal(p.status,"prepared",p.message);
  assert.equal((await session.commit("archive-edit")).status,"committed");
  const edited=await repo.openLatest(docId);
  const draft=structuredClone(edited.document);draft.revision++;draft.score.measures[draft.score.measureOrder[0]].label="test draft";
  assert.equal((await repo.stageSnapshot(draft,new Map(),{commandId:"archive-stage",expectedRevision:edited.revision,expectedDigest:edited.digest})).status,"staged");
  assert.equal((await session.undo(historyRequest("archive-undo",edited))).status,"committed");
  const latest=await repo.openLatest(docId),bytes=await repo.exportHistory(docId);
  const db=memoryDatabase(),dest=createRepository(db.connect(),schema);
  db.inject((op,store)=>op==="add"&&store==="heads");
  assert.equal((await dest.importHistory(bytes)).status,"blocked");
  assert.equal((await dest.openLatest(docId)).status,"missing");
  for(const store of ["heads","snapshots","commits","stages","assets"])assert.equal(db.count(store),0);
  const restored=await dest.importHistory(bytes);
  assert.equal(restored.status,"restored",restored.message);
  assert.equal(restored.snapshots,3);assert.equal(restored.stages,1);
  assert.deepEqual((await dest.openLatest(docId)).document,latest.document);
  assert.deepEqual(await dest.listStages(),await repo.listStages());
  for(let rev=base.revision;rev<=latest.revision;rev++)assert.deepEqual((await dest.loadRevision(docId,rev)).document,(await repo.loadRevision(docId,rev)).document);
  const reopened=await openEditSession(dest,schema,docId);
  assert.equal(reopened.historyInfo().redo,1);
  assert.equal((await reopened.commit("archive-edit")).status,"already-committed");
  assert.equal((await reopened.redo(historyRequest("archive-redo",latest))).status,"committed");
  assert.deepEqual((await dest.openLatest(docId)).document.score,edited.document.score);
  assert.equal((await dest.publishStage(docId,"archive-stage")).status,"conflict");
  assert.equal((await dest.importHistory(bytes)).status,"conflict");
  const corrupted=bytes.slice();corrupted[corrupted.length-15]^=1;
  const clean=createRepository(memoryDatabase().connect(),schema);
  assert.equal((await clean.importHistory(corrupted)).status,"blocked");
  assert.equal((await clean.openLatest(docId)).status,"missing");
});

test("copy explicit beamed region into empty measure preserves internal mappings without copying personal history",async()=>{
  const doc=structuredClone(fixture.document),s=doc.score;
  const [beamId,beam]=Object.entries(s.relations).find(([,r])=>r.kind==="beam"&&r.members.length===6);
  // Add an empty measure to the test fixture only.
  const dest="obj-"+doc.identity.nextId++;s.measures[dest]={...s.measures[s.events[beam.members[0]].position.measure],label:"test empty"};s.measureOrder.push(dest);
  const {repo,docId,session,base,intent}=await setup({...fixture,document:doc});
  const c={kind:"copyEvents",eventIds:beam.members,measureId:dest,offset:{num:"0",den:"1"}};
  const p=await session.prepare(intent("copy-beam",c));
  assert.equal(p.status,"prepared",p.message);
  const map=p.sourceMap,newBeam=p.document.score.relations[map[beamId]];
  assert.deepEqual(newBeam.members,beam.members.map(id=>map[id]));
  assert.deepEqual(newBeam.levels,beam.levels);
  assert.deepEqual(p.document.practice,doc.practice);
  assert.deepEqual(p.document.evidence,doc.evidence);
  assert.equal((await session.commit("copy-beam")).status,"committed");
  const added=await repo.openLatest(docId);
  assert.equal(added.index.eventsInMeasure(dest).length,beam.members.length);
  const occupied=await session.prepare(intent("copy-overlap",c,added));
  assert.equal(occupied.status,"blocked");
  const reopened=await openEditSession(repo,schema,docId);
  assert.equal((await reopened.undo(historyRequest("undo-copy",added))).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.score,base.document.score);
});

test("split sustain retains original identity, creates per-head ties, and merges back exact duration",async()=>{
  const grouped=await chordFixture(),{repo,docId,session,base,intent}=await setup(grouped);
  const id=Object.keys(base.document.score.events)[0],old=base.document.score.events[id],d=base.index.durationOf(id);
  const {divide}=await import("./static/score-v3/fraction.js");
  const half=divide(d,{num:"2",den:"1"}),part={kind:"exact",value:half};
  const p=await session.prepare(intent("split-chord",{kind:"splitEvent",eventId:id,mode:"sustain",firstDuration:part,secondDuration:part}));
  assert.equal(p.status,"prepared",p.message);
  const second=p.sourceMap[id],heads=base.index.headsFor(id);
  assert.deepEqual(p.document.score.events[id].position,old.position);
  assert.equal(Object.values(p.document.score.relations).filter(r=>r.kind==="tie").length,heads.length);
  assert.equal((await session.commit("split-chord")).status,"committed");
  const split=await repo.openLatest(docId);
  const q=await session.prepare(intent("merge-chord",{kind:"mergeEvents",firstId:id,secondId:second,duration:old.duration},split));
  assert.equal(q.status,"prepared",q.message);
  assert.deepEqual(q.document.score.events,base.document.score.events);
  assert.deepEqual(q.document.score.heads,base.document.score.heads);
  assert.deepEqual(q.document.score.relations,base.document.score.relations);
  assert.equal((await session.commit("merge-chord")).status,"committed");
  const merged=await repo.openLatest(docId),reopened=await openEditSession(repo,schema,docId);
  assert.equal((await reopened.undo(historyRequest("undo-merge-chord",merged))).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.score,split.document.score);
});

test("split reattack keeps incoming/outgoing original ties at the correct edges and creates no internal tie",async()=>{
  const {fixture,tieId,tie}=await tiedFixture(),{session,base,intent}=await setup(fixture);
  const eventId=base.document.score.heads[tie.start.id].event;
  const {divide}=await import("./static/score-v3/fraction.js");
  const half={kind:"exact",value:divide(base.index.durationOf(eventId),{num:"2",den:"1"})};
  const p=await session.prepare(intent("split-reattack",{kind:"splitEvent",eventId,mode:"reattack",firstDuration:half,secondDuration:half}));
  assert.equal(p.status,"prepared",p.message);
  assert.equal(p.document.score.relations[tieId].start.id,p.sourceMap[tie.start.id]);
  assert.equal(p.document.score.relations[tieId].end.id,tie.end.id);
  assert.equal(Object.values(p.document.score.relations).filter(r=>r.kind==="tie").length,Object.values(base.document.score.relations).filter(r=>r.kind==="tie").length);
});

test("linked rhythm edit retains valid beams during explicit run shift or isolates broken edges with original evidence",async()=>{
  const {repo,docId,session,base,intent}=await setup();
  const [beamId,beam]=Object.entries(base.document.score.relations).find(([,r])=>r.kind==="beam"&&r.members.length===6);
  const id=beam.members[2];
  const p=await session.prepare(intent("shorten-linked",{kind:"changeDuration",eventId:id,duration:{kind:"written",base:{num:"1",den:"4"},dots:0},dependencyPolicy:"repair"}));
  assert.equal(p.status,"prepared",p.message);
  assert.deepEqual(p.document.pending[beamId].raw.value,beam);
  const pieces=p.document.pending[beamId].raw.replacementIds;
  assert.ok(pieces.length>=1);
  assert.ok(pieces.every(r=>!p.document.score.relations[r].members.includes(beam.members[2])||!p.document.score.relations[r].members.includes(beam.members[3])));
  assert.equal((await session.commit("shorten-linked")).status,"committed");
  const edited=await repo.openLatest(docId);
  assert.equal((await session.undo(historyRequest("undo-short-linked",edited))).status,"committed");
  assert.deepEqual((await repo.openLatest(docId)).document.score,base.document.score);
});

test("S3.5 full page correction uses V3 transactions, undo/redo, new-database history recovery, and independent reference",async()=>{
  const {projectLegacyReadOnly}=await import("./static/score-v3/adapters/legacy-migration.js");
  const {execFileSync}=await import("node:child_process");
  const {ScoreEditor}=await import("./static/score-editor.js");
  const raw=readFileSync("omr/benchmark/bach-bwv1006-menuet1.result.json");
  const whole=await migrateLegacy(raw,schema);
  assert.equal(whole.status,"ready");
  const {repo,docId,session,base,intent}=await setup(whole);
  const projection=projectLegacyReadOnly(base.document,base.report),bar=projection.events.filter(n=>n.measure===18);
  assert.equal(projection.events.length,215);assert.equal(bar.length,7);
  const target=bar.find(n=>n.midi===73),duplicate=bar.filter(n=>n.midi===68).at(-1);
  const command={kind:"changeDuration",eventId:target.eventId,duration:{kind:"written",base:{num:"1",den:"1"},dots:1},dependencyPolicy:"repair",shiftFollowing:true};
  const preview=await session.prepare(intent("s35-preview",command));
  assert.equal(preview.status,"prepared",preview.message);
  assert.equal((await session.cancel("s35-preview")).status,"cancelled");
  assert.equal((await repo.openLatest(docId)).digest,base.digest);
  assert.equal((await session.prepare(intent("s35-duration",command))).status,"prepared");
  assert.equal((await session.commit("s35-duration")).status,"committed");
  const changed=await repo.openLatest(docId);
  assert.equal((await session.prepare(intent("s35-confirmed-duplicate",{kind:"deleteHead",headId:duplicate.headId},changed))).status,"prepared");
  assert.equal((await session.commit("s35-confirmed-duplicate")).status,"committed");
  const corrected=await repo.openLatest(docId),view=projectLegacyReadOnly(corrected.document,corrected.report);
  assert.equal(view.events.length,214);
  const legacy=new ScoreEditor(JSON.parse(raw));
  legacy.update(legacy.bar(18).find(n=>n.midi===73)._id,{duration:1.5},{shiftFollowing:true});
  legacy.remove(legacy.bar(18).filter(n=>n.midi===68).at(-1)._id);
  const comparable=v=>v.events.map(n=>JSON.stringify([n.measure,n.midi,n.onset,n.duration,!!n.grace])).sort();
  assert.deepEqual(comparable(view),comparable(legacy.export()));
  const metrics=JSON.parse(execFileSync("python3",["-c",`
import sys,json
sys.path.insert(0,"omr/benchmark")
from evaluate_bach_menuet import ground_truth,model_events,metrics,ROOT,BASE
print(json.dumps(metrics(ground_truth((ROOT/(BASE+".ly")).read_text()),model_events(json.load(sys.stdin)))))
`],{input:JSON.stringify(view),encoding:"utf8"}));
  assert.equal(metrics.exact_pitch_onset_duration.matched,214);
  assert.equal(metrics.exact_pitch_onset_duration.f1,1);
  const {createHash}=await import("node:crypto");
  const rows=view.events.map(n=>JSON.stringify([n.measure,n.onsetFraction,n.midi,n.durationFraction,!!n.grace])).sort();
  assert.equal(createHash("sha256").update(JSON.stringify(rows)).digest("hex"),"8ff1d3d12ef3f149cac6029fcc1f0b6e646ee98566cd523c12e0be86a6a4c623");
  assert.deepEqual(corrected.document.practice,base.document.practice);
  assert.deepEqual(corrected.document.evidence,base.document.evidence);
  const dest=createRepository(memoryDatabase().connect(),schema);
  const transfer=await dest.importHistory(await repo.exportHistory(docId));
  assert.equal(transfer.status,"restored",transfer.message);
  let reopened=await openEditSession(dest,schema,docId),current=await dest.openLatest(docId);
  assert.equal(reopened.historyInfo().undo,2);
  assert.equal((await reopened.undo(historyRequest("s35-undo-delete",current))).status,"committed");
  current=await dest.openLatest(docId);
  assert.equal((await reopened.undo(historyRequest("s35-undo-duration",current))).status,"committed");
  current=await dest.openLatest(docId);
  assert.deepEqual(current.document.score,base.document.score);
  assert.deepEqual(current.document.review,base.document.review);
  reopened=await openEditSession(dest,schema,docId);
  assert.equal((await reopened.redo(historyRequest("s35-redo-duration",current))).status,"committed");
  current=await dest.openLatest(docId);
  assert.equal((await reopened.redo(historyRequest("s35-redo-delete",current))).status,"committed");
  const final=await dest.openLatest(docId);
  assert.deepEqual(final.document.score,corrected.document.score);
  assert.deepEqual(final.document.review,corrected.document.review);
  assert.deepEqual(final.document.evidence,base.document.evidence);
  assert.deepEqual(final.assets.get(final.report.sourceAsset),new Uint8Array(raw));
});

test("explicit following shift preserves full beam and known tie continuity; invalid tie is archived",async()=>{
  const {fixture,tieId,tie}=await tiedFixture(),{session,base,intent}=await setup(fixture);
  const id=base.document.score.heads[tie.start.id].event;
  const {divide}=await import("./static/score-v3/fraction.js");
  const duration={kind:"exact",value:divide(base.index.durationOf(id),{num:"2",den:"1"})};
  const p=await session.prepare(intent("tie-preserve",{kind:"changeDuration",eventId:id,duration,dependencyPolicy:"preserve",shiftFollowing:true}));
  // Other explicit dependencies in this fixture may require review;
  // the preserve policy must never silently archive them.
  if(p.status==="prepared"){
    assert.deepEqual(p.document.score.relations[tieId],tie);
    assert.equal((await session.cancel("tie-preserve")).status,"cancelled");
  }else assert.equal(p.status,"blocked");
  const q=await session.prepare(intent("tie-repair",{kind:"changeDuration",eventId:id,duration,dependencyPolicy:"repair"}));
  assert.equal(q.status,"prepared",q.message);
  assert.deepEqual(q.document.pending[tieId].raw.value,tie);
  assert.ok(!Object.hasOwn(q.document.score.relations,tieId));
});

test("invalid split or merge and external copy overlap never publish partial structure",async()=>{
  const grouped=await chordFixture(),{repo,docId,session,base,intent}=await setup(grouped);
  const id=Object.keys(base.document.score.events)[0],e=base.document.score.events[id];
  const badSplit={kind:"splitEvent",eventId:id,firstDuration:e.duration,secondDuration:e.duration,mode:"sustain"};
  const badMerge={kind:"mergeEvents",firstId:id,secondId:id,duration:e.duration};
  const badCopy={kind:"copyEvents",eventIds:[id],measureId:e.position.measure,offset:e.position.offset};
  for(const [i,c] of [badSplit,badMerge,badCopy].entries())assert.equal((await session.prepare(intent("invalid-structure-"+i,c))).status,"blocked");
  assert.equal((await repo.openLatest(docId)).digest,base.digest);
  assert.deepEqual(await repo.listStages(),[]);
});

test("whole-page rhythm correction keeps the original contiguous beam ID when its run shifts together",async()=>{
  const whole=await migrateLegacy(readFileSync("omr/benchmark/bach-bwv1006-menuet1.result.json"),schema);
  const {session,base,intent}=await setup(whole);
  const s=base.document.score,measure=s.measureOrder[17];
  const [id]=Object.entries(s.events).find(([eid,e])=>e.position.measure===measure&&base.index.headsFor(eid).some(h=>s.heads[h].step==="C"&&s.heads[h].octave===5));
  const beams=Object.entries(s.relations).filter(([,r])=>r.kind==="beam"&&r.members.every(eid=>s.events[eid].position.measure===measure));
  assert.ok(beams.length>0);
  const p=await session.prepare(intent("preserve-beam-run",{kind:"changeDuration",eventId:id,duration:{kind:"written",base:{num:"1",den:"1"},dots:1},dependencyPolicy:"preserve",shiftFollowing:true}));
  assert.equal(p.status,"prepared",p.message);
  for(const [rid,r] of beams)assert.deepEqual(p.document.score.relations[rid],r);
});
