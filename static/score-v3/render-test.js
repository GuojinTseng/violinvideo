import {createRenderComparison} from "./adapters/render-comparison.js";
const $=id=>document.getElementById(id);
let result,measure=1;
function draw(){
  const r=result.renderMeasure(measure);
  $("measure").value=measure;$("measure").max=result.measures;
  $("total").textContent="/ "+result.measures;
  $("prev").disabled=measure===1;$("next").disabled=measure===result.measures;
  // Renderer SVG is generated from validated internal score data; labels
  // are escaped by the existing renderer. No arbitrary uploaded SVG.
  $("before").innerHTML=r.before;$("after").innerHTML=r.after;
  $("before-count").textContent=r.beforeHeads+" 个符头";
  $("after-count").textContent=r.afterHeads+" 个符头";
  $("rows").replaceChildren(...r.rows.map(row=>{
    const tr=document.createElement("tr");
    for(const value of [row.oldId??"—",row.newId??"未映射",row.fields.join("、")||"一致"]){
      const td=document.createElement("td");td.textContent=value;tr.append(td);
    }
    return tr;
  }));
}
function go(m){if(!result||!Number.isInteger(m))return;measure=Math.min(result.measures,Math.max(1,m));draw();}
$("prev").onclick=()=>go(measure-1);
$("next").onclick=()=>go(measure+1);
$("measure").onchange=()=>go($("measure").valueAsNumber);
$("run").onclick=async()=>{
  $("run").disabled=true;$("content").hidden=true;result=null;$("status").textContent="正在迁移并对照…";
  try{
    const [s,f]=await Promise.all([fetch("/score-v3/schema.json"),fetch("/score-v3/test-fixture.json")]);
    if(!s.ok||!f.ok)throw Error("固定测试数据不可用");
    const r=await createRenderComparison(new Uint8Array(await f.arrayBuffer()),await s.json());
    if(r.status!=="ready")throw Error(r.message);
    result=r;measure=1;
    const a=r.summary;
    $("summary").textContent="符头 "+a.oldHeads+" → "+a.newHeads+"；字段一致 "+a.matchingHeads+"；符梁边 "+a.oldBeams+" → "+a.newBeams+"；连音线 "+a.oldSlurs+" → "+a.newSlurs+"；节奏确认 "+a.oldRhythmClaims+" → "+a.newRhythmClaims+"。";
    $("issues").replaceChildren(...((r.issues.length||r.migrationIssues.length)?[...r.issues.map(x=>x.id+"："+x.reason),...r.migrationIssues.map(x=>"迁移警告 "+x.code+"："+x.reason)]:["当前固定样本未发现已检查范围内的差异。仍需人工核对绘谱效果。"]).map(text=>{
      const li=document.createElement("li");li.textContent=text;return li;
    }));
    draw();$("content").hidden=false;$("status").textContent="只读渲染对照已生成，请逐小节人工检查。";
  }catch(e){result=null;$("status").textContent="对照失败："+String(e?.message??e);}
  finally{$("run").disabled=false;}
};
