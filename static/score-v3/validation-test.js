import {migrateLegacy} from "./adapters/legacy-migration.js";
import {layoutScore,sceneSVG} from "./layout/index.js";
import {inspectScore} from "./validation/inspect.js";
const $=id=>document.getElementById(id);
const GRADE={structure:"结构错误",repair:"需要修复",review:"需要核对",suggestion:"建议"};
let migrated=null,scene=null,report=null,current=null,previewUrl=null,selected=null;
function headOf(finding){
  if(!migrated||!finding)return null;
  for(const id of finding.targets){
    if(migrated.document.score.heads[id])return id;
    const heads=migrated.index.headsFor(id);if(heads[0])return heads[0];
  }
  if(finding.locate.measureId){
    for(const id of migrated.index.eventsInMeasure(finding.locate.measureId)){
      const heads=migrated.index.headsFor(id);if(heads[0])return heads[0];
    }
  }
  return null;
}
function paint(){
  if(!migrated)return;
  selected=headOf(current);
  scene=layoutScore(migrated.document,{index:migrated.index,width:Math.max(720,window.innerWidth-80),selected});
  $("score").innerHTML=sceneSVG(scene,{selected});
  const measure=current?.locate.measureId,label=measure?migrated.document.score.measures[measure]?.label:null;
  $("locate").textContent=current?`定位 ${GRADE[current.grade]} · ${current.rule} · ${label?"第 "+label+" 小节":"全谱"} · ${current.message}`:"没有待定位项";
  const system=scene.systems.find(item=>item.measureId===measure);
  if(system)$("score").scrollTop=Math.max(0,system.top-8);
}
function show(finding){
  current=finding;paint();
  for(const li of $("findings").children)li.setAttribute("aria-current",li.dataset.id===finding?.id?"true":"false");
}
function renderList(){
  $("findings").replaceChildren(...report.findings.map(item=>{
    const li=document.createElement("li");
    li.dataset.id=item.id;
    const button=document.createElement("button");
    button.type="button";
    button.textContent=`${GRADE[item.grade]} · ${item.message}`;
    button.onclick=()=>show(item);
    li.append(button);return li;
  }));
  $("count").textContent=`待核对 ${report.findings.length} 项。检查无问题也不会自动确认。`;
  $("prev").disabled=$("next").disabled=!report.findings.length;
}
$("prev").onclick=()=>{
  if(!report?.findings.length)return;
  const i=report.findings.findIndex(item=>item.id===current?.id);
  show(report.findings[(i<=0?report.findings.length:i)-1]);
};
$("next").onclick=()=>show(report.next(current?.id));
$("run").onclick=async()=>{
  $("run").disabled=true;$("status").textContent="正在校验…";
  try{
    const [schema,fixture]=await Promise.all([fetch("/score-v3/schema.json",{cache:"no-store"}),fetch("/score-v3/test-fixture.json",{cache:"no-store"})]);
    if(!schema.ok||!fixture.ok)throw Error("测试 schema 或固定副本缺失");
    const schemaJson=await schema.json();
    migrated=await migrateLegacy(new Uint8Array(await fixture.arrayBuffer()),schemaJson);
    if(migrated.status!=="ready")throw Error("固定副本迁移失败");
    const preview=Object.entries(migrated.document.assets).find(([,asset])=>asset.kind==="preview"&&asset.availability==="available");
    if(preview){
      if(previewUrl)URL.revokeObjectURL(previewUrl);
      previewUrl=URL.createObjectURL(new Blob([migrated.assets.get(preview[0])],{type:preview[1].mediaType||"image/png"}));
      $("original").src=previewUrl;$("original").hidden=false;$("original-note").textContent="识别预览图。不是逐符号定位框。";
    }
    report=inspectScore(migrated,{schema:schemaJson});
    $("summary").textContent=`${report.findings.length} 项诊断 · 确认 ${migrated.document.review.confirmations.length} 条保持原样`;
    renderList();show(report.findings[0]??null);
    $("content").hidden=false;$("status").textContent="只读校验完成。点一条即可定位，不会写入。";
  }catch(error){$("status").textContent="校验失败："+String(error?.message??error);}
  finally{$("run").disabled=false;}
};
