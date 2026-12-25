import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {inspectImport,migrateLegacy,projectLegacyReadOnly} from "./static/score-v3/adapters/legacy-migration.js";
import {openSnapshot} from "./static/score-v3/domain/document.js";
const schema=JSON.parse(readFileSync("docs/score-v3/document.schema.json","utf8"));
const raw=(name)=>readFileSync("docs/score-v3/fixtures/"+name);
const full=()=>readFileSync("omr/benchmark/bach-bwv1006-menuet1.result.json");
test("inspect known legacy, candidate, future version, malformed and exchange files without guessing",()=>{
  assert.equal(inspectImport(raw("old-v2.json")).kind,"v2");
  assert.equal(inspectImport(raw("old-autosave.json")).kind,"autosave");
  assert.equal(inspectImport(full()).kind,"candidate");
  assert.equal(inspectImport(raw("damaged.json")).kind,"damaged");
  assert.equal(inspectImport(raw("unknown-version.json")).kind,"unknown");
  assert.equal(inspectImport('{"schemaVersion":3,"score":{}}').kind,"v3");
  assert.equal(inspectImport('{"events":[]}').kind,"unknown");
  assert.equal(inspectImport('<?xml version="1.0"?><score-partwise/>').kind,"musicxml");
  assert.equal(inspectImport(new Uint8Array([80,75,3,4])).kind,"zip");
});
test("whole Bach page: every candidate head maps, including duplicate; source archive byte-identical",async()=>{
  const bytes=full(),source=JSON.parse(bytes),r=await migrateLegacy(bytes,schema);
  assert.equal(r.status,"ready",JSON.stringify(r.diagnostics));
  assert.equal(r.report.notes.length,215);assert.equal(Object.keys(r.document.score.heads).length,215);
  assert.equal(r.document.score.measureOrder.length,34);
  assert.deepEqual(r.report.notes.filter(n=>n.measure===18).length,source.events.filter(n=>n.measure===18).length);
  const view=projectLegacyReadOnly(r.document,r.report);
  assert.equal(view.events.length,215);
  const select=x=>[x.measure,x.staff,String(x.voice),x.midi,x.onset,x.duration];
  assert.deepEqual(view.events.map(select),source.events.map(select));
  assert.deepEqual(Buffer.from(r.assets.get(r.report.sourceAsset)),bytes);
  const reopened=openSnapshot(JSON.parse(JSON.stringify(r.document)),schema);
  assert.deepEqual(reopened.diagnostics,[]);
  const again=await migrateLegacy(bytes,schema);
  assert.deepEqual(again.document,r.document);
  assert.deepEqual(again.report,r.report);
});
test("V2 user intent: explicit links, confirmation scope, notes and original archive",async()=>{
  const bytes=raw("old-autosave.json"),source=JSON.parse(bytes).data,r=await migrateLegacy(bytes,schema);
  assert.equal(r.status,"ready",JSON.stringify(r.diagnostics));assert.equal(r.report.counts.mappedHeads,44);
  assert.equal(r.report.relations.filter(x=>x.kind==="beam"&&x.id).length,source.beamLinks.length);
  assert.equal(r.report.relations.filter(x=>x.kind==="slur"&&x.id).length,source.notationSlurs.length);
  assert.deepEqual(r.document.review.confirmations.map(x=>x.scope),["rhythm"]);
  const a=Object.values(r.document.practice.annotations);
  assert.ok(a.some(x=>x.payload.value?.text==="测试注释（非个人数据）"));
  assert.ok(a.some(x=>x.payload.value==="测试小节笔记"));
  assert.equal(r.document.evidence.runs[Object.keys(r.document.evidence.runs)[0]].rawAsset,null);
  assert.ok(Object.values(r.document.assets).some(x=>x.kind==="preview"));
  assert.ok(!Object.values(r.document.assets).some(x=>x.kind==="original"&&x.availability==="available"));
  assert.deepEqual(Buffer.from(r.assets.get(r.report.sourceAsset)),bytes);
  const d=JSON.parse(bytes).data;d.beamLinks=[];d.notationSlurs=[];
  const empty=await migrateLegacy(JSON.stringify(d),schema);
  assert.equal(empty.status,"ready");
  assert.equal(Object.values(empty.document.score.relations).filter(x=>["beam","slur"].includes(x.kind)).length,0);
  assert.equal(empty.report.relationSource.beamLinks,"explicit");
});
test("preserve timing conflict, duplicate IDs and malformed event without upgrading confirmation",async()=>{
  const d=JSON.parse(raw("old-v2.json"));
  const a=d.events[0];a.onsetFraction="1/3";
  d.events[1].noteId=a.noteId;d.events.push({...d.events[2],measure:0});
  d.performanceRanges=[{id:"r0",type:"phrase",start:a.noteId,end:d.events[3].noteId}];
  d.practiceSessions=[{id:"p-old",frames:[{noteId:a.noteId,cents:9}],summary:{}}];
  d.beamLinks.push({start:a.noteId,end:d.events[3].noteId,levels:2});
  const bytes=JSON.stringify(d),r=await migrateLegacy(bytes,schema);
  assert.equal(r.status,"ready",JSON.stringify(r.diagnostics));
  assert.equal(r.report.counts.isolatedHeads,1);assert.equal(r.report.counts.mappedHeads,44);
  assert.ok(r.report.issues.some(x=>x.code==="timing-conflict"));
  assert.ok(r.report.issues.some(x=>x.code==="duplicate-note-id"));
  assert.ok(r.report.relations.some(x=>x.pending));
  assert.equal(r.document.review.confirmations.length,0);
  assert.ok(Object.values(r.document.practice.annotations).some(x=>x.payload.kind==="legacy-range"&&x.state==="detached"));
  assert.deepEqual(r.document.practice.sessions[0].legacy,d.practiceSessions[0]);
  assert.equal(r.document.practice.sessions[0].linkedToV3,false);
  assert.equal(new TextDecoder().decode(r.assets.get(r.report.sourceAsset)),bytes);
});
test("missing original, empty draft and future format remain recoverable and read-only",async()=>{
  const r=await migrateLegacy(raw("empty.json"),schema);
  assert.equal(r.status,"ready");assert.equal(r.document.score.measureOrder.length,1);
  assert.equal(r.report.counts.sourceHeads,0);assert.equal(Object.keys(r.document.score.events).length,0);
  assert.equal((await migrateLegacy(raw("unknown-version.json"),schema)).status,"readonly");
  assert.equal((await migrateLegacy(raw("damaged.json"),schema)).status,"readonly");
  const d=JSON.parse(raw("old-v2.json"));delete d.preview;
  const missing=await migrateLegacy(JSON.stringify(d),schema);
  assert.equal(missing.status,"ready");assert.ok(Object.values(missing.document.assets).some(x=>x.kind==="original"&&x.availability==="missing"));
});
test("portable package restores exact legacy bytes, independent snapshot and missing original report",async()=>{
  const {exportProjectPackage,restoreProjectPackage}=await import("./static/score-v3/adapters/project-package.js");
  const source=raw("old-autosave.json"),r=await migrateLegacy(source,schema);
  const pkg=await exportProjectPackage(r.document,r.assets,schema);
  assert.equal(inspectImport(pkg).kind,"package");
  const restored=await restoreProjectPackage(pkg,schema);
  assert.equal(restored.status,"ready",JSON.stringify(restored.diagnostics));
  assert.deepEqual(restored.document,r.document);
  assert.deepEqual(restored.report,r.report);
  assert.deepEqual(Buffer.from(restored.assets.get(restored.report.sourceAsset)),source);
  assert.ok(restored.missing.some(a=>a.kind==="original"));
  assert.deepEqual(projectLegacyReadOnly(restored.document,restored.report),projectLegacyReadOnly(r.document,r.report));
  const p=JSON.parse(new TextDecoder().decode(pkg));
  const a=p.attachments.find(a=>a.id===r.report.sourceAsset);
  a.base64=(a.base64[0]==="A"?"B":"A")+a.base64.slice(1);
  const corrupt=await restoreProjectPackage(new TextEncoder().encode(JSON.stringify(p)),schema);
  assert.equal(corrupt.status,"blocked");
  assert.match(corrupt.diagnostics[0].message,/hash mismatch/);
  const missing=JSON.parse(new TextDecoder().decode(pkg));missing.attachments.pop();
  assert.equal((await restoreProjectPackage(new TextEncoder().encode(JSON.stringify(missing)),schema)).status,"blocked");
  const changed=JSON.parse(new TextDecoder().decode(pkg));changed.document.revision=1;
  assert.equal((await restoreProjectPackage(new TextEncoder().encode(JSON.stringify(changed)),schema)).status,"blocked");
  const partial=new Map(r.assets);partial.delete(r.report.sourceAsset);
  await assert.rejects(exportProjectPackage(r.document,partial,schema),/Missing/);
});
test("corrected Bach fixture migrates all 214 verified notes with independent reference match",async()=>{
  const {ScoreEditor}=await import("./static/score-editor.js");
  const {execFileSync}=await import("node:child_process");
  // Reuse the already-authorized benchmark's established correction, not a new score.
  const editor=new ScoreEditor(JSON.parse(full()));
  const bar=editor.bar(18);
  editor.update(bar.find(n=>n.midi===73)._id,{duration:1.5},{shiftFollowing:true});
  editor.remove(editor.bar(18).filter(n=>n.midi===68).at(-1)._id);
  const corrected=editor.export();
  const r=await migrateLegacy(JSON.stringify(corrected),schema);
  assert.equal(r.status,"ready",JSON.stringify(r.diagnostics));
  const view=projectLegacyReadOnly(r.document,r.report);
  assert.equal(view.events.length,214);
  const metrics=JSON.parse(execFileSync("python3",["-c",`import sys,json
sys.path.insert(0,"omr/benchmark")
from evaluate_bach_menuet import ground_truth, model_events, metrics, ROOT, BASE
ref=ground_truth((ROOT/(BASE+".ly")).read_text())
print(json.dumps(metrics(ref,model_events(json.load(sys.stdin)))))`],{input:JSON.stringify(view),encoding:"utf8"}));
  assert.equal(metrics.exact_pitch_onset_duration.matched,214);
  assert.equal(metrics.exact_pitch_onset_duration.f1,1);
  assert.throws(()=>new ScoreEditor(view),/版本/);
});
test("explicit chord preserves head identities, independent voices do not merge",async()=>{
  const d=JSON.parse(raw("old-v2.json"));
  const a=d.events.find(n=>d.events.some(b=>b!==n&&b.measure===n.measure&&b.onset===n.onset&&b.duration===n.duration&&b.voice!==n.voice&&b.midi!==n.midi));
  const b=d.events.find(n=>n!==a&&n.measure===a.measure&&n.onset===a.onset&&n.duration===a.duration&&n.voice!==a.voice&&n.midi!==a.midi);
  const r=await migrateLegacy(JSON.stringify(d),schema);
  const row=(r,id)=>r.report.notes.find(x=>x.noteId===id);
  assert.notEqual(row(r,a.noteId).event,row(r,b.noteId).event);
  // Same existing simultaneous heads, explicit structural grouping across display staves.
  const pair={...d,events:[{...a,chordId:"c0",stemDirection:"auto"},{...b,chordId:"c0",voice:a.voice,staff:2,stemDirection:"auto"}],
    staves:2,beamLinks:[],notationSlurs:[],reviewedMeasures:[],performanceRanges:[],measureNotes:{}};
  const grouped=await migrateLegacy(JSON.stringify(pair),schema);
  assert.equal(grouped.status,"ready",JSON.stringify(grouped.diagnostics));
  assert.equal(row(grouped,a.noteId).event,row(grouped,b.noteId).event);
  assert.notEqual(row(grouped,a.noteId).head,row(grouped,b.noteId).head);
  assert.equal(projectLegacyReadOnly(grouped.document,grouped.report).events[1].staff,2);
  pair.events[1].midi=a.midi; // malformed duplicate/explicit group conflict
  const ambiguous=await migrateLegacy(JSON.stringify(pair),schema);
  assert.equal(ambiguous.status,"ready");
  assert.notEqual(row(ambiguous,a.noteId).event,row(ambiguous,b.noteId).event);
  assert.ok(ambiguous.report.issues.some(x=>x.code==="ambiguous-chord"));
});
test("tie requires both unique flags and existing exact contiguous pitches",async()=>{
  const d=JSON.parse(raw("old-v2.json"));
  const a=d.events.find(n=>d.events.some(b=>b!==n&&b.measure===n.measure&&b.voice===n.voice&&b.midi===n.midi&&Math.abs(n.onset+n.duration-b.onset)<1e-9));
  const b=d.events.find(n=>n!==a&&n.measure===a.measure&&n.voice===a.voice&&n.midi===a.midi&&Math.abs(a.onset+a.duration-n.onset)<1e-9);
  a.tieOpen=true;b.tieClose=true;
  const r=await migrateLegacy(JSON.stringify(d),schema);
  assert.equal(r.status,"ready");
  assert.equal(Object.values(r.document.score.relations).filter(x=>x.kind==="tie").length,1);
  b.tieClose=false;
  const isolated=await migrateLegacy(JSON.stringify(d),schema);
  assert.equal(isolated.status,"ready");
  assert.equal(Object.values(isolated.document.score.relations).filter(x=>x.kind==="tie").length,0);
  assert.ok(isolated.report.relations.some(x=>x.kind==="tie"&&x.pending));
});
test("backup opens in another process with no original file dependency and preserves BOM bytes",async()=>{
  const {exportProjectPackage}=await import("./static/score-v3/adapters/project-package.js");
  const {mkdtempSync,writeFileSync,rmSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {join,resolve}=await import("node:path");
  const {pathToFileURL}=await import("node:url");
  const {execFileSync}=await import("node:child_process");
  const {createHash}=await import("node:crypto");
  const bytes=Buffer.concat([Buffer.from([239,187,191]),raw("old-v2.json")]);
  const r=await migrateLegacy(bytes,schema);assert.equal(r.status,"ready");
  const dir=mkdtempSync(join(tmpdir(),"xianjian-v3-backup-"));
  try{
    const file=join(dir,"backup.json");
    writeFileSync(file,await exportProjectPackage(r.document,r.assets,schema));
    const module=pathToFileURL(resolve("static/score-v3/adapters/project-package.js")).href;
    const trustedSchema=resolve("docs/score-v3/document.schema.json");
    const result=JSON.parse(execFileSync(process.execPath,["--input-type=module","-e",`
      import {readFileSync} from 'node:fs';
      import {createHash} from 'node:crypto';
      import {restoreProjectPackage} from ${JSON.stringify(module)};
      const schema=JSON.parse(readFileSync(${JSON.stringify(trustedSchema)},"utf8"));
      const restored=await restoreProjectPackage(readFileSync(process.argv[1]),schema);
      if(restored.status!=="ready")throw Error(JSON.stringify(restored.diagnostics));
      console.log(JSON.stringify({heads:Object.keys(restored.document.score.heads).length,sha256:createHash("sha256").update(restored.assets.get(restored.report.sourceAsset)).digest("hex")}));
    `,file],{encoding:"utf8",cwd:dir}));
    assert.deepEqual(result,{heads:44,sha256:createHash("sha256").update(bytes).digest("hex")});
  }finally{rmSync(dir,{recursive:true,force:true});}
});
