import {migrateLegacy} from "./adapters/legacy-migration.js";
import {layoutScore,sceneSVG} from "./layout/index.js";
const $=id=>document.getElementById(id);
let migrated=null,zoom=1,width=720,selected=null,scene=null,previewUrl=null;
function paint(){
  if(!migrated)return;
  scene=layoutScore(migrated.document,{index:migrated.index,width,zoom,selected});
  $("score").innerHTML=sceneSVG(scene,{selected});
  const heads=scene.primitives.filter(p=>p.kind==="head").length,beams=scene.primitives.filter(p=>p.kind==="beam").length;
  $("summary").textContent=`${heads} 个符头 · ${beams} 段符梁 · ${scene.conflicts.length} 项排版冲突 · ${scene.scroll?"可横向滚动":"宽度足够"} · ${Math.round(zoom*100)}% · 宽 ${width}`;
  $("issues").replaceChildren(...[...scene.conflicts,...scene.unsupported].map(item=>{
    const li=document.createElement("li");li.textContent=(item.message||item.reason)+" "+(item.targets||[item.id]).join(",");return li;
  }));
}
function bind(id,apply){
  $(id).disabled=false;
  $(id).onclick=()=>{apply();paint();};
}
$("score").onclick=e=>{
  const svg=$("score").querySelector("svg");if(!svg||!scene)return;
  const pt=svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY;
  const ctm=svg.getScreenCTM();if(!ctm)return;
  const p=pt.matrixTransform(ctm.inverse()),hit=scene.hit(p.x,p.y);
  $("hit").textContent=hit.status==="hit"||hit.status==="ambiguous"?`命中 ${hit.kind} ${hit.objectId}；候选 ${hit.candidates.length}`:hit.status==="blank"?`空白位置 ${hit.offset.num}/${hit.offset.den}`:"未命中";
  selected=hit.kind==="head"?hit.objectId:selected;
  if(hit.kind==="head")paint();
};
$("run").onclick=async()=>{
  $("run").disabled=true;$("status").textContent="正在排版…";
  try{
    const [schema,fixture]=await Promise.all([fetch("/score-v3/schema.json",{cache:"no-store"}),fetch("/score-v3/test-fixture.json",{cache:"no-store"})]);
    if(!schema.ok||!fixture.ok)throw Error("测试 schema 或固定副本缺失");
    migrated=await migrateLegacy(new Uint8Array(await fixture.arrayBuffer()),await schema.json());
    if(migrated.status!=="ready")throw Error("固定副本迁移失败");
    const preview=Object.entries(migrated.document.assets).find(([,asset])=>asset.kind==="preview"&&asset.availability==="available");
    if(preview){
      if(previewUrl)URL.revokeObjectURL(previewUrl);
      previewUrl=URL.createObjectURL(new Blob([migrated.assets.get(preview[0])],{type:preview[1].mediaType||"image/png"}));
      $("original").src=previewUrl;$("original").hidden=false;$("original-note").textContent="识别预览图。不是逐符号定位框。";
    }
    width=Math.max(720,window.innerWidth-80);zoom=1;selected=null;
    for(const [id,value] of [["zoom-100",1],["zoom-150",1.5],["zoom-200",2]])bind(id,()=>{zoom=value;});
    bind("width-wide",()=>{width=Math.max(720,window.innerWidth-80);});
    bind("width-narrow",()=>{width=360;});
    paint();
    $("content").hidden=false;$("status").textContent="只读排版完成。点击谱面检查命中，不会写入。";
  }catch(error){$("status").textContent="排版失败："+String(error?.message??error);}
  finally{$("run").disabled=false;}
};
