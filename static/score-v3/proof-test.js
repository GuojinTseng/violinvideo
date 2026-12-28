import {migrateLegacy} from "./adapters/legacy-migration.js";
import {openSnapshot} from "./domain/document.js";
import {createNoviceSample} from "./novice-sample.js";
import {compare,durationValue,multiply} from "./fraction.js";
import {layoutScore,sceneSVG} from "./layout/index.js";
import {openTestRepository} from "./storage/repository.js";
import {openEditSession} from "./commands/session.js";
import {inspectScore} from "./validation/inspect.js";
import {buildExportReport} from "./validation/export-report.js";
import {MAX_BYTES} from "./preview-data.js";
import {createCourseSourcePanel,readCourseSources} from "./ui/course-source.js";
import {panelFor,commandFor,pitchName,candidateLabel,PITCH_STEPS,DURATION_CHOICES,EDIT_DURATION_CHOICES,KEY_CHOICES} from "./ui/actions.js";
const $=id=>document.getElementById(id);
const courseSourcePanel=createCourseSourcePanel($("course-source"));
let courseSources=null;
let schema=null,repo=null,session=null,docId=null,opened=null,scene=null,previewUrl=null,report=null;
let selected=null,insert=null,panel=null,pendingAction=null,prepared=null,measureIndex=0,currentVoice=null,reviewOpen=false;
let failNextSave=false;
let busy=false;
let historyNeedsReopen=false;
let zoom=1;
const SAVED_TEST="xianjian.score.v3.test.proof.current";
let savedView=null;
let form={step:null,octave:4,alter:0,duration:DURATION_CHOICES[2].duration,key:null,range:"untilNext",cut:null};
let durationEdit={duration:null,shiftFollowing:false};
const beats=value=>value.den==="1"?value.num:value.num+"/"+value.den;
function durationPreview(view){
  const score=opened.document.score;
  const moved=view.changes.filter(c=>c.kind==="event"&&c.before?.position.kind==="time"&&
    c.after?.position.kind==="time"&&compare(c.before.position.offset,c.after.position.offset)!==0);
  const details=moved.map(({id,before,after})=>{
    const names=opened.index.headsFor(id).map(head=>pitchName(score.heads[head])).join("、")||"休止";
    return names+"（"+beats(before.position.offset)+" → "+beats(after.position.offset)+" 拍）";
  });
  const shift=details.length?"同声部顺移 "+details.length+" 个事件："+details.join("，")+"。":"后续事件的起拍不变。";
  const unknown=view.warnings.some(item=>item?.code==="unknown-measure-length");
  return "预览中，尚未写入。"+shift+(unknown?"小节实际长度未知，请对照原谱。":"");
}
const dbName=()=>"xianjian.score.v3.test.proof."+crypto.randomUUID();
function currentDoc(){return prepared?.document??opened.document;}
function currentIndex(){return prepared?openSnapshot(prepared.document,schema).index:opened.index;}
function refreshHistory(){
  const history=session?.historyInfo();
  const blocked=busy||prepared||historyNeedsReopen;
  $("undo").disabled=Boolean(blocked||!history?.undo);
  $("redo").disabled=Boolean(blocked||!history?.redo);
}
async function runExclusive(action){
  if(busy)return;
  busy=true;refreshHistory();
  try{return await action();}
  finally{busy=false;refreshHistory();}
}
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
function prepareCommand(command){return runExclusive(async()=>{
  if(prepared){$("panel-status").textContent="先应用或取消当前预览，再开始新操作。";return false;}
  const head=await latest();
  const view=await session.prepare({commandId:"proof-"+crypto.randomUUID(),expectedRevision:head.revision,expectedDigest:head.digest,command});
  if(view.status!=="prepared"){$("panel-status").textContent=view.message??"预览被阻断";prepared=null;paint();return false;}
  prepared=view;pendingAction={id:"review",form:"none"};$("apply").disabled=false;$("cancel").disabled=false;$("preview-actions").hidden=false;$("panel-status").textContent="预览中，尚未写入。取消不会留下修改。";paint();renderPanel();refreshConfirm();return true;
});}
function download(name,bytes){
  const url=URL.createObjectURL(new Blob([bytes],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download=name;a.click();URL.revokeObjectURL(url);
}
function paint(){
  if(!opened)return;
  const doc=currentDoc(),index=currentIndex(),selectedId=selected?.id??null;
  scene=layoutScore(doc,{index,width:Math.max(720,window.innerWidth-80),zoom,selected:selectedId,showPractice:false,caret:insert});
  $("score").innerHTML=sceneSVG(scene,{selected:selectedId});
  const measureId=doc.score.measureOrder[measureIndex];
  courseSourcePanel.show(courseSources,measureId);
  $("measure-label").textContent=measureId?`第 ${doc.score.measures[measureId].label} 小节 / ${doc.score.measureOrder.length}`:"";
  $("measure-number").max=String(doc.score.measureOrder.length);
  $("measure-number").value=String(measureIndex+1);
  if(!prepared&&measureId&&(savedView?.measureId!==measureId||savedView?.measureIndex!==measureIndex)){
    savedView={...savedView,measureId,measureIndex};
    sessionStorage.setItem(SAVED_TEST,JSON.stringify(savedView));
  }
  refreshConfirm();
  const system=scene.systems.find(item=>item.measureId===(insert?.measureId??measureId));
  if(system)$("score").scrollTop=Math.max(0,system.top-8);
}
function fillForm(){
  const box=$("form");box.replaceChildren();
  if(!pendingAction||pendingAction.form==="none"){box.hidden=true;return;}
  box.hidden=false;
  if(pendingAction.form==="pitch"||pendingAction.id==="addNote"){
    for(const step of PITCH_STEPS){const b=document.createElement("button");b.type="button";b.textContent=step;b.setAttribute("aria-pressed",String(form.step===step));b.onclick=()=>{form.step=step;renderPanel();};box.append(b);}
    for(const [label,alter] of [["♭",-1],["♮",0],["♯",1]]){const b=document.createElement("button");b.type="button";b.textContent=label;b.setAttribute("aria-pressed",String(form.alter===alter));b.onclick=()=>{form.alter=alter;renderPanel();};box.append(b);}
    const oct=document.createElement("input");oct.type="number";oct.min="0";oct.max="8";oct.value=String(form.octave);box.append(oct);
    const octLabel=document.createElement("label");octLabel.textContent="八度 ";octLabel.append(oct);box.append(octLabel);
    const now=document.createElement("p");now.textContent=form.step?"将写成 "+pitchName(form):"请选择音名";box.append(now);
    oct.oninput=()=>{form.octave=Number(oct.value);now.textContent=form.step?"将写成 "+pitchName(form):"请选择音名";};
  }
  if(pendingAction.form==="duration"||pendingAction.id==="addNote"){
    const editing=pendingAction.id==="changeDuration";
    const state=editing?durationEdit:form;
    for(const item of editing?EDIT_DURATION_CHOICES:DURATION_CHOICES){
      const b=document.createElement("button");b.type="button";b.textContent=item.label;
      b.setAttribute("aria-pressed",String(state.duration===item.duration));
      b.onclick=()=>{state.duration=item.duration;renderPanel();};box.append(b);
    }
    if(editing){
      const label=document.createElement("label"),input=document.createElement("input");
      input.type="checkbox";input.checked=durationEdit.shiftFollowing;
      input.onchange=()=>{durationEdit.shiftFollowing=input.checked;};
      label.append(input," 顺移本小节同声部的后续音符和休止");box.append(label);
    }
  }else if(pendingAction.form==="key"){
    for(const item of KEY_CHOICES){const b=document.createElement("button");b.type="button";b.textContent=item.label;b.setAttribute("aria-pressed",String(form.key?.id===item.id));b.onclick=()=>{form.key=item;renderPanel();};box.append(b);}
  }else if(pendingAction.form==="range"){
    for(const [id,label] of [["measure","仅本小节"],["untilNext","至下一次变化"]]){const b=document.createElement("button");b.type="button";b.textContent=label;b.setAttribute("aria-pressed",String(form.range===id));b.onclick=()=>{form.range=id;renderPanel();};box.append(b);}
  }else if(pendingAction.form==="cut"){
    const length=currentDoc().score.measures[panel.measureId]?.length;
    if(!length){const p=document.createElement("p");p.textContent="本小节实际长度未知，需先核对长度才能拆分。";box.append(p);return;}
    for(const [part,label] of [[["1","4"],"四分之一处"],[["1","2"],"中点"],[["3","4"],"四分之三处"]]){
      const offset=multiply(length,{num:part[0],den:part[1]});
      const b=document.createElement("button");b.type="button";b.textContent=label+" · "+offset.num+"/"+offset.den;
      b.setAttribute("aria-pressed",String(form.cut?.num===offset.num&&form.cut?.den===offset.den));
      b.onclick=()=>{form.cut=offset;renderPanel();};box.append(b);
    }
  }
}
function renderButtons(target,list){
  $(target).replaceChildren(...list.map(item=>{
    const b=document.createElement("button");b.type="button";b.textContent=item.label;
    b.onclick=()=>{
      if(prepared){$("panel-status").textContent="先应用或取消当前预览，再选择其他操作。";return;}
      if(["addHead","addNote","convertToNote"].includes(item.id)){form.step=null;form.octave=4;form.alter=0;}
      if(item.id==="changePitch"&&panel.kind==="head"){
        const head=currentDoc().score.heads[panel.objectId];form.step=head.step;form.octave=head.octave;form.alter=head.alter;
      }
      if((item.id==="setKey"||item.id==="setKeyRange")&&panel.kind==="key")
        form.key=KEY_CHOICES.find(key=>JSON.stringify(key.alterations)===JSON.stringify(panel.mark.value.alterations))??null;
      if(item.id==="splitMeasure")form.cut=null;
      if(item.id==="changeDuration"){
        const current=currentIndex().durationOf(panel.eventId);
        const preset=EDIT_DURATION_CHOICES.find(choice=>current&&compare(current,durationValue(choice.duration))===0);
        durationEdit={duration:preset?.duration??null,shiftFollowing:false};
      }
      pendingAction=item;$("apply").disabled=true;$("cancel").disabled=true;$("preview-actions").hidden=false;fillForm();$("panel-status").textContent=item.form==="none"?"可先预览，确认后再应用。":"选好值后预览。";
    };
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
    $("more-toggle").hidden=true;$("form").hidden=true;$("preview-actions").hidden=!prepared;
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
    b.onclick=()=>{if(prepared){$("panel-status").textContent="先应用或取消当前预览，再换声部。";return;}currentVoice=voice.id;pendingAction=null;renderPanel();paint();};
    return b;
  }));
  $("candidates").replaceChildren(...(panel.candidates.length>1?panel.candidates:[]).map(item=>{
    const b=document.createElement("button");b.type="button";b.textContent=candidateLabel(currentDoc(),currentIndex(),item);
    b.onclick=()=>{if(prepared){$("panel-status").textContent="先应用或取消当前预览，再换候选。";return;}selected={id:item.objectId,kind:item.kind,candidates:panel.candidates};insert=null;pendingAction=null;paint();renderPanel();};
    return b;
  }));
  renderButtons("common",panel.common);renderButtons("more",panel.more);
  $("more-toggle").hidden=!panel.more.length;if(!panel.more.length)$("more").hidden=true;
  $("preview-actions").hidden=!pendingAction;fillForm();
}
function selectHit(hit,y){
  if(busy)return;
  if(prepared){$("panel-status").textContent="先应用或取消当前预览，再点选其他位置。";return;}
  reviewOpen=false;
  if(hit.status==="hit"||hit.status==="ambiguous"){
    selected={id:hit.objectId,kind:hit.kind,candidates:hit.candidates};insert=null;
    const next=panelFor(currentDoc(),currentIndex(),{...hit,objectId:selected.id,kind:selected.kind},{voiceId:currentVoice});
    if(courseSources&&next.measureId){
      const target=currentDoc().score.measureOrder.indexOf(next.measureId);
      if(target>=0)measureIndex=target;
    }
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
  if(busy)return;
  if(prepared){$("panel-status").textContent="先应用或取消当前预览，再移动插入位置。";return;}
  if(!insert||!scene)return;
  const cols=scene.columns.filter(c=>c.measureId===insert.measureId);
  const i=cols.findIndex(c=>c.offset.num===insert.offset.num&&c.offset.den===insert.offset.den);
  const next=cols[i+dir];if(!next)return;
  insert={...insert,offset:next.offset};pendingAction=null;prepared=null;paint();renderPanel();
  $("hit").textContent="插入位置 "+insert.offset.num+"/"+insert.offset.den;
}
async function latest(){return repo.openLatest(docId);}
function stepHistory(operation){return runExclusive(async()=>{
  if(prepared||historyNeedsReopen||!session?.historyInfo()[operation])return;
  const verb=operation==="undo"?"撤销":"重做";
  $("status").textContent="正在"+verb+"…";
  try{
    const head=await latest();
    if(head.status!=="ready"||head.revision!==opened.document.revision)throw Error("当前版本已变化");
    const result=await session[operation]({commandId:"proof-"+crypto.randomUUID(),
      expectedRevision:head.revision,expectedDigest:head.digest});
    if(result.status!=="committed"&&result.status!=="already-committed")
      throw Error(result.message??"未收到保存回执");
    const saved=await latest();
    if(saved.status!=="ready")throw Error("无法读回保存结果");
    const next=openSnapshot(saved.document,schema);
    if(!next.document)throw Error("读回的草稿无效");
    opened=next;
    measureIndex=Math.min(measureIndex,opened.document.score.measureOrder.length-1);
    selected=null;insert=null;pendingAction=null;reviewOpen=false;
    refreshReport();paint();renderPanel();
    $("panel-status").textContent="";
    $("status").textContent="已"+verb+"并保存。";
  }catch(error){
    historyNeedsReopen=true;
    $("status").textContent=verb+"未能确认："+String(error?.message??error)+"。请重开当前测试稿核对。";
  }
});}
$("undo").onclick=()=>stepHistory("undo");
$("redo").onclick=()=>stepHistory("redo");
$("more-toggle").onclick=()=>{$("more").hidden=!$("more").hidden;};
function changeZoom(delta){
  zoom=Math.min(2,Math.max(0.75,Math.round((zoom+delta)*4)/4));
  $("zoom-label").textContent=Math.round(zoom*100)+"%";
  paint();
}
$("zoom-out").onclick=()=>changeZoom(-0.25);
$("zoom-in").onclick=()=>changeZoom(0.25);
$("fail-next-save").onclick=()=>{failNextSave=true;$("panel-status").textContent="下一次应用会模拟保存失败，测试稿不会写入；随后可重试。";};
$("help").onclick=()=>{$("panel-status").textContent="帮助：点选对象或空白。重叠时先选候选。多声部时先选声部。左右方向键微调插入位置。";};
$("review").onclick=()=>{if(prepared){$("panel-status").textContent="先应用或取消当前预览，再查看待核对项。";return;}reviewOpen=!reviewOpen;renderPanel();};
$("preview").onclick=()=>{
  if(busy||prepared)return;
  if(!pendingAction||!session)return;
  if(panel?.needVoice){$("panel-status").textContent="请先选择声部。";return;}
  if(["addHead","addNote","convertToNote"].includes(pendingAction.id)&&!form.step){$("panel-status").textContent="请先选择音名。";return;}
  if((pendingAction.id==="setKey"||pendingAction.id==="setKeyRange")&&!form.key){$("panel-status").textContent="请先选择调号。";return;}
  if(pendingAction.id==="splitMeasure"&&!form.cut){$("panel-status").textContent="请先选择拆分位置。";return;}
  const editingDuration=pendingAction.id==="changeDuration";
  if(editingDuration&&!durationEdit.duration){$("panel-status").textContent="请先选择时值。";return;}
  const command=commandFor(panel,pendingAction.id,{pitch:{step:form.step,octave:form.octave,alter:form.alter},
    duration:editingDuration?durationEdit.duration:form.duration,shiftFollowing:editingDuration&&durationEdit.shiftFollowing,
    alterations:form.key?.alterations,range:form.range,cut:form.cut,rightLabel:""});
  if(!command){$("panel-status").textContent="这个动作还不能生成命令。";return;}
  return runExclusive(async()=>{
    const head=await latest();
    const view=await session.prepare({commandId:"proof-"+crypto.randomUUID(),expectedRevision:head.revision,expectedDigest:head.digest,command});
    if(view.status!=="prepared"){
      $("panel-status").textContent=editingDuration&&view.code==="same-voice-overlap"
        ?(command.shiftFollowing?"顺移后仍会与同声部事件重叠，请调整时值。":"改时值会与同声部后续事件重叠。可勾选顺移后重新预览。")
        :view.message??"预览被阻断";
      prepared=null;paint();return;
    }
    prepared=view;$("apply").disabled=false;$("cancel").disabled=false;
    if(editingDuration)for(const control of $("form").querySelectorAll("button,input"))control.disabled=true;
    $("panel-status").textContent=editingDuration?durationPreview(view):"预览中，尚未写入。取消不会留下修改。";paint();
  });
};
$("cancel").onclick=()=>runExclusive(async()=>{
  if(prepared){
    try{
      const result=await session.cancel(prepared.commandId);
      if(result.status!=="cancelled"){$("panel-status").textContent="保存已尝试，当前预览不能直接取消；请重试提交或重开测试稿核对。";return;}
    }catch(error){$("panel-status").textContent="取消未完成，请重试或重开测试稿核对："+String(error?.message??error);return;}
  }
  prepared=null;pendingAction=null;$("apply").disabled=true;$("cancel").disabled=true;$("preview-actions").hidden=true;$("panel-status").textContent="已取消，谱面未改。";paint();renderPanel();
});
$("apply").onclick=()=>runExclusive(async()=>{
  if(!prepared)return;
  $("apply").disabled=true;
  try{
    if(failNextSave){failNextSave=false;throw Error("模拟保存失败");}
    const result=await session.commit(prepared.commandId);
    if(result.status!=="committed"&&result.status!=="already-committed"){
      $("panel-status").textContent=result.message??"保存失败，旧版本仍在；可重试或导出草稿。";
      $("apply").disabled=false;return;
    }
    try{
      const head=await latest();
      if(head.status!=="ready")throw Error(head.message??"读回失败");
      opened=openSnapshot(head.document,schema);
    }catch(error){
      $("panel-status").textContent="提交已返回成功，但读回失败；请重开测试稿核对："+String(error?.message??error);
      return;
    }
    prepared=null;pendingAction=null;selected=null;insert=null;
    $("cancel").disabled=true;$("preview-actions").hidden=true;$("panel-status").textContent="已写入隔离测试库。确认范围未自动勾选。";refreshReport();paint();renderPanel();
  }catch(error){
    $("panel-status").textContent="保存失败，未收到提交回执；请重开测试稿核对，必要时重试："+String(error?.message??error);
    $("apply").disabled=false;
  }
});
$("score").onclick=e=>{
  const svg=$("score").querySelector("svg");if(!svg||!scene)return;
  const pt=svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY;
  const ctm=svg.getScreenCTM();if(!ctm)return;
  const p=pt.matrixTransform(ctm.inverse());selectHit(scene.hit(p.x,p.y),p.y);$("score").focus();
};
$("score").onkeydown=e=>{
  if(e.key==="ArrowLeft"){e.preventDefault();nudge(-1);}
  if(e.key==="ArrowRight"){e.preventDefault();nudge(1);}
  if(e.key==="Escape"){
    if(prepared){$("panel-status").textContent="先应用或取消当前预览。";return;}
    insert=null;selected=null;pendingAction=null;paint();renderPanel();
  }
};
function goToMeasure(number){
  if(busy||!opened)return;
  if(prepared){$("status").textContent="先应用或取消当前预览，再切换小节。";return;}
  const count=opened.document.score.measureOrder.length;
  if(!Number.isInteger(number)||number<1||number>count){
    $("status").textContent="请输入 1 到 "+count+" 之间的小节序号。";
    $("measure-number").focus();
    return;
  }
  measureIndex=number-1;
  selected=null;insert=null;pendingAction=null;reviewOpen=false;
  $("panel-status").textContent="";
  paint();renderPanel();
  $("status").textContent="已跳到第 "+number+" 个小节。";
}
$("prev-measure").onclick=()=>goToMeasure(Math.max(1,measureIndex));
$("next-measure").onclick=()=>goToMeasure(Math.min(opened.document.score.measureOrder.length,measureIndex+2));
$("measure-jump").onsubmit=event=>{event.preventDefault();goToMeasure($("measure-number").valueAsNumber);};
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
async function loadSchema(){
  if(schema)return;
  const response=await fetch("/score-v3/schema.json",{cache:"no-store"});
  if(!response.ok)throw Error("测试 schema 缺失");
  schema=await response.json();
}
async function showCurrent(note,view){
  const head=await latest();
  if(head.status!=="ready")throw Error(head.message??"测试稿读取失败");
  opened=openSnapshot(head.document,schema);
  if(!opened.document)throw Error("测试稿格式无效");
  session=await openEditSession(repo,schema,docId);
  historyNeedsReopen=false;
  courseSources=readCourseSources(head.document,head.assets);
  $("original-preview").hidden=Boolean(courseSources);
  if(previewUrl)URL.revokeObjectURL(previewUrl);
  previewUrl=null;$("original").hidden=true;$("original").removeAttribute("src");
  const preview=Object.entries(opened.document.assets).find(([,asset])=>asset.kind==="preview"&&asset.availability==="available");
  if(preview&&head.assets.has(preview[0])){
    previewUrl=URL.createObjectURL(new Blob([head.assets.get(preview[0])],{type:preview[1].mediaType||"image/png"}));
    $("original").src=previewUrl;$("original").hidden=false;
  }
  $("original-note").textContent=note;
  const order=opened.document.score.measureOrder;
  const savedIndex=order.indexOf(view?.measureId);
  measureIndex=savedIndex>=0?savedIndex:Math.min(order.length-1,
    Number.isInteger(view?.measureIndex)&&view.measureIndex>=0?view.measureIndex:0);
  savedView={name:activeDbName,docId,kind:note.startsWith("合成")?"novice":"legacy"};
  selected=null;insert=null;pendingAction=null;prepared=null;currentVoice=null;reviewOpen=false;zoom=1;$("zoom-label").textContent="100%";
  $("prev-measure").disabled=$("next-measure").disabled=false;$("reopen").disabled=false;
  $("measure-number").disabled=$("jump-measure").disabled=false;
  $("zoom-out").disabled=$("zoom-in").disabled=false;
  $("fail-next-save").disabled=false;failNextSave=false;
  $("content").hidden=false;
  refreshReport();paint();renderPanel();
  $("status").textContent="校对面板已打开。点空白可预览插入位置。";
}
let activeDbName=null;
async function startTest(doc,assets,note){
  if(repo)repo.close();
  activeDbName=dbName();repo=await openTestRepository(activeDbName,schema);docId=doc.id;
  if((await repo.stageSnapshot(doc,assets,{commandId:"proof-import"})).status!=="staged")throw Error("测试库暂存失败");
  if((await repo.publishStage(docId,"proof-import")).status!=="committed")throw Error("测试库发布失败");
  await showCurrent(note);
}
function runLoad(button,action){return runExclusive(async()=>{
  button.disabled=true;$("status").textContent="正在加载…";
  try{await loadSchema();await action();}catch(error){$("status").textContent="加载失败："+String(error?.message??error);}
  finally{button.disabled=false;}
});}
$("run").onclick=()=>runLoad($("run"),async()=>{
  const response=await fetch("/score-v3/test-fixture.json",{cache:"no-store"});
  if(!response.ok)throw Error("固定副本缺失");
  const migrated=await migrateLegacy(new Uint8Array(await response.arrayBuffer()),schema);
  if(migrated.status!=="ready")throw Error("固定副本迁移失败");
  await startTest(migrated.document,migrated.assets,"识别预览图。不是逐符号定位框。");
});
$("run-novice").onclick=()=>runLoad($("run-novice"),()=>startTest(createNoviceSample("s65-"+crypto.randomUUID()),new Map(),"合成操作样本，没有原谱图片；只用于测试编辑与保存。"));
$("course-copy-file").onchange=event=>{
  const input=event.currentTarget,file=input.files[0];
  input.value="";
  if(!file)return;
  return runLoad(input,async()=>{
    if(file.size>MAX_BYTES)throw Error("副本不能超过 64 MB。");
    const result=await migrateLegacy(new Uint8Array(await file.arrayBuffer()),schema);
    if(result.status!=="ready"||!readCourseSources(result.document,result.assets))
      throw Error("请选择带课程来源记录的乐谱 JSON 副本。");
    await startTest(result.document,result.assets,"课程乐谱独立副本。");
  });
};
$("reopen").disabled=!sessionStorage.getItem(SAVED_TEST);
$("reopen").onclick=()=>runLoad($("reopen"),async()=>{
  const saved=JSON.parse(sessionStorage.getItem(SAVED_TEST)??"null");
  if(!saved?.name?.startsWith("xianjian.score.v3.test.proof.")||!saved.docId)throw Error("没有可重开的隔离测试稿");
  if(repo)repo.close();
  activeDbName=saved.name;docId=saved.docId;repo=await openTestRepository(activeDbName,schema);
  await showCurrent(saved.kind==="novice"?"合成操作样本，没有原谱图片；只用于测试编辑与保存。":"识别预览图。不是逐符号定位框。",saved);
});
window.addEventListener("pagehide",()=>{courseSourcePanel.show(null);repo?.close();});
