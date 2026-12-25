import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRenderComparison} from "./static/score-v3/adapters/render-comparison.js";
const schema=JSON.parse(readFileSync("docs/score-v3/document.schema.json","utf8"));
const fixture=()=>readFileSync("docs/score-v3/fixtures/old-autosave.json");
test("fixed 44-head benchmark renders both generations across all bars, with original-ID mapping",async()=>{
  const bytes=fixture(),copy=Buffer.from(bytes),r=await createRenderComparison(bytes,schema);
  assert.equal(r.status,"ready",r.message);
  assert.deepEqual(r.summary,{oldHeads:44,newHeads:44,matchingHeads:44,oldBeams:14,newBeams:14,oldSlurs:1,newSlurs:1,oldRhythmClaims:1,newRhythmClaims:1});
  assert.equal(r.measures,6);assert.deepEqual(r.issues,[]);assert.ok(r.migrationIssues.some(x=>x.code==="original-file-missing"));
  assert.equal(new Set(r.rows.map(n=>n.newId)).size,44);
  let a=0,b=0;
  for(let m=1;m<=r.measures;m++){
    const bar=r.renderMeasure(m);
    assert.equal(bar.beforeHeads,bar.rows.length);
    assert.equal(bar.afterHeads,bar.beforeHeads);
    for(const svg of [bar.before,bar.after]){
      assert.match(svg,/^<svg/);assert.doesNotMatch(svg,/role="button"|tabindex="0"|NaN|Infinity/);
    }
    a+=bar.beforeHeads;b+=bar.afterHeads;
  }
  assert.equal(a,44);assert.equal(b,44);
  assert.deepEqual(bytes,copy);
  assert.equal(r.document,undefined);assert.equal(r.editor,undefined);
  assert.throws(()=>r.renderMeasure(0));assert.throws(()=>r.renderMeasure(7));
});
test("whole authorized page preserves 215 rendered heads, reports unresolved grace semantics",async()=>{
  const bytes=readFileSync("omr/benchmark/bach-bwv1006-menuet1.result.json"),r=await createRenderComparison(bytes,schema);
  assert.equal(r.status,"ready",r.message);assert.equal(r.measures,34);
  assert.equal(r.summary.oldHeads,215);assert.equal(r.summary.newHeads,215);assert.equal(r.summary.matchingHeads,215);
  assert.equal(r.summary.oldBeams,r.summary.newBeams);assert.equal(r.summary.oldSlurs,r.summary.newSlurs);
  let total=0;
  for(let m=1;m<=r.measures;m++){
    const bar=r.renderMeasure(m);
    assert.equal(bar.beforeHeads,bar.afterHeads);
    assert.doesNotMatch(bar.before+bar.after,/NaN|Infinity/);
    total+=bar.afterHeads;
  }
  assert.equal(total,215);assert.ok(r.issues.some(x=>x.reason.includes("装饰音")));
});
test("explicit empty notation never regenerates links; zero-head draft stays empty",async()=>{
  const d=JSON.parse(fixture()).data;d.beamLinks=[];d.notationSlurs=[];
  const r=await createRenderComparison(JSON.stringify(d),schema);
  assert.equal(r.status,"ready",r.message);assert.equal(r.summary.newBeams,0);assert.equal(r.summary.newSlurs,0);
  const empty=await createRenderComparison(readFileSync("docs/score-v3/fixtures/empty.json"),schema);
  assert.equal(empty.status,"ready",empty.message);assert.equal(empty.renderMeasure(1).afterHeads,0);
});
test("duration conflict is visible rather than silently labeled as identical",async()=>{
  const d=JSON.parse(fixture()).data;d.events[0].durationFraction="1/3";
  const r=await createRenderComparison(JSON.stringify(d),schema);
  assert.equal(r.status,"ready",r.message);assert.ok(r.rows[0].fields.includes("时值"));assert.ok(r.summary.matchingHeads<44);
});
test("unknown, malformed and invalid source block render access",async()=>{
  for(const name of ["unknown-version.json","damaged.json"]){
    const r=await createRenderComparison(readFileSync("docs/score-v3/fixtures/"+name),schema);
    assert.equal(r.status,"blocked");assert.equal(r.renderMeasure,undefined);
  }
});
