import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {spawnSync} from "node:child_process";

// Browser <script type="module"> always uses strict ESM syntax. Checking
// a .js path alone can parse it as a script first on ambiguous Node projects.
function modules(dir){
  return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>{
    const path=join(dir,entry.name);
    return entry.isDirectory()?modules(path):entry.name.endsWith(".js")?[path]:[];
  });
}
test("every V3 browser module parses as strict ES module",()=>{
  const paths=modules("static/score-v3");
  assert.ok(paths.includes("static/score-v3/storage/storage-test.js"));
  for(const path of paths){
    const result=spawnSync(process.execPath,["--input-type=module","--check"],{input:readFileSync(path),encoding:"utf8"});
    assert.equal(result.status,0,path+": "+result.stderr);
  }
});
test("native storage acceptance page initializes its run handler on module import",async()=>{
  // Import only; no real database, browser globals, or user data accessed.
  const runButton={};
  const prior=globalThis.document;
  try{
    globalThis.document={getElementById:id=>{assert.equal(id,"run");return runButton;}};
    await import("./static/score-v3/storage/storage-test.js");
    assert.equal(typeof runButton.onclick,"function");
  }finally{
    if(prior===undefined)delete globalThis.document;else globalThis.document=prior;
  }
});
