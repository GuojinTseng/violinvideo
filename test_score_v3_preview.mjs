import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {readPreview,readLegacy,previewBar,LEGACY_KEY} from "./static/score-v3/preview-data.js";
import {ScoreEditor} from "./static/score-editor.js";
const fixture=name=>readFileSync("docs/score-v3/fixtures/"+name,"utf8");
const benchmark=name=>readFileSync("omr/benchmark/"+name+".result.json","utf8");

test("fixture and benchmark hashes remain unchanged",()=>{
  const lines=readFileSync("docs/score-v3/fixtures/manifest.sha256","utf8").trim().split("\n");
  for(const line of lines){
    const [expected,path]=line.split("  ");
    assert.equal(createHash("sha256").update(readFileSync(path)).digest("hex"),expected,path);
  }
});
test("fixed OMR benchmark inputs remain read-only; preserve 215/44 candidates",()=>{
  for (const [name,count] of [["bach-bwv1006-menuet1",215],["bach-bwv1006-menuet1-system3",44]]) {
    const raw=benchmark(name),v=readPreview(raw);
    assert.equal(v.kind,"candidate");assert.equal(v.events.length,count);
    for(let m=1;m<=v.measures;m++)previewBar(v,m);
    assert.equal(v.raw,raw);assert.equal(benchmark(name),raw);
  }
});
test("read only storage, traverse bars, and export/reopen original bytes",()=>{
  const raw=fixture("old-autosave.json"),map=new Map([[LEGACY_KEY,raw],["unrelated","keep"]]);
  const calls=[];
  const storage={getItem:key=>{calls.push(key);return map.get(key);},
    setItem(){assert.fail("old draft write");},removeItem(){assert.fail("old draft deletion");},clear(){assert.fail("storage cleared");}};
  const v=readLegacy(storage);assert.equal(v.kind,"autosave");assert.equal(v.measure,2);
  for(let m=1;m<=v.measures;m++)previewBar(v,m);
  assert.deepEqual(calls,[LEGACY_KEY]);assert.equal(map.get(LEGACY_KEY),raw);assert.equal(map.get("unrelated"),"keep");
  const reopened=readPreview(v.raw);assert.deepEqual(reopened.events,v.events);
  const old=JSON.parse(reopened.raw).data;
  assert.equal(old.reviewedMeasures[0],1);assert.equal(old.measureNotes[1],"测试小节笔记");
  assert.ok(old.events.some(e=>e.annotation?.text==="测试注释（非个人数据）"));
});
test("old export, empty page, corruption, unsupported version",()=>{
  assert.equal(readPreview(fixture("old-v2.json")).kind,"v2");
  const empty=readPreview(fixture("empty.json"));assert.equal(empty.measures,1);assert.deepEqual(previewBar(empty,1),[]);
  assert.throws(()=>readPreview(fixture("damaged.json")),/JSON/);
  const unknown=readPreview(fixture("unknown-version.json"));assert.equal(unknown.kind,"unknown");
  assert.equal(unknown.raw,fixture("unknown-version.json"));
  assert.throws(()=>new ScoreEditor(JSON.parse(unknown.raw)),/版本/);
  assert.throws(()=>readPreview('{"events":[{"measure":0}]}'),/小节/);
});
test("preview does not interpret a v3 object or a wrapped unknown format as legacy",()=>{
  const v3=JSON.stringify({schemaVersion:3,score:{}});
  assert.equal(readPreview(v3).kind,"unknown");
  assert.throws(()=>new ScoreEditor({schemaVersion:3,events:[]}),/版本/);
  assert.equal(readPreview('{"data":{"format":"xianjian-score-v3","events":[]}}').kind,"unknown");
});
