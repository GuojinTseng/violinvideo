// Context actions for the proofreading panel. Labels never expose MIDI
// numbers or internal IDs; the page maps a chosen action onto a command.
const STEPS=["C","D","E","F","G","A","B"];
const DURATIONS=[
  {id:"1/1",label:"全音符",duration:{kind:"written",base:{num:"1",den:"1"},dots:0}},
  {id:"1/2",label:"二分音符",duration:{kind:"written",base:{num:"1",den:"2"},dots:0}},
  {id:"1/4",label:"四分音符",duration:{kind:"written",base:{num:"1",den:"4"},dots:0}},
  {id:"1/8",label:"八分音符",duration:{kind:"written",base:{num:"1",den:"8"},dots:0}},
  {id:"1/16",label:"十六分音符",duration:{kind:"written",base:{num:"1",den:"16"},dots:0}}
];
const KEYS=[
  {id:"c",label:"C / a",alterations:[]},
  {id:"g",label:"G / e（1♯）",alterations:[{step:"F",alter:1}]},
  {id:"d",label:"D / b（2♯）",alterations:[{step:"F",alter:1},{step:"C",alter:1}]},
  {id:"a",label:"A / f♯（3♯）",alterations:[{step:"F",alter:1},{step:"C",alter:1},{step:"G",alter:1}]},
  {id:"e",label:"E / c♯（4♯）",alterations:[{step:"F",alter:1},{step:"C",alter:1},{step:"G",alter:1},{step:"D",alter:1}]},
  {id:"f",label:"F / d（1♭）",alterations:[{step:"B",alter:-1}]},
  {id:"bb",label:"B♭ / g（2♭）",alterations:[{step:"B",alter:-1},{step:"E",alter:-1}]}
];
export const PITCH_STEPS=STEPS,DURATION_CHOICES=DURATIONS,KEY_CHOICES=KEYS;
// The score stores quarter-note units. Keep these choices local to duration edits.
export const EDIT_DURATION_CHOICES=[
  ["全音符","4","1",0],["二分音符","2","1",0],["附点四分音符","1","1",1],
  ["四分音符","1","1",0],["八分音符","1","2",0],["十六分音符","1","4",0]
].map(([label,num,den,dots])=>({label,duration:{kind:"written",base:{num,den},dots}}));
export function pitchName(head){
  if(!head)return "";
  const acc=head.alter>0?"♯".repeat(head.alter):head.alter<0?"♭".repeat(-head.alter):"";
  return head.step+acc+head.octave;
}
function action(id,label,group,form="none"){return {id,label,group,form};}
export function voicesForStaff(doc,staffId){
  const part=doc.score.staves[staffId]?.part;
  return Object.entries(doc.score.voices).filter(([,voice])=>voice.part===part).map(([id,voice])=>({id,label:voice.label||"声部"}));
}
export function candidateLabel(doc,index,item){
  if(item.kind==="head"&&doc.score.heads[item.objectId]){
    const head=doc.score.heads[item.objectId],voice=doc.score.voices[doc.score.events[head.event]?.voice];
    return pitchName(head)+(voice?.label?" · 声部 "+voice.label:"");
  }
  if(item.kind==="rest")return "休止符";
  if(item.kind==="barline")return "小节线";
  if(item.kind==="mark")return doc.score.marks[item.objectId]?.value.kind==="key"?"调号":"记号";
  return ({tie:"延音线",slur:"连音线",beam:"符梁",tuplet:"连音组"})[item.kind]??item.kind;
}
export function panelFor(doc,index,hit,context={}){
  if(!hit||hit.status==="miss")return {kind:"none",title:"未选中",summary:"点选符头、休止、连线、调号或小节线，或点空白插入。",common:[],more:[],candidates:[]};
  if(hit.status==="blank"){
    const staffId=hit.staffId??Object.keys(doc.score.staves)[0],voices=voicesForStaff(doc,staffId);
    const current=voices.find(v=>v.id===context.voiceId)??(voices.length===1?voices[0]:null);
    const label=doc.score.measures[hit.measureId]?.label,offset=hit.offset?hit.offset.num+"/"+hit.offset.den:"?";
    return {kind:"blank",objectId:null,title:"空白位置",summary:`第 ${label??"?"} 小节，拍位 ${offset}`+(current?" · 声部 "+current.label:" · 请先选择声部"),
      common:[action("addNote","在此加音","common","pitch"),action("addRest","添加休止符","common","duration")],
      more:[],candidates:[],voices,voiceId:current?.id??null,needVoice:!current,measureId:hit.measureId,staffId,offset:hit.offset};
  }
  const candidates=(hit.candidates??[]).map(item=>({objectId:item.objectId,kind:item.kind}));
  const id=hit.objectId,s=doc.score;
  if(hit.kind==="head"&&s.heads[id]){
    const head=s.heads[id],event=s.events[head.event],siblings=index.headsFor(head.event);
    const measure=index.positionOf(head.event)?.measure,label=s.measures[measure]?.label;
    return {kind:"head",objectId:id,title:"符头 "+pitchName(head),summary:`第 ${label??"?"} 小节`+(siblings.length>1?" · 整组时值，改时值会影响同组全部符头":""),
      common:[action("changePitch","改音高","common","pitch"),action("changeDuration","改时值","common","duration"),action("addHead","添加同时音","common","pitch"),action("deleteHead","删除此音","common")],
      more:[action("convertToRest","转为休止","more"),action("setStemUp","符干向上","more"),action("setStemDown","符干向下","more")],
      candidates,measureId:measure,eventId:head.event,staffId:head.staff??event.staff,voiceId:event.voice};
  }
  if(hit.kind==="rest"&&s.events[id]?.kind==="rest"){
    const event=s.events[id],measure=index.positionOf(id)?.measure,label=s.measures[measure]?.label;
    return {kind:"rest",objectId:id,title:"休止符",summary:`第 ${label??"?"} 小节。删休止后留下未知空白。`,
      common:[action("changeDuration","改时值","common","duration"),action("convertToNote","转为音符","common","pitch"),action("deleteEvent","删除","common")],
      more:[],candidates,measureId:measure,eventId:id,staffId:event.staff,voiceId:event.voice};
  }
  if((hit.kind==="tie"||hit.kind==="slur"||hit.kind==="beam"||hit.kind==="tuplet")&&s.relations[id]){
    const rel=s.relations[id],names={tie:"延音线",slur:"连音线",beam:"符梁",tuplet:"连音组"};
    return {kind:hit.kind,objectId:id,title:names[hit.kind],summary:"只处理当前这条关系，不改其他符头。",
      common:[action("unlink","解除","common")],
      more:hit.kind==="beam"?[action("setStemUp","成员符干向上","more")]:[],
      candidates,relationId:id,relation:rel};
  }
  if(hit.kind==="mark"&&s.marks[id]){
    const mark=s.marks[id],kind=mark.value.kind,measure=mark.anchor.measure,label=s.measures[measure]?.label;
    if(kind==="key")return {kind:"key",objectId:id,title:"调号",summary:`第 ${label??"?"} 小节。改调号不自动移调。`,
      common:[action("setKey","修改当前值","common","key"),action("setKeyRange","生效范围","common","range")],
      more:[action("removeHeader","删除此调号","more")],candidates,measureId:measure,staffId:mark.scope.id,mark};
    if(kind==="clef"||kind==="meter")return {kind,objectId:id,title:kind==="clef"?"谱号":"拍号",summary:`第 ${label??"?"} 小节。`,
      common:[action("removeHeader","删除","common")],more:[],candidates,measureId:measure,staffId:mark.scope.id,mark};
    return {kind:"mark",objectId:id,title:"记号",summary:kind,common:[],more:[action("removeMark","删除记号","more")],candidates};
  }
  if(hit.kind==="barline"&&s.measures[id]){
    const label=s.measures[id].label,next=s.measureOrder[s.measureOrder.indexOf(id)+1];
    return {kind:"barline",objectId:id,title:"小节线",summary:`第 ${label} 小节右侧。`,
      common:[action("insertMeasure","在此后插入小节","common"),action("splitMeasure","拆分本小节","common","cut"),...(next?[action("mergeMeasures","与下一小节合并","common")]:[])],
      more:[action("deleteMeasure","删除本小节","more")],candidates,measureId:id,nextMeasureId:next??null};
  }
  return {kind:hit.kind??"unknown",objectId:id,title:"已选中",summary:"此对象暂无常用校对动作。",common:[],more:[],candidates};
}
export function commandFor(panel,actionId,values={}){
  if(panel?.kind==="blank"){
    if(!panel.voiceId||!panel.measureId||!panel.staffId||!panel.offset)return null;
    if(actionId==="addNote")return {kind:"addEvent",eventKind:"noteGroup",measureId:panel.measureId,staffId:panel.staffId,voiceId:panel.voiceId,offset:panel.offset,duration:values.duration,pitches:[values.pitch]};
    if(actionId==="addRest")return {kind:"addEvent",eventKind:"rest",measureId:panel.measureId,staffId:panel.staffId,voiceId:panel.voiceId,offset:panel.offset,duration:values.duration,pitches:[]};
    return null;
  }
  if(!panel?.objectId)return null;
  if(actionId==="changePitch")return {kind:"changePitch",headId:panel.objectId,pitch:values.pitch};
  if(actionId==="addHead")return {kind:"addHead",eventId:panel.eventId,pitch:values.pitch};
  if(actionId==="deleteHead")return {kind:"deleteHead",headId:panel.objectId};
  if(actionId==="changeDuration"&&values.duration)return {kind:"changeDuration",eventId:panel.eventId,
    duration:values.duration,shiftFollowing:values.shiftFollowing===true,dependencyPolicy:"preserve"};
  if(actionId==="convertToRest")return {kind:"convertToRest",eventId:panel.eventId};
  if(actionId==="convertToNote")return {kind:"convertToNote",eventId:panel.eventId,pitches:[values.pitch]};
  if(actionId==="deleteEvent")return {kind:"deleteEvent",eventId:panel.eventId};
  if(actionId==="setStemUp")return {kind:"setStem",eventId:panel.eventId??panel.relation?.members?.[0],direction:"up"};
  if(actionId==="setStemDown")return {kind:"setStem",eventId:panel.eventId,direction:"down"};
  if(actionId==="unlink")return panel.kind==="beam"||panel.kind==="tuplet"?{kind:"removeNotationRelation",relationId:panel.objectId}:{kind:"unlinkRelation",relationId:panel.objectId};
  if(actionId==="setKey"||actionId==="setKeyRange")return {kind:"setHeader",measureId:panel.measureId,staffId:panel.staffId,value:{kind:"key",alterations:values.alterations??[]},range:values.range??"untilNext"};
  if(actionId==="removeHeader")return {kind:"removeHeader",markId:panel.objectId};
  if(actionId==="insertMeasure")return {kind:"insertMeasure",afterId:panel.measureId,label:String(Number(panel.summary.match(/第 (\d+)/)?.[1]??0)+1),length:null,mode:"unknown"};
  if(actionId==="splitMeasure")return values.cut?{kind:"splitMeasure",measureId:panel.measureId,cut:values.cut,rightLabel:values.rightLabel??"",leftMode:"regular",rightMode:"regular"}:null;
  if(actionId==="mergeMeasures")return {kind:"mergeMeasures",firstId:panel.measureId,secondId:panel.nextMeasureId,mode:"regular"};
  if(actionId==="deleteMeasure")return {kind:"deleteMeasure",measureId:panel.measureId};
  return null;
}
