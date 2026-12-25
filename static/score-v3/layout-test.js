import {migrateLegacy} from "./adapters/legacy-migration.js";
import {layoutScore,sceneSVG} from "./layout/index.js";
const $=id=>document.getElementById(id);
$("run").onclick=async()=>{
  $("run").disabled=true;$("status").textContent="正在排版…";
  try{
    const [schema,fixture]=await Promise.all([fetch("/score-v3/schema.json",{cache:"no-store"}),fetch("/score-v3/test-fixture.json",{cache:"no-store"})]);
    if(!schema.ok||!fixture.ok)throw Error("测试 schema 或固定副本缺失");
    const migrated=await migrateLegacy(new Uint8Array(await fixture.arrayBuffer()),await schema.json());
    if(migrated.status!=="ready")throw Error("固定副本迁移失败");
    const scene=layoutScore(migrated.document,{index:migrated.index,width:Math.max(720,window.innerWidth-80)});
    $("score").innerHTML=sceneSVG(scene);
    $("summary").textContent=`${scene.primitives.filter(p=>p.kind==="head").length} 个符头 · ${scene.primitives.filter(p=>p.kind==="beam").length} 段符梁 · ${scene.conflicts.length} 项排版冲突 · ${scene.scroll?"可横向滚动":"宽度足够"}`;
    $("issues").replaceChildren(...[...scene.conflicts,...scene.unsupported].map(item=>{
      const li=document.createElement("li");li.textContent=(item.message||item.reason)+" "+(item.targets||[item.id]).join(",");return li;
    }));
    $("score").onclick=e=>{
      const svg=$("score").querySelector("svg");if(!svg)return;
      const pt=svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY;
      const ctm=svg.getScreenCTM();if(!ctm)return;
      const p=pt.matrixTransform(ctm.inverse()),hit=scene.hit(p.x,p.y);
      $("hit").textContent=hit.status==="hit"||hit.status==="ambiguous"?`命中 ${hit.kind} ${hit.objectId}；候选 ${hit.candidates.length}`:hit.status==="blank"?`空白位置 ${hit.offset.num}/${hit.offset.den}`:"未命中";
      if(hit.objectId)$("score").innerHTML=sceneSVG(layoutScore(migrated.document,{index:migrated.index,width:scene.width,selected:hit.kind==="head"?hit.objectId:null}),{selected:hit.kind==="head"?hit.objectId:null});
    };
    $("content").hidden=false;$("status").textContent="只读排版完成。点击谱面检查命中，不会写入。";
  }catch(error){$("status").textContent="排版失败："+String(error?.message??error);}
  finally{$("run").disabled=false;}
};
