import {migrateLegacy} from "./adapters/legacy-migration.js";
import {openSnapshot} from "./domain/document.js";
import {layoutScore,sceneSVG} from "./layout/index.js";
import {openTestRepository} from "./storage/repository.js";
import {openEditSession} from "./commands/session.js";
import {inspectScore} from "./validation/inspect.js";
import {buildExportReport} from "./validation/export-report.js";
import {panelFor,commandFor,pitchName,candidateLabel,PITCH_STEPS,DURATION_CHOICES,KEY_CHOICES} from "./ui/actions.js";
const $=id=>document.getElementById(id);
let schema=null,repo=null,session=null,docId=null,opened=null,scene=null,previewUrl=null,report=null;
let selected=null,insert=null,panel=null,pendingAction=null,prepared=null,measureIndex=0,currentVoice=null,reviewOpen=false;
let form={step:"A",octave:4,alter:0,duration:DURATION_CHOICES[2].duration,key:KEY_CHOICES[4],range:"untilNext"};
const dbName=()=>"xianjian.score.v3.test.proof."+crypto.randomUUID();
function currentDoc(){return prepared?.document??opened.document;}
function currentIndex(){return prepared?openSnapshot(prepared.document,schema).index:opened.index;}
function staffAt(y){
  for(const system of scene?.systems??[])for(const band of system.staffBands){
    if(y>=band.staffTop-16&&y<=band.staffBottom+16)return band.staffId;
  }
  return Object.keys(currentDoc().score.staves)[0];
}
function currentMeasureId(){return currentDoc().score.measureOrder[measureIndex];}
function confirmationOf(measureId,scope){return currentDoc().review.confirmations.some(item=>item.measure===measureId&&item.scope===scope);}
function refreshConfirm(){
  if(!opened)return;
  const measureId=currentMeasureId(),label=currentDoc().score.measures[measureId]?.label??"?";
  const rhythm=confirmationOf(measureId,"rhythm"),notation=confirmationOf(measureId,"notation");
  $("confirm-status").textContent=`第 ${label} 小节：音高和节奏${rhythm?"已核对":"未核对"}，原谱记号${notation?"已核对":"未核对"}。`;
  $("confirm-rhythm").disabled=rhythm;$("confirm-notation").disabled=!rhythm||notation;
}
function refreshReport(){
  report=inspectScore(currentDoc(),{schema,index:currentIndex()});
  const n=report.findings.length;
  $("review").disabled=false;$("review").textContent="待核对 "+n;$("review").setAttribute("aria-label","待核对 "+n+" 项");
  $("export-draft").disabled=false;$("export-complete").disabled=false;refreshConfirm();
}
async function prepareCommand(command){
  const head=await latest();
  const view=await session.prepare({commandId:"proof-"+crypto.randomUUID(),expectedRevision:head.revision,expectedDigest:head.digest,command});
  if(view.status!=="prepared"){$("panel-status").textContent=view.message??"预览被阻断";prepared=null;paint();return false;}
  prepared=view;pendingAction={id:"review",form:"none"};$("apply").disabled=false;$("cancel").disabled=false;$("preview-actions").hidden=false;$("panel-status").textContent="预览中，尚未写入。取消不会留下修改。";paint();renderPanel();refreshConfirm();return true;
}
function download(name,bytes){
  const url=URL.createObjectURL(new Blob([bytes],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download=name;a.click();URL.revokeObjectURL(url);
}
function paint(){
  if(!opened)return;
  const doc=currentDoc(),index=currentIndex(),selectedId=selected?.id??null;
  scene=layoutScore(doc,{index,width:Math.max(720,window.innerWidth-80),selected:selectedId,showPractice:false,caret:insert});
  $("score").innerHTML=sceneSVG(scene,{selected:selectedId});
  const measureId=doc.score.measureOrder[measureIndex];
  $("measure-label").textContent=measureId?`第 ${doc.score.measures[measureId].label} 小节 / ${doc.score.measureOrder.length}`:"";
  refreshConfirm();
  const system=scene.systems.find(item=>item.measureId===(insert?.measureId??measureId));
  if(system)$("score").scrollTop=Math.max(0,system.top-8);
}
function fillForm(){
  const box=$("form");box.replaceChildren();
  if(!pendingAction||pendingAction.form==="none"){box.hidden=true;return;}
  box.hidden=false;
  if(pendingAction.form==="pitch"||pendingAction.id==="addNote"){
    for(const step of PITCH_STEPS){const b=document.createElement("button");b.type="button";b.textContent=step;b.onclick=()=>{form.step=step;renderPanel();};box.append(b);}
    for(const [label,alter] of [["♭",-1],["♮",0],["♯",1]]){const b=document.createElement("button");b.type="button";b.textContent=label;b.onclick=()=>{form.alter=alter;renderPanel();};box.append(b);}
    const oct=document.createElement("input");oct.type="number";oct.min="0";oct.max="8";oct.value=String(form.octave);oct.onchange=()=>{form.octave=Number(oct.value);};box.append(oct);
    const now=document.createElement("p");now.textContent="将写成 "+pitchName(form);box.append(now);
  }
  if(pendingAction.form==="duration"||pendingAction.id==="addNote"){
    for(const item of DURATION_CHOICES){const b=document.createElement("button");b.type="button";b.textContent=item.label;b.onclick=()=>{form.duration=item.duration;renderPanel();};box.append(b);}
  }else if(pendingAction.form==="key"){
    for(const item of KEY_CHOICES){const b=document.createElement("button");b.type="button";b.textContent=item.label;b.onclick=()=>{form.key=item;renderPanel();};box.append(b);}
  }else if(pendingAction.form==="range"){
    for(const [id,label] of [["measure","仅本小节"],["untilNext","至下一次变化"]]){const b=document.createElement("button");b.type="button";b.textContent=label;b.onclick=()=>{form.range=id;renderPanel();};box.append(b);}
  }
}
function renderButtons(target,list){
  $(target).replaceChildren(...list.map(item=>{
    const b=document.createElement("button");b.type="button";b.textContent=item.label;
    b.onclick=()=>{pendingAction=item;prepared=null;$("apply").disabled=true;$("cancel").disabled=true;$("preview-actions").hidden=false;fillForm();$("panel-status").textContent=item.form==="none"?"可先预览，确认后再应用。":"选好值后预览。";};
    return b;
  }));
}
function locateFinding(finding){
  const doc=currentDoc(),index=currentIndex();
  for(const id of finding.targets){
    if(doc.score.heads[id]){selected={id,kind:"head",candidates:[]};insert=null;break;}
    const heads=index.headsFor(id);if(heads[0]){selected={id:heads[0],kind:"head",candidates:[]};insert=null;break;}
    if(doc.score.events[id]){selected={id,kind:doc.score.events[id].kind==="rest"?"rest":"head",candidates:[]};insert=null;break;}
  }
  if(finding.locate.measureId)measureIndex=Math.max(0,doc.score.measureOrder.indexOf(finding.locate.measureId));
  reviewOpen=false;paint();renderPanel();
}
function renderPanel(){
  if(reviewOpen){
    $("panel-title").textContent="待核对 "+(report?.findings.length??0);
    $("panel-summary").textContent="点一项定位。检查无问题也不会自动确认。";
    $("voices").replaceChildren();$("candidates").replaceChildren();$("common").replaceChildren();$("more").replaceChildren();
    $("more-toggle").hidden=true;$("form").hidden=true;$("preview-actions").hidden=true;
    $("findings").replaceChildren(...(report?.findings??[]).map(item=>{
      const row=document.createElement("div");row.className="finding";
      const b=document.createElement("button");b.type="button";b.textContent=item.message;
      b.onclick=()=>locateFinding(item);row.append(b);
      if(item.grade==="review"){
        const accept=document.createElement("button");accept.type="button";accept.textContent="符合原谱";
        accept.onclick=()=>prepareCommand({kind:"acceptFinding",rule:item.rule,targets:item.targets,reason:"符合原谱"});
        row.append(accept);
      }
      return row;
    }));
    return;
  }
  $("findings").replaceChildren();
  const hit=insert?{status:"blank",measureId:insert.measureId,offset:insert.offset,staffId:insert.staffId}:selected?{status:selected.candidates.length>1?"ambiguous":"hit",objectId:selected.id,kind:selected.kind,candidates:selected.candidates}:null;
  panel=panelFor(currentDoc(),currentIndex(),hit,{voiceId:currentVoice});
  if(panel.voiceId)currentVoice=panel.voiceId;
  $("panel-title").textContent=panel.title;$("panel-summary").textContent=panel.summary;
  $("voices").replaceChildren(...(panel.needVoice||panel.voices?.length>1?panel.voices??[]:[]).map(voice=>{
    const b=document.createElement("button");b.type="button";b.textContent="声部 "+voice.label;
    b.setAttribute("aria-pressed",voice.id===panel.voiceId?"true":"false");
    b.onclick=()=>{currentVoice=voice.id;pendingAction=null;prepared=null;renderPanel();paint();};
    return b;
  }));
  $("candidates").replaceChildren(...(panel.candidates.length>1?panel.candidates:[]).map(item=>{
    const b=document.createElement("button");b.type="button";b.textContent=candidateLabel(currentDoc(),currentIndex(),item);
    b.onclick=()=>{selected={id:item.objectId,kind:item.kind,candidates:panel.candidates};insert=null;pendingAction=null;prepared=null;paint();renderPanel();};
    return b;
  }));
  renderButtons("common",panel.common);renderButtons("more",panel.more);
  $("more-toggle").hidden=!panel.more.length;if(!panel.more.length)$("more").hidden=true;
  $("preview-actions").hidden=!pendingAction;fillForm();
}
function selectHit(hit,y){
  reviewOpen=false;
  if(hit.status==="hit"||hit.status==="ambiguous"){
    selected={id:hit.objectId,kind:hit.kind,candidates:hit.candidates};insert=null;
    const next=panelFor(currentDoc(),currentIndex(),{...hit,objectId:selected.id,kind:selected.kind},{voiceId:currentVoice});
    if(next.voiceId)currentVoice=next.voiceId;
    $("hit").textContent=next.title+(hit.status==="ambiguous"?" · 有重叠候选":"");
  }else if(hit.status==="blank"){
    selected=null;insert={measureId:hit.measureId,offset:hit.offset,staffId:staffAt(y)};
    measureIndex=Math.max(0,currentDoc().score.measureOrder.indexOf(hit.measureId));
    $("hit").textContent="插入位置 "+hit.offset.num+"/"+hit.offset.den;
  }else{selected=null;insert=null;$("hit").textContent="未命中";}
  pendingAction=null;prepared=null;paint();renderPanel();
}
function nudge(dir){
  if(!insert||!scene)return;
  const cols=scene.columns.filter(c=>c.measureId===insert.measureId);
  const i=cols.findIndex(c=>c.offset.num===insert.offset.num&&c.offset.den===insert.offset.den);
  const next=cols[i+dir];if(!next)return;
  insert={...insert,offset:next.offset};pendingAction=null;prepared=null;paint();renderPanel();
  $("hit").textContent="插入位置 "+insert.offset.num+"/"+insert.offset.den;
}
async function latest(){return repo.openLatest(docId);}
$("more-toggle").onclick=()=>{$("more").hidden=!$("more").hidden;};
$("help").onclick=()=>{$("panel-status").textContent="帮助：点选对象或空白。重叠时先选候选。多声部时先选声部。左右方向键微调插入位置。";};
$("review").onclick=()=>{reviewOpen=!reviewOpen;renderPanel();};
$("preview").onclick=async()=>{
  if(prepared)return;
  if(!pendingAction||!session)return;
  if(panel?.needVoice){$("panel-status").textContent="请先选择声部。";return;}
  const command=commandFor(panel,pendingAction.id,{pitch:{step:form.step,octave:form.octave,alter:form.alter},duration:form.duration,alterations:form.key.alterations,range:form.range,cut:{num:"1",den:"2"},rightLabel:""});
  if(!command){$("panel-status").textContent="这个动作还不能生成命令。";return;}
  const head=await latest();
  const view=await session.prepare({commandId:"proof-"+crypto.randomUUID(),expectedRevision:head.revision,expectedDigest:head.digest,command});
  if(view.status!=="prepared"){$("panel-status").textContent=view.message??"预览被阻断";prepared=null;paint();return;}
  prepared=view;$("apply").disabled=false;$("cancel").disabled=false;$("panel-status").textContent="预览中，尚未写入。取消不会留下修改。";paint();
};
$("cancel").onclick=async()=>{
  if(prepared)await session.cancel(prepared.commandId);
  prepared=null;pendingAction=null;$("apply").disabled=true;$("cancel").disabled=true;$("preview-actions").hidden=true;$("panel-status").textContent="已取消，谱面未改。";paint();renderPanel();
};
$("apply").onclick=async()=>{
  if(!prepared)return;
  const result=await session.commit(prepared.commandId);
  if(result.status!=="committed"&&result.status!=="already-committed"){$("panel-status").textContent=result.message??"保存失败，旧版本仍在。";return;}
  const head=await latest();opened=openSnapshot(head.document,schema);prepared=null;pendingAction=null;selected=null;insert=null;
  $("apply").disabled=true;$("cancel").disabled=true;$("preview-actions").hidden=true;$("panel-status").textContent="已写入隔离测试库。确认范围未自动勾选。";refreshReport();paint();renderPanel();
};
$("score").onclick=e=>{
  const svg=$("score").querySelector("svg");if(!svg||!scene)return;
  const pt=svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY;
  const ctm=svg.getScreenCTM();if(!ctm)return;
  const p=pt.matrixTransform(ctm.inverse());selectHit(scene.hit(p.x,p.y),p.y);$("score").focus();
};
$("score").onkeydown=e=>{
  if(e.key==="ArrowLeft"){e.preventDefault();nudge(-1);}
  if(e.key==="ArrowRight"){e.preventDefault();nudge(1);}
  if(e.key==="Escape"){insert=null;selected=null;pendingAction=null;paint();renderPanel();}
};
$("prev-measure").onclick=()=>{measureIndex=Math.max(0,measureIndex-1);paint();refreshConfirm();};
$("next-measure").onclick=()=>{measureIndex=Math.min(opened.document.score.measureOrder.length-1,measureIndex+1);paint();refreshConfirm();};
$("confirm-rhythm").onclick=()=>prepareCommand({kind:"confirmMeasure",measureId:currentMeasureId(),scope:"rhythm"});
$("confirm-notation").onclick=()=>prepareCommand({kind:"confirmMeasure",measureId:currentMeasureId(),scope:"notation"});
async function exportScore(complete){
  if(!repo||!docId)return;
  const head=await latest(),reportNow=buildExportReport(head,{schema,complete});
  $("export-status").textContent=complete&&!reportNow.complete?reportNow.summary+" 完整导出未通过，已改为给出检查结果。":reportNow.summary;
  if(complete&&!reportNow.complete)return;
  const pack=await repo.exportLatest(docId);
  download(complete?"弦间-V3-完整导出.json":"弦间-V3-草稿.json",pack);
}
$("export-draft").onclick=()=>exportScore(false);
$("export-complete").onclick=()=>exportScore(true);
$("run").onclick=async()=>{
  $("run").disabled=true;$("status").textContent="正在加载…";
  try{
    const [schemaRes,fixtureRes]=await Promise.all([fetch("/score-v3/schema.json",{cache:"no-store"}),fetch("/score-v3/test-fixture.json",{cache:"no-store"})]);
    if(!schemaRes.ok||!fixtureRes.ok)throw Error("测试 schema 或固定副本缺失");
    schema=await schemaRes.json();
    const migrated=await migrateLegacy(new Uint8Array(await fixtureRes.arrayBuffer()),schema);
    if(migrated.status!=="ready")throw Error("固定副本迁移失败");
    if(repo)repo.close();
    repo=await openTestRepository(dbName(),schema);docId=migrated.document.id;
    if((await repo.stageSnapshot(migrated.document,migrated.assets,{commandId:"proof-import"})).status!=="staged")throw Error("测试库暂存失败");
    if((await repo.publishStage(docId,"proof-import")).status!=="committed")throw Error("测试库发布失败");
    session=await openEditSession(repo,schema,docId);
    const head=await latest();opened=openSnapshot(head.document,schema);
    const preview=Object.entries(opened.document.assets).find(([,asset])=>asset.kind==="preview"&&asset.availability==="available");
    if(preview){
      if(previewUrl)URL.revokeObjectURL(previewUrl);
      previewUrl=URL.createObjectURL(new Blob([migrated.assets.get(preview[0])],{type:preview[1].mediaType||"image/png"}));
      $("original").src=previewUrl;$("original").hidden=false;$("original-note").textContent="识别预览图。不是逐符号定位框。";
    }
    measureIndex=0;selected=null;insert=null;pendingAction=null;prepared=null;currentVoice=null;reviewOpen=false;
    $("prev-measure").disabled=$("next-measure").disabled=false;
    refreshReport();paint();renderPanel();$("content").hidden=false;$("status").textContent="校对面板已打开。点空白可预览插入位置。";
  }catch(error){$("status").textContent="加载失败："+String(error?.message??error);}
  finally{$("run").disabled=false;}
};
