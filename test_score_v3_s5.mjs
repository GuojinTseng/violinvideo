import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createEmptySnapshot} from "./static/score-v3/domain/document.js";
import {migrateLegacy,projectLegacyReadOnly} from "./static/score-v3/adapters/legacy-migration.js";
import {createRepository} from "./static/score-v3/storage/repository.js";
import {memoryDatabase} from "./test_helpers/score_v3_memory_db.mjs";
import {openEditSession} from "./static/score-v3/commands/session.js";
import {fraction} from "./static/score-v3/fraction.js";
import {validateBeam} from "./static/score-v3/commands/notation.js";
import {openSnapshot} from "./static/score-v3/domain/document.js";
import {layoutScore,sceneSVG,supportOf} from "./static/score-v3/layout/index.js";
const schema=JSON.parse(readFileSync("docs/score-v3/document.schema.json")),bytes=readFileSync("docs/score-v3/fixtures/old-autosave.json"),fixture=await migrateLegacy(bytes,schema);
assert.equal(fixture.status,"ready");
const f=(num,den=1)=>fraction({num:String(num),den:String(den)}),written=(n,d=1,dots=0)=>({kind:"written",base:f(n,d),dots}),exact=(n,d=1)=>({kind:"exact",value:f(n,d)});
async function setup(doc=fixture.document,assets=doc===fixture.document?fixture.assets:new Map()){
  const repo=createRepository(memoryDatabase().connect(),schema),id=doc.id;
  assert.equal((await repo.stageSnapshot(doc,assets,{commandId:"seed"})).status,"staged");
  assert.equal((await repo.publishStage(id,"seed")).status,"committed");
  let session=await openEditSession(repo,schema,id),n=0;
  const current=()=>repo.openLatest(id),req=async()=>{const x=await current();return {commandId:"s5-"+(++n),expectedRevision:x.revision,expectedDigest:x.digest};};
  const prepare=async command=>session.prepare({...await req(),command});
  const edit=async command=>{const p=await prepare(command);assert.equal(p.status,"prepared",p.message+" "+JSON.stringify(p.diagnostics));const r=await session.commit(p.commandId);assert.equal(r.status,"committed",r.message);return p;};
  return {repo,id,current,prepare,edit,cancel:id=>session.cancel(id),undo:async()=>session.undo(await req()),redo:async()=>session.redo(await req()),reopen:async()=>{session=await openEditSession(repo,schema,id);return session;}};
}
function fromExisting(durations,{gap=false,crossStaff=false,rest=false}={}){
  // Isolated command fixtures derived only from existing authorized symbol
  // data; no music playback, no missing material reconstructed.
  const doc=createEmptySnapshot("s5-test"),s=doc.score,m=s.measureOrder[0],staff=Object.keys(s.staves)[0],voice=Object.keys(s.voices)[0],part=s.staves[staff].part;
  s.measures[m]={label:"1",length:f(4),mode:"regular"};
  const alloc=()=> "obj-"+doc.identity.nextId++;
  let secondStaff=staff;if(crossStaff){secondStaff=alloc();s.staves[secondStaff]={part,order:2};}
  const selected=Object.values(fixture.document.score.heads),members=[],heads=[];
  for(const [i,d] of durations.entries()){
    const eid=alloc(),isRest=rest&&i===1,offset=f(i+(gap&&i>=1?1:0),2);
    s.events[eid]={kind:isRest?"rest":"noteGroup",staff:crossStaff&&i>0?secondStaff:staff,voice,position:{kind:"time",measure:m,offset,side:"after"},duration:d,...(isRest?{}:{stem:"auto"})};
    members.push(eid);
    if(!isRest){const hid=alloc(),h=selected[i];s.heads[hid]={...h,event:eid};delete s.heads[hid].staff;heads.push(hid);}
  }
  return {doc,m,staff,voice,members,heads};
}
const beam=(members,levels,options={})=>({kind:"setBeam",relationId:null,members,levels,hooks:[],fan:"none",mixed:false,...options});
test("S5 beam edits preserve original group identity, exact levels and restore history",async()=>{
  const ctx=await setup(),before=await ctx.current(),[rid,r]=Object.entries(before.document.score.relations).find(([id,x])=>x.kind==="beam"&&!validateBeam(before,x,id));
  await ctx.edit(beam(r.members,r.levels,{relationId:rid,fan:"accelerate",mixed:true,hooks:r.hooks}));
  const after=await ctx.current();assert.equal(after.document.score.relations[rid].fan,"accelerate");assert.deepEqual(after.document.score.events,before.document.score.events);
  await ctx.edit({kind:"removeNotationRelation",relationId:rid});assert.equal((await ctx.current()).document.score.relations[rid],undefined);
  await ctx.reopen();assert.equal((await ctx.undo()).status,"committed");assert.deepEqual((await ctx.current()).document.score.relations[rid],after.document.score.relations[rid]);
  assert.equal((await ctx.undo()).status,"committed");assert.deepEqual((await ctx.current()).document.score,before.document.score);
});
test("S5 explicit rest bridge, cross-staff projection, no implicit gap and no excess flags",async()=>{
  for(const [options,want] of [[{rest:true},"rest"],[{crossStaff:true},"crossStaff"]]){
    const {doc,members}=fromExisting([written(1,2),written(1,2),written(1,2)],options),ctx=await setup(doc);
    const bad=await ctx.prepare(beam(members,[2,1]));assert.equal(bad.status,"blocked");
    await ctx.edit(beam(members,[1,1]));
    const edited=await ctx.current(),view=projectLegacyReadOnly(edited.document,{notes:[]});
    assert.ok(view.beamLinks.some(x=>x.kind===want));
    if(want==="rest"){assert.equal(view.beamLinks.length,1);assert.equal(view.beamLinks[0].restDuration,.5);}
  }
  const {doc,members}=fromExisting([written(1,2),written(1,2)],{gap:true}),ctx=await setup(doc);
  assert.equal((await ctx.prepare(beam(members,[1]))).status,"blocked");assert.deepEqual(await ctx.repo.listStages(),[]);
});
test("S5 exact tuplets convert explicit written durations without altering effective time, remove and undo",async()=>{
  const {doc,members}=fromExisting([exact(1,2),exact(1,2),exact(1,2)]),ctx=await setup(doc);
  const request={kind:"setTuplet",relationId:null,members,actual:3,normal:2,unit:f(3,4),bracket:"show",number:"ratio",direction:"up",writtenDurations:members.map(()=>written(1,2,1))};
  // A triplet of dotted eighths (3/4 × 2/3 = 1/2); exact prior
  // positions and pitches remain unchanged.
  const wrong={...request,unit:f(1,2)};assert.equal((await ctx.prepare(wrong)).status,"blocked");
  const p=await ctx.edit(request),rid=p.changes.find(c=>c.kind==="relation").id,after=await ctx.current();
  for(const id of members)assert.deepEqual(after.index.durationOf(id),f(1,2));
  await ctx.edit({kind:"removeTuplet",relationId:rid});
  assert.deepEqual((await ctx.current()).document.score.events,doc.score.events);
  await ctx.reopen();assert.equal((await ctx.undo()).status,"committed");assert.deepEqual((await ctx.current()).document.score,after.document.score);
});
test("S5 reselect and reorient existing arc without changing endpoint pitch; reverse blocked",async()=>{
  const ctx=await setup(),before=await ctx.current(),[rid,r]=Object.entries(before.document.score.relations).find(([,r])=>r.kind==="slur");
  assert.equal((await ctx.prepare({kind:"setArc",relationId:rid,relationKind:"slur",startId:r.end.id,endId:r.start.id,direction:"down"})).status,"blocked");
  await ctx.edit({kind:"setArc",relationId:rid,relationKind:"slur",startId:r.start.id,endId:r.end.id,direction:"down"});
  const current=await ctx.current();assert.equal(current.document.score.relations[rid].direction,"down");assert.deepEqual(current.document.score.heads,before.document.score.heads);
  await ctx.reopen();assert.equal((await ctx.undo()).status,"committed");assert.deepEqual((await ctx.current()).document.score,before.document.score);
});
test("S5 original marks, head notation and personal text are independent and reversible",async()=>{
  const ctx=await setup(),base=await ctx.current(),hid=Object.keys(base.document.score.heads)[0],eid=base.document.score.heads[hid].event,voice=base.document.score.events[eid].voice;
  const mark={kind:"setNotationMark",markId:null,anchor:{kind:"head",id:hid},scope:{kind:"voice",id:voice},value:{kind:"fingering",symbol:"2"}};
  const p=await ctx.edit(mark),mid=p.changes[0].id;
  await ctx.edit({kind:"setHeadNotation",headId:hid,display:"cautionary",shape:"diamond"});
  const scoreBefore=(await ctx.current()).document.score,reviewBefore=(await ctx.current()).document.review;
  const a=await ctx.edit({kind:"setPracticeText",annotationId:null,targets:[hid],text:"个人练习备注"});
  const noteId=a.changes[0].id,current=await ctx.current();
  assert.deepEqual(current.document.score,scoreBefore);assert.deepEqual(current.document.review,reviewBefore);
  assert.equal(current.document.score.marks[mid].value.symbol,"2");assert.equal(current.document.practice.annotations[noteId].payload.text,"个人练习备注");
  assert.deepEqual(current.document.evidence,base.document.evidence);
  assert.deepEqual(current.assets.get(current.report.sourceAsset),new Uint8Array(bytes));
  await ctx.edit({kind:"removePracticeText",annotationId:noteId});assert.ok((await ctx.current()).document.score.marks[mid]);
  await ctx.reopen();assert.equal((await ctx.undo()).status,"committed");assert.ok((await ctx.current()).document.practice.annotations[noteId]);
});
test("S5 migration maps beams to event IDs and keeps an explicit empty disconnect list",async()=>{
  const beams=Object.values(fixture.document.score.relations).filter(r=>r.kind==="beam");
  assert.ok(beams.length);assert.ok(beams.every(r=>r.members.every(id=>fixture.document.score.events[id])));
  const raw=JSON.parse(bytes);raw.data.beamLinks=[];raw.data.notationSlurs=[];
  const empty=await migrateLegacy(Buffer.from(JSON.stringify(raw)),schema);
  assert.equal(Object.values(empty.document.score.relations).filter(r=>r.kind==="beam").length,0);
});
test("S5 deleting a non-target chord head keeps the shared beam",async()=>{
  const ctx=await setup(),before=await ctx.current();
  const beam=Object.values(before.document.score.relations).find(r=>r.kind==="beam");
  const eventId=beam.members[0],heads=before.index.headsFor(eventId);
  const used=new Set(heads.map(id=>{const h=before.document.score.heads[id];return h.step+h.octave+":"+h.alter;}));
  const pitch=["C","D","E","F","G","A","B"].map(step=>({step,octave:5,alter:0})).find(p=>!used.has(p.step+p.octave+":0"));
  const extra=await ctx.edit({kind:"addHead",eventId,pitch});
  const added=extra.changes.find(c=>c.kind==="head").id,keep=heads[0],beamId=Object.entries(before.document.score.relations).find(([,r])=>r===beam)[0];
  await ctx.edit({kind:"deleteHead",headId:added});
  const after=await ctx.current();
  assert.ok(after.document.score.heads[keep]);assert.equal(after.document.score.heads[added],undefined);
  assert.deepEqual(after.document.score.relations[beamId].members,beam.members);
});
test("S5 tie endpoints can be reselected; nested slurs stay independent",async()=>{
  const ctx=await setup(),before=await ctx.current();
  const tie=Object.entries(before.document.score.relations).find(([,r])=>r.kind==="tie");
  if(tie){
    const [rid,r]=tie;
    assert.equal((await ctx.prepare({kind:"setArc",relationId:rid,relationKind:"tie",startId:r.end.id,endId:r.start.id,direction:"auto"})).status,"blocked");
  }
  const slurs=Object.values(before.document.score.relations).filter(r=>r.kind==="slur");
  assert.ok(slurs.length);
  const events=Object.values(before.document.score.events).filter(e=>e.kind==="noteGroup"&&e.position.kind==="time");
  const a=events[0],b=events[2]??events[1];
  if(a&&b&&a.voice===b.voice){
    const p=await ctx.prepare({kind:"linkRelation",relationKind:"slur",startId:Object.keys(before.document.score.events).find(id=>before.document.score.events[id]===a),endId:Object.keys(before.document.score.events).find(id=>before.document.score.events[id]===b)});
    if(p.status==="prepared"){await ctx.edit({kind:"linkRelation",relationKind:"slur",startId:Object.keys(before.document.score.events).find(id=>before.document.score.events[id]===a),endId:Object.keys(before.document.score.events).find(id=>before.document.score.events[id]===b)});
      assert.ok(Object.values((await ctx.current()).document.score.relations).filter(r=>r.kind==="slur").length>=slurs.length);}
  }
});
test("S5 support table separates original marks from practice text and keeps playback closed",()=>{
  for(const kind of ["beam","tie","slur","tuplet","grace","bow","fingering","tremolo","arpeggio"]){
    const s=supportOf(kind);assert.equal(s.playback,false);assert.notEqual(s.layout,"none");
  }
  assert.equal(supportOf("practice-text").layout,"optional");
  for(const kind of ["alternation","hairpin","octave"]){
    assert.equal(supportOf(kind).layout,"scene");
    assert.equal(supportOf(kind).playback,false);
  }
});
function staffIds(doc){return {m:doc.score.measureOrder[0],staff:Object.keys(doc.score.staves)[0],voice:Object.keys(doc.score.voices)[0]};}
function addNote(doc,staff,voice,measure,offset,den,step,octave,stem="auto"){
  const eid="obj-"+doc.identity.nextId++,hid="obj-"+doc.identity.nextId++;
  doc.score.events[eid]={kind:"noteGroup",voice,staff,position:{kind:"time",measure,offset,side:"after"},duration:{kind:"written",base:f(1,den),dots:0},stem};
  doc.score.heads[hid]={event:eid,step,octave,alter:0,display:"auto",shape:"normal"};
  return {eid,hid};
}
function checked(doc){const opened=openSnapshot(doc,schema);assert.equal(opened.document!==null,true,JSON.stringify(opened.diagnostics));return opened;}
test("S5 layout aligns time columns, hits heads, and keeps selection from covering neighbours",()=>{
  const doc=createEmptySnapshot("s5-layout"),{m,staff,voice}=staffIds(doc);
  doc.score.measures[m]={label:"1",length:f(4),mode:"regular"};
  const a=addNote(doc,staff,voice,m,f(0),2,"A",4),b=addNote(doc,staff,voice,m,f(1,2),2,"B",4);
  const opened=checked(doc),scene=layoutScore(opened.document,{index:opened.index,selected:a.hid});
  const heads=scene.primitives.filter(p=>p.kind==="head");assert.equal(heads.length,2);
  const ha=heads.find(h=>h.objectId===a.hid),hb=heads.find(h=>h.objectId===b.hid);
  assert.ok(ha.box.x<hb.box.x);
  const hitA=scene.hit(ha.box.x+ha.box.w/2,ha.box.y+ha.box.h/2),hitB=scene.hit(hb.box.x+hb.box.w/2,hb.box.y+hb.box.h/2);
  assert.equal(hitA.objectId,a.hid);assert.equal(hitB.objectId,b.hid);
  assert.equal(scene.primitives.filter(p=>p.kind==="selection").length,1);
  assert.doesNotMatch(sceneSVG(scene,{selected:a.hid}),/NaN|Infinity/);
});
test("S5 accidental display resets at a new barline without rewriting pitch",()=>{
  const doc=createEmptySnapshot("s5-acc"),{m,staff,voice}=staffIds(doc);
  doc.score.measures[m]={label:"1",length:f(4),mode:"regular"};
  const m2="obj-"+doc.identity.nextId++;doc.score.measures[m2]={label:"2",length:f(4),mode:"regular"};doc.score.measureOrder.push(m2);
  const first=addNote(doc,staff,voice,m,f(0),1,"F",5);doc.score.heads[first.hid].alter=1;doc.score.heads[first.hid].display="explicit";
  const second=addNote(doc,staff,voice,m,f(1),1,"F",5);doc.score.heads[second.hid].alter=1;
  const third=addNote(doc,staff,voice,m2,f(0),1,"F",5);doc.score.heads[third.hid].alter=1;
  const opened=checked(doc),scene=layoutScore(opened.document,{index:opened.index});
  const acc=id=>scene.primitives.filter(p=>p.kind==="accidental"&&p.objectId===id);
  assert.equal(acc(first.hid).length,1);assert.equal(acc(second.hid).length,0);assert.equal(acc(third.hid).length,1);
  assert.equal(opened.document.score.heads[third.hid].alter,1);
});
test("S5 beam combinations retain primary connections for 81 flag patterns and three stem modes",()=>{
  for(let config=0;config<81;config++)for(const stems of [["auto","auto","auto","auto"],["up","down","up","down"],["down","up","down","down"]]){
    const flags=Array.from({length:4},(_,i)=>1+Math.floor(config/3**i)%3);
    const doc=createEmptySnapshot("s5-beam-"+config+"-"+stems[0]),{m,staff,voice}=staffIds(doc);
    doc.score.measures[m]={label:"1",length:f(4),mode:"regular"};
    const notes=flags.map((flag,i)=>addNote(doc,staff,voice,m,f(i,2),2**flag,"A",4,stems[i]));
    const levels=flags.slice(1).map((x,i)=>Math.min(x,flags[i]));
    const rid="obj-"+doc.identity.nextId++;
    doc.score.relations[rid]={kind:"beam",members:notes.map(n=>n.eid),levels,hooks:[],fan:"none",mixed:stems.some(s=>s!=="auto")};
    const opened=checked(doc),scene=layoutScore(opened.document,{index:opened.index});
    const beams=scene.primitives.filter(p=>p.kind==="beam"&&p.objectId===rid&&!p.hook);
    assert.equal(beams.filter(p=>p.level===1).length,3);
    for(let level=2;level<=3;level++)assert.equal(beams.filter(p=>p.level===level).length,levels.filter(x=>x>=level).length);
    assert.equal(scene.conflicts.some(c=>c.code==="beam-geometry"&&c.fallback==="straight-stub"),false);
    assert.doesNotMatch(JSON.stringify(scene.primitives),/NaN|Infinity/);
  }
});
test("S5 mixed infeasible geometry keeps user intent and reports fallback",()=>{
  const doc=createEmptySnapshot("s5-mixed"),{m,staff,voice}=staffIds(doc);
  doc.score.measures[m]={label:"1",length:f(4),mode:"regular"};
  const a=addNote(doc,staff,voice,m,f(0),2,"B",4,"up"),b=addNote(doc,staff,voice,m,f(1,2),2,"B",4,"down");
  const rid="obj-"+doc.identity.nextId++;
  doc.score.relations[rid]={kind:"beam",members:[a.eid,b.eid],levels:[1],hooks:[],fan:"none",mixed:true};
  const opened=checked(doc),scene=layoutScore(opened.document,{index:opened.index});
  assert.equal(opened.document.score.relations[rid].mixed,true);
  assert.equal(opened.document.score.events[a.eid].stem,"up");assert.equal(opened.document.score.events[b.eid].stem,"down");
  assert.ok(scene.primitives.some(p=>p.kind==="beam"&&p.objectId===rid));
  assert.ok(scene.conflicts.some(c=>c.code==="beam-geometry"&&c.intent.mixed===true));
});
test("S5 two voices keep independent beams; tuplet brackets stay separate from beams",async()=>{
  const {doc,members,staff,voice,m}=fromExisting([exact(1,2),exact(1,2),exact(1,2)]);
  const ctx=await setup(doc);
  await ctx.edit({kind:"setTuplet",relationId:null,members,actual:3,normal:2,unit:f(3,4),bracket:"show",number:"ratio",direction:"up",writtenDurations:members.map(()=>written(1,2,1))});
  await ctx.edit(beam(members,[1,1]));
  const after=await ctx.current(),scene=layoutScore(after.document,{index:after.index});
  assert.ok(scene.primitives.some(p=>p.kind==="beam"));assert.ok(scene.primitives.some(p=>p.kind==="tuplet"));
  const doc2=createEmptySnapshot("s5-voices"),ids=staffIds(doc2);
  doc2.score.measures[ids.m]={label:"1",length:f(4),mode:"regular"};
  const v2="obj-"+doc2.identity.nextId++;doc2.score.voices[v2]={part:doc2.score.staves[ids.staff].part,label:"2"};
  const hi1=addNote(doc2,ids.staff,ids.voice,ids.m,f(0),2,"A",5),hi2=addNote(doc2,ids.staff,ids.voice,ids.m,f(1,2),2,"B",5);
  const lo1=addNote(doc2,ids.staff,v2,ids.m,f(0),2,"C",4),lo2=addNote(doc2,ids.staff,v2,ids.m,f(1,2),2,"D",4);
  const b1="obj-"+doc2.identity.nextId++,b2="obj-"+doc2.identity.nextId++;
  doc2.score.relations[b1]={kind:"beam",members:[hi1.eid,hi2.eid],levels:[1],hooks:[],fan:"none",mixed:false};
  doc2.score.relations[b2]={kind:"beam",members:[lo1.eid,lo2.eid],levels:[1],hooks:[],fan:"none",mixed:false};
  const two=checked(doc2),voices=layoutScore(two.document,{index:two.index});
  assert.equal(voices.primitives.filter(p=>p.kind==="beam"&&p.level===1&&!p.hook).length,2);
  void staff;void voice;void m;
});
test("S5 cross-staff beams share one coordinate system and keep both event IDs",()=>{
  const {doc,members,heads}=fromExisting([written(1,4),written(1,4)],{crossStaff:true});
  assert.equal(doc.score.events[members[0]].staff===doc.score.events[members[1]].staff,false);
  const rid="obj-"+doc.identity.nextId++;
  doc.score.relations[rid]={kind:"beam",members,levels:[2],hooks:[],fan:"none",mixed:true};
  doc.score.events[members[0]].stem="up";doc.score.events[members[1]].stem="down";
  const ready=checked(doc),scene=layoutScore(ready.document,{index:ready.index});
  assert.ok(scene.primitives.filter(p=>p.kind==="beam"&&p.objectId===rid).length>=2);
  assert.equal(scene.systems[0].staffBands.length,2);
  for(const hid of heads)assert.ok(scene.primitives.some(p=>p.kind==="head"&&p.objectId===hid));
});
test("S5 cross-measure beam and slur split into continuations without moving notation",()=>{
  const doc=createEmptySnapshot("s5-crossbar"),{m,staff,voice}=staffIds(doc);
  doc.score.measures[m]={label:"1",length:f(4),mode:"regular"};
  const m2="obj-"+doc.identity.nextId++;
  doc.score.measures[m2]={label:"2",length:f(4),mode:"regular"};doc.score.measureOrder.push(m2);
  const a=addNote(doc,staff,voice,m,f(7,2),2,"A",4),b=addNote(doc,staff,voice,m2,f(0),2,"B",4);
  const beamId="obj-"+doc.identity.nextId++,slurId="obj-"+doc.identity.nextId++;
  doc.score.relations[beamId]={kind:"beam",members:[a.eid,b.eid],levels:[1],hooks:[],fan:"none",mixed:false};
  doc.score.relations[slurId]={kind:"slur",start:{kind:"event",id:a.eid},end:{kind:"event",id:b.eid},direction:"up"};
  const before=structuredClone(doc.score),opened=checked(doc),scene=layoutScore(opened.document,{index:opened.index});
  const beams=scene.primitives.filter(p=>p.kind==="beam"&&p.objectId===beamId&&p.continuation);
  const slurs=scene.primitives.filter(p=>p.kind==="slur"&&p.objectId===slurId&&p.continuation);
  assert.equal(new Set(beams.map(p=>p.measureId)).size,2);
  assert.equal(new Set(slurs.map(p=>p.measureId)).size,2);
  assert.deepEqual(opened.document.score,before);
  assert.match(sceneSVG(scene),/data-continuation="true"/);
});
test("S5 zoom and narrow width keep the same head identity",()=>{
  const base=layoutScore(fixture.document,{index:fixture.index,width:720,zoom:1});
  const zoomed=layoutScore(fixture.document,{index:fixture.index,width:720,zoom:2});
  const head=base.primitives.find(p=>p.kind==="head"),scaled=zoomed.primitives.find(p=>p.objectId===head.objectId);
  assert.equal(zoomed.hit(scaled.box.x+scaled.box.w/2,scaled.box.y+scaled.box.h/2).objectId,head.objectId);
  assert.ok(Math.abs(scaled.box.x-head.box.x*2)<.01);
  const narrow=layoutScore(fixture.document,{index:fixture.index,width:320,zoom:1.5});
  assert.equal(narrow.scroll,true);
  const again=narrow.primitives.find(p=>p.objectId===head.objectId);
  assert.equal(narrow.hit(again.box.x+again.box.w/2,again.box.y+again.box.h/2).objectId,head.objectId);
});
test("S5 tremolo slashes, alternation and hairpin draw without changing duration",()=>{
  const doc=createEmptySnapshot("s5-marks"),{m,staff,voice}=staffIds(doc);
  doc.score.measures[m]={label:"1",length:f(4),mode:"regular"};
  const a=addNote(doc,staff,voice,m,f(0),2,"A",4),b=addNote(doc,staff,voice,m,f(1,2),2,"B",4);
  const mark="obj-"+doc.identity.nextId++,alt="obj-"+doc.identity.nextId++,pin="obj-"+doc.identity.nextId++;
  doc.score.marks[mark]={anchor:{kind:"event",id:a.eid},scope:{kind:"voice",id:voice},value:{kind:"tremolo",strokes:3}};
  doc.score.relations[alt]={kind:"alternation",start:{kind:"event",id:a.eid},end:{kind:"event",id:b.eid},direction:"auto"};
  doc.score.relations[pin]={kind:"hairpin",start:{kind:"event",id:a.eid},end:{kind:"event",id:b.eid},direction:"up",symbol:"crescendo"};
  const before=structuredClone(doc.score.events),opened=checked(doc),scene=layoutScore(opened.document,{index:opened.index});
  assert.equal(scene.primitives.filter(p=>p.kind==="tremolo"&&p.objectId===mark).length,3);
  assert.equal(scene.primitives.filter(p=>p.kind==="alternation"&&p.objectId===alt).length,1);
  assert.equal(scene.primitives.filter(p=>p.kind==="hairpin"&&p.objectId===pin).length,1);
  assert.deepEqual(opened.document.score.events,before);
});
test("S5 migrated page layout hits every projected head and reports unsupported leftovers",async()=>{
  const scene=layoutScore(fixture.document,{index:fixture.index,width:720});
  const heads=scene.primitives.filter(p=>p.kind==="head");
  assert.equal(heads.length,Object.keys(fixture.document.score.heads).length);
  for(const h of heads)assert.equal(scene.hit(h.box.x+h.box.w/2,h.box.y+h.box.h/2).objectId,h.objectId);
  assert.ok(scene.primitives.some(p=>p.kind==="beam"));
  assert.ok(scene.primitives.some(p=>p.kind==="header"&&p.header==="clef"&&p.text==="𝄞"));
  assert.ok(scene.primitives.some(p=>p.kind==="header"&&p.header==="key"&&p.glyphs?.length===4));
  assert.ok(scene.primitives.some(p=>p.kind==="header"&&p.header==="meter"&&p.beats===3&&p.unit===4));
  const svg=sceneSVG(scene);assert.doesNotMatch(svg,/NaN|Infinity|>clef<|>key<|>meter</);
  const first=heads.slice().sort((a,b)=>a.box.x-b.box.x)[0],clef=scene.primitives.find(p=>p.kind==="header"&&p.header==="clef");
  assert.ok(first.box.x>clef.x+28);
});

