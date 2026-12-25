import {createEmptySnapshot} from "../domain/document.js";
import {inspectMeasure} from "../indexes/measure-inspection.js";
import {migrateLegacy,projectLegacyReadOnly} from "../adapters/legacy-migration.js";
import {digest} from "../adapters/project-package.js";
import {openTestRepository} from "./repository.js";
import {openEditSession} from "../commands/session.js";
import {layoutScore} from "../layout/index.js";
import {openIndexedDb} from "./indexed-db.js";
const $=id=>document.getElementById(id);
const assert=(condition,message)=>{if(!condition)throw Error(message);};
function mark(message){
  const li=document.createElement("li");li.textContent=message;$("checks").append(li);
}
function removeTestDatabase(name){
  return new Promise((resolve,reject)=>{
    const r=indexedDB.deleteDatabase(name);
    r.onsuccess=()=>resolve();r.onerror=()=>reject(r.error);
    r.onblocked=()=>reject(Error("Test database cleanup blocked: "+name));
  });
}
async function run(){
  const names=[],connections=[];
  const name=()=>{const n="xianjian.score.v3.test."+crypto.randomUUID();names.push(n);return n;};
  const connect=async(n,schema)=>{const r=await openTestRepository(n,schema);connections.push(r);return r;};
  let passed=false;
  try{
    const [schemaResponse,fixtureResponse]=await Promise.all([fetch("/score-v3/schema.json",{cache:"no-store"}),fetch("/score-v3/test-fixture.json",{cache:"no-store"})]);
    assert(schemaResponse.ok&&fixtureResponse.ok,"Test schema or fixture missing");
    const schema=await schemaResponse.json(),bytes=new Uint8Array(await fixtureResponse.arrayBuffer()),sourceHash=await digest(bytes);
    const migrated=await migrateLegacy(bytes,schema);
    assert(migrated.status==="ready"&&migrated.report.counts.mappedHeads===44,"Migration fixture did not validate");
    mark("固定迁移样本：44 个符头。");
    const primary=name(),a=await connect(primary,schema),id=migrated.document.id;
    const staged=await a.stageSnapshot(migrated.document,migrated.assets,{commandId:"fixture-import"});
    assert(staged.status==="staged",staged.message??"Stage failed");
    assert((await a.openLatest(id)).status==="missing","Stage leaked a visible head");
    a.close();
    const b=await connect(primary,schema);
    const published=await b.publishStage(id,"fixture-import");
    assert(published.status==="committed",published.message??"Publish failed");
    const current=await b.openLatest(id);
    assert(current.status==="ready"&&await digest(current.assets.get(current.report.sourceAsset))===sourceHash,"Source readback mismatch");
    mark("关闭连接、重开、提交及原始文件 SHA-256 校验成功。");
    assert((await b.publishStage(id,"fixture-import")).status==="already-committed","Duplicate command not idempotent");
    assert((await b.stageSnapshot(migrated.document,new Map(),{commandId:"duplicate"})).status==="already-present","Duplicate import not idempotent");
    mark("重复导入与重复命令未生成新版本。");
    const c=await connect(primary,schema);
    const revise=label=>{
      const d=JSON.parse(JSON.stringify(current.document));d.revision++;
      d.score.measures[d.score.measureOrder[0]].label=label;return d;
    };
    const opt=commandId=>({expectedRevision:current.revision,expectedDigest:current.digest,commandId});
    const stages=await Promise.all([b.stageSnapshot(revise("测试 A"),new Map(),opt("edit-A")),c.stageSnapshot(revise("测试 B"),new Map(),opt("edit-B"))]);
    assert(stages.every(x=>x.status==="staged"),"Race staging failed");
    const commits=await Promise.all([b.publishStage(id,"edit-A"),c.publishStage(id,"edit-B")]);
    assert(commits.filter(x=>x.status==="committed").length===1&&commits.filter(x=>x.status==="conflict").length===1,"Race did not serialize correctly");
    assert((await b.listStages()).length===1,"Losing staged draft not retained");
    const latest=await b.openLatest(id);
    assert(latest.status==="ready"&&latest.revision===1,"Incorrect latest revision");
    assert((await b.loadRevision(id,0)).status==="ready","Original revision lost");
    mark("两个真实 IndexedDB 连接争用：仅一个提交成功，另一暂存保留。");
    // Force a real native transaction abort, after an actual add request.
    const native=await openIndexedDb(primary);connections.push(native);
    try{
      await native.run(["stages"],"readwrite",async tx=>{
        await tx.add("stages",["probe","abort"],{probe:true});
        throw Error("intentional-abort");
      });
      throw Error("Transaction unexpectedly committed");
    }catch(e){assert(e.message==="intentional-abort","Unexpected abort error: "+e.message);}
    assert(await native.run(["stages"],"readonly",tx=>tx.get("stages",["probe","abort"]))===undefined,"Aborted request persisted");
    native.close();
    mark("原生事务在写请求后中止，未留下半提交。");
    const packageBytes=await b.exportLatest(id),restored=await connect(name(),schema);
    const imported=await restored.importPackage(packageBytes,{commandId:"restore"});
    assert(imported.status==="staged",imported.message??"Restore stage failed");
    assert((await restored.publishStage(id,"restore")).status==="committed","Restore publish failed");
    const recovered=await restored.openLatest(id);
    assert(recovered.status==="ready"&&recovered.revision===latest.revision&&recovered.digest===latest.digest&&await digest(recovered.assets.get(recovered.report.sourceAsset))===sourceHash,"Package restore mismatch");
    mark("在全新数据库恢复备份，快照及源文件摘要一致。");
    // Test the production-shaped S3 transaction seam against actual IDB,
    // using a separate test-only connection and existing fixture values.
    const historyName=name(),h1=await connect(historyName,schema);
    assert((await h1.stageSnapshot(migrated.document,migrated.assets,{commandId:"history-seed"})).status==="staged","History seed stage failed");
    assert((await h1.publishStage(id,"history-seed")).status==="committed","History seed publish failed");
    const original=await h1.openLatest(id),session=await openEditSession(h1,schema,id);
    const headId=Object.keys(original.document.score.heads)[0],head=original.document.score.heads[headId];
    const intent={commandId:"native-edit",expectedRevision:original.revision,expectedDigest:original.digest,
      command:{kind:"changePitch",headId,pitch:{step:head.step,octave:head.octave,alter:head.alter===0?1:0}}};
    assert((await session.prepare(intent)).status==="prepared","History preparation failed");
    const saved=await session.commit(intent.commandId);
    assert(saved.status==="committed"&&saved.receipt.journalDigest,"History commit failed");
    h1.close();
    const h2=await connect(historyName,schema),s2=await openEditSession(h2,schema,id),edited=await h2.openLatest(id);
    assert(s2.historyInfo().undo===1&&s2.historyInfo().selection===headId,"History not reconstructed");
    assert((await s2.commit(intent.commandId)).status==="already-committed","History receipt not recovered");
    const undo={commandId:"native-undo",expectedRevision:edited.revision,expectedDigest:edited.digest};
    assert((await s2.undo(undo)).status==="committed","Reopened undo failed");
    const undone=await h2.openLatest(id);
    assert(JSON.stringify(undone.document.score)===JSON.stringify(original.document.score),"Undo did not restore score");
    h2.close();
    const h3=await connect(historyName,schema),s3=await openEditSession(h3,schema,id);
    assert(s3.historyInfo().redo===1,"Redo branch not recovered");
    assert((await s3.redo({commandId:"native-redo",expectedRevision:undone.revision,expectedDigest:undone.digest})).status==="committed","Reopened redo failed");
    const redone=await h3.openLatest(id);
    assert(JSON.stringify(redone.document.score)===JSON.stringify(edited.document.score)&&
      JSON.stringify(redone.document.practice)===JSON.stringify(original.document.practice)&&
      await digest(redone.assets.get(redone.report.sourceAsset))===sourceHash,"Redo or source equality failed");
    mark("真实 IndexedDB 编辑日志：两次关连接重开、原命令回执、撤销及重做、原谱摘要一致。");
    // A separate full-page benchmark, never a user's live score or database.
    const fullResponse=await fetch("/score-v3/full-test-fixture.json",{cache:"no-store"});
    assert(fullResponse.ok,"Full-page fixture missing");
    const fullBytes=new Uint8Array(await fullResponse.arrayBuffer()),full=await migrateLegacy(fullBytes,schema);
    assert(full.status==="ready","Full-page migration failed");
    const fullId=full.document.id,fullRepo=await connect(name(),schema);
    assert((await fullRepo.stageSnapshot(full.document,full.assets,{commandId:"full-seed"})).status==="staged","Full-page seed failed");
    assert((await fullRepo.publishStage(fullId,"full-seed")).status==="committed","Full-page seed commit failed");
    const initial=await fullRepo.openLatest(fullId),edit=await openEditSession(fullRepo,schema,fullId);
    const projection=projectLegacyReadOnly(initial.document,initial.report),bar=projection.events.filter(n=>n.measure===18);
    assert(projection.events.length===215&&bar.length===7,"Full-page original count mismatch");
    const req=(commandId,current)=>({commandId,expectedRevision:current.revision,expectedDigest:current.digest});
    const target=bar.find(n=>n.midi===73),duplicate=bar.filter(n=>n.midi===68).pop();
    for(const [commandId,command] of [
      ["full-duration",{kind:"changeDuration",eventId:target.eventId,duration:{kind:"written",base:{num:"1",den:"1"},dots:1},dependencyPolicy:"preserve",shiftFollowing:true}],
      ["full-confirmed-duplicate",{kind:"deleteHead",headId:duplicate.headId}]
    ]){
      const p=await edit.prepare({...req(commandId,await fullRepo.openLatest(fullId)),command});
      assert(p.status==="prepared",p.message??"Full-page prepare failed");
      assert((await edit.commit(commandId)).status==="committed","Full-page commit failed");
    }
    const corrected=await fullRepo.openLatest(fullId);
    const rows=projectLegacyReadOnly(corrected.document,corrected.report).events.map(n=>JSON.stringify([n.measure,n.onsetFraction,n.midi,n.durationFraction,!!n.grace])).sort();
    const referenceHash="8ff1d3d12ef3f149cac6029fcc1f0b6e646ee98566cd523c12e0be86a6a4c623";
    assert(rows.length===214&&await digest(new TextEncoder().encode(JSON.stringify(rows)))===referenceHash,"Full-page independent reference mismatch");
    const destName=name(),dest=await connect(destName,schema),archive=await fullRepo.exportHistory(fullId);
    const importedHistory=await dest.importHistory(archive);
    assert(importedHistory.status==="restored",importedHistory.message??"Full archive restore failed");
    assert((await dest.openLatest(fullId)).digest===corrected.digest,"Full archive head mismatch");
    let history=await openEditSession(dest,schema,fullId);
    assert(history.historyInfo().undo===2,"Full archive history missing");
    for(const commandId of ["full-undo-delete","full-undo-duration"]){
      assert((await history.undo(req(commandId,await dest.openLatest(fullId)))).status==="committed","Full archive undo failed");
    }
    const canon=value=>JSON.stringify(value,(_,v)=>v&&typeof v==="object"&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
    const originalRestored=await dest.openLatest(fullId);
    assert(canon(originalRestored.document.score)===canon(initial.document.score)&&canon(originalRestored.document.review)===canon(initial.document.review),"Full archive rollback mismatch");
    dest.close();
    const destReopened=await connect(destName,schema);
    history=await openEditSession(destReopened,schema,fullId);
    for(const commandId of ["full-redo-duration","full-redo-delete"]){
      assert((await history.redo(req(commandId,await destReopened.openLatest(fullId)))).status==="committed","Full archive redo failed");
    }
    const fullFinal=await destReopened.openLatest(fullId);
    assert(canon(fullFinal.document.score)===canon(corrected.document.score)&&canon(fullFinal.document.review)===canon(corrected.document.review)&&
      canon(fullFinal.document.evidence)===canon(initial.document.evidence)&&await digest(fullFinal.assets.get(fullFinal.report.sourceAsset))===await digest(fullBytes),"Full archive final mismatch");
    mark("整页 215 → 214 符头；独立参考摘要一致；全历史新库恢复、撤销、关连接重开重做及原谱证据一致。");
    // S4 uses an independent empty draft: no inferred notes or user data.
    const s4Name=name(),s4Repo=await connect(s4Name,schema),blank=createEmptySnapshot("s4-native-"+crypto.randomUUID()),sid=blank.id;
    assert((await s4Repo.stageSnapshot(blank,new Map(),{commandId:"s4-seed"})).status==="staged","S4 seed failed");
    assert((await s4Repo.publishStage(sid,"s4-seed")).status==="committed","S4 seed commit failed");
    const s4=await openEditSession(s4Repo,schema,sid),measure=blank.score.measureOrder[0],staffId=Object.keys(blank.score.staves)[0],voiceId=Object.keys(blank.score.voices)[0];
    const testFraction=(n,d=1)=>({num:String(n),den:String(d)}),exact=n=>({kind:"exact",value:testFraction(n)});
    let n=0;
    const transact=async command=>{
      const commandId="s4-edit-"+(++n),p=await s4.prepare({...req(commandId,await s4Repo.openLatest(sid)),command});
      assert(p.status==="prepared",p.message??"S4 prepare failed");
      assert((await s4.commit(commandId)).status==="committed","S4 commit failed");return p;
    };
    await transact({kind:"setMeasure",measureId:measure,label:"1",length:testFraction(4),mode:"regular"});
    const unknown=inspectMeasure(await s4Repo.openLatest(sid),measure);
    assert(unknown.voices[0].events.length===0&&unknown.voices[0].gaps.length===1,"S4 unknown gap not distinct");
    const r=await transact({kind:"addMeasureRest",measureId:measure,staffId,voiceId}),restId=r.changes[0].id;
    assert(inspectMeasure(await s4Repo.openLatest(sid),measure).voices[0].events[0].wholeMeasure,"S4 measure rest missing");
    await transact({kind:"resizeMeasureRest",eventId:restId,duration:exact(2)});
    const cut=await transact({kind:"splitMeasure",measureId:measure,cut:testFraction(2),rightLabel:"2",leftMode:"irregular",rightMode:"irregular"});
    const right=cut.changes.find(c=>c.kind==="measure"&&c.before===null).id;
    assert((await s4Repo.openLatest(sid)).document.score.measureOrder.length===2,"S4 split missing");
    await transact({kind:"mergeMeasures",firstId:measure,secondId:right,mode:"regular"});
    const s4Merged=await s4Repo.openLatest(sid);
    assert(s4Merged.document.score.measureOrder.length===1&&s4Merged.index.durationOf(restId).num==="2","S4 merge timing changed");
    s4Repo.close();
    const s4Reopened=await connect(s4Name,schema),s4History=await openEditSession(s4Reopened,schema,sid);
    assert((await s4History.undo(req("s4-native-undo",await s4Reopened.openLatest(sid)))).status==="committed","S4 reopen undo failed");
    assert((await s4Reopened.openLatest(sid)).document.score.measureOrder[1]===right,"S4 undo did not restore measure ID");
    assert((await s4History.redo(req("s4-native-redo",await s4Reopened.openLatest(sid)))).status==="committed","S4 reopen redo failed");
    assert(canon((await s4Reopened.openLatest(sid)).document.score)===canon(s4Merged.document.score),"S4 redo score mismatch");
    const afterReopen=async command=>{
      const commandId="s4-reopened-"+(++n),p=await s4History.prepare({...req(commandId,await s4Reopened.openLatest(sid)),command});
      assert(p.status==="prepared",p.message??"S4 reopened prepare failed");
      assert((await s4History.commit(commandId)).status==="committed","S4 reopened commit failed");return p;
    };
    await afterReopen({kind:"setHeader",measureId:measure,staffId,value:{kind:"clef",sign:"G",line:2,octaves:0},range:"untilNext"});
    const movedVoice=await afterReopen({kind:"splitVoice",eventIds:[restId],label:"2"});
    const newVoice=movedVoice.changes.find(c=>c.kind==="voice").id;
    await afterReopen({kind:"mergeVoice",sourceVoiceId:newVoice,targetVoiceId:voiceId});
    const makeMeasure=async(afterId,label)=>{
      const p=await afterReopen({kind:"insertMeasure",afterId,label,length:testFraction(4),mode:"regular"});
      return p.changes.find(c=>c.kind==="measure"&&c.before===null).id;
    };
    const second=await makeMeasure(measure,"2"),third=await makeMeasure(second,"3");
    for(const m of [second,third])await afterReopen({kind:"addMeasureRest",measureId:m,staffId,voiceId});
    const grouping=await afterReopen({kind:"groupMeasureRests",measureIds:[second,third],voiceId});
    const grouped=await s4Reopened.openLatest(sid),group=inspectMeasure(grouped,third).multiRestGroups[0];
    assert(group.count===2&&!group.isDisplayStart&&grouped.document.score.measureOrder.length===3,"S4 multi-measure display group mismatch");
    await afterReopen({kind:"ungroupMeasureRests",relationId:grouping.changes[0].id});
    assert((await s4Reopened.openLatest(sid)).document.score.measureOrder.length===3,"S4 ungroup removed actual measure");
    mark("S4 空稿与未知空白、全小节休止、小节拆合、关连接重开撤销重做、谱号、声部及多小节休止分组通过。");
    const s5Name=name(),s5Repo=await connect(s5Name,schema),s5Blank=createEmptySnapshot("s5-native-"+crypto.randomUUID()),s5id=s5Blank.id;
    assert((await s5Repo.stageSnapshot(s5Blank,new Map(),{commandId:"s5-seed"})).status==="staged","S5 seed failed");
    assert((await s5Repo.publishStage(s5id,"s5-seed")).status==="committed","S5 seed commit failed");
    const s5=await openEditSession(s5Repo,schema,s5id),s5m=s5Blank.score.measureOrder[0],s5staff=Object.keys(s5Blank.score.staves)[0],s5voice=Object.keys(s5Blank.score.voices)[0];
    const s5req=async commandId=>({commandId,expectedRevision:(await s5Repo.openLatest(s5id)).revision,expectedDigest:(await s5Repo.openLatest(s5id)).digest});
    const s5edit=async command=>{
      const request={...await s5req("s5-"+(++n)),command};
      const p=await s5.prepare(request);assert(p.status==="prepared",p.message??"S5 prepare failed");
      assert((await s5.commit(request.commandId)).status==="committed","S5 commit failed");return p;
    };
    await s5edit({kind:"setMeasure",measureId:s5m,label:"1",length:testFraction(4),mode:"regular"});
    const eighth={kind:"written",base:testFraction(1,2),dots:0};
    const n1=await s5edit({kind:"addEvent",eventKind:"noteGroup",measureId:s5m,staffId:s5staff,voiceId:s5voice,offset:testFraction(0),duration:eighth,pitches:[{step:"A",octave:4,alter:0}]});
    const n2=await s5edit({kind:"addEvent",eventKind:"noteGroup",measureId:s5m,staffId:s5staff,voiceId:s5voice,offset:testFraction(1,2),duration:eighth,pitches:[{step:"B",octave:4,alter:0}]});
    const e1=n1.changes.find(c=>c.kind==="event").id,e2=n2.changes.find(c=>c.kind==="event").id;
    const beamed=await s5edit({kind:"setBeam",relationId:null,members:[e1,e2],levels:[1],hooks:[],fan:"none",mixed:false});
    const beamId=beamed.changes.find(c=>c.kind==="relation").id;
    const laid=await s5Repo.openLatest(s5id),scene=layoutScore(laid.document,{index:laid.index});
    const noteHead=scene.primitives.find(p=>p.kind==="head");
    assert(noteHead&&scene.hit(noteHead.box.x+noteHead.box.w/2,noteHead.box.y+noteHead.box.h/2).objectId===noteHead.objectId,"S5 layout hit missed a head");
    assert(scene.primitives.some(p=>p.kind==="beam"&&p.objectId===beamId),"S5 beam missing from layout");
    s5Repo.close();
    const s5Reopened=await connect(s5Name,schema),s5History=await openEditSession(s5Reopened,schema,s5id);
    assert((await s5History.undo(await (async()=>{const cur=await s5Reopened.openLatest(s5id);return {commandId:"s5-native-undo",expectedRevision:cur.revision,expectedDigest:cur.digest};})())).status==="committed","S5 reopen undo failed");
    assert((await s5Reopened.openLatest(s5id)).document.score.relations[beamId]===undefined,"S5 undo did not remove beam");
    assert((await s5History.redo(await (async()=>{const cur=await s5Reopened.openLatest(s5id);return {commandId:"s5-native-redo",expectedRevision:cur.revision,expectedDigest:cur.digest};})())).status==="committed","S5 reopen redo failed");
    assert((await s5Reopened.openLatest(s5id)).document.score.relations[beamId].kind==="beam","S5 redo did not restore beam");
    mark("S5 空稿录入、符梁、只读排版命中、关连接重开撤销重做通过。");
    passed=true;
  }finally{
    for(const c of connections)c.close();
    if(passed){
      for(const n of names)await removeTestDatabase(n);
      mark("本次临时测试数据库已清理。");
    }else if(names.length)mark("失败诊断保留的测试库："+names.join("；"));
  }
}
$("run").onclick=async()=>{
  $("run").disabled=true;$("content").hidden=false;$("checks").replaceChildren();$("status").textContent="正在测试…";
  try{await run();$("status").textContent="真机存储检查全部通过（尚不包含真实磁盘配额、断电及完整界面验收）。";}
  catch(e){$("status").textContent="验收失败："+String(e?.message??e);}
  finally{$("run").disabled=false;}
};
