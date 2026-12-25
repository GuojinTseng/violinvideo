// Read-only score inspection. Findings never write the snapshot, never
// confirm a bar, and never invent rests for unknown time.
import {validateSnapshot} from "../domain/document.js";
import {buildReadIndex} from "../indexes/read-index.js";
import {inspectMeasure} from "../indexes/measure-inspection.js";
import {contextAt} from "../layout/context.js";
import {validRelation} from "../commands/relations.js";
import {validateBeam} from "../commands/notation.js";
import {add,compare,durationValue,multiply,ZERO} from "../fraction.js";
import {layoutScore} from "../layout/index.js";
const GRADES=["structure","repair","review","suggestion"];
const LEVEL={structure:"error",repair:"error",review:"review",suggestion:"hint"};
const ACTIONS={
  "rhythm.unknown-gap":[{kind:"addEvent",label:"补休止"}],
  "rhythm.overlap":[{kind:"moveEvent",label:"分开重叠"}],
  "rhythm.overfull":[{kind:"changeDuration",label:"缩短时值"}],
  "relation.tie":[{kind:"removeNotationRelation",label:"解除延音"},{kind:"setArc",label:"重选端点"}],
  "relation.beam":[{kind:"removeNotationRelation",label:"解除符梁"}],
  "relation.tuplet-ratio":[{kind:"setTuplet",label:"改正连音比例"}],
  "relation.repeat-unclosed":[{kind:"setRepeat",label:"闭合反复"}],
  "relation.jump-target":[{kind:"setJump",label:"指定跳转目标"}],
  "pitch.unison":[{kind:"changePitch",label:"核对同音"}],
  "context.unknown":[{kind:"setHeader",label:"补谱号或调号"}],
  "evidence.missing":[{kind:"linkEvidence",label:"补定位"}],
  "recognition.truncated":[{kind:"reviewSource",label:"核对照原稿"}],
  "recognition.duplicate":[{kind:"reviewSource",label:"核对重复候选"}],
  "layout.conflict":[{kind:"reviewLayout",label:"查看排版冲突"}]
};
const STORED={
  "migration.source-truncated":["recognition.truncated","识别结果被标记为截断"],
  "migration.duplicate-note-id":["recognition.duplicate","识别候选有重复编号"]
};
function pack(findings){
  const ordered=findings.slice().sort((a,b)=>GRADES.indexOf(a.grade)-GRADES.indexOf(b.grade)||(a.locate.measureId??"").localeCompare(b.locate.measureId??"")||(a.rule<b.rule?-1:a.rule>b.rule?1:0)||(a.id<b.id?-1:1));
  const byId=new Map(ordered.map(f=>[f.id,f]));
  return Object.freeze({findings:Object.freeze(ordered),byId,next(id){const i=ordered.findIndex(f=>f.id===id);return i<0?ordered[0]??null:ordered[i+1]??null;}});
}
function finding(rule,grade,scope,targets,locate,message,evidence,recheck,measures=[]){
  const sorted=[...new Set(targets)].sort();
  return {id:rule+":"+sorted.join(","),rule,grade,level:LEVEL[grade],scope,targets:sorted,regions:[],locate,measures:[...new Set(measures.filter(Boolean))].sort(),message,evidence,actions:ACTIONS[rule]??[],recheck};
}
function accepted(doc,rule,targets){
  const key=rule+":"+[...targets].sort().join(",");
  return Object.values(doc.review.issues).some(issue=>issue.state==="accepted"&&issue.rule+":"+[...issue.targets].sort().join(",")===key);
}
function boundaryOrder(index,boundary){
  const ord=index.measureOrdinal(boundary?.measure);
  return ord===null?null:{ord,side:boundary.side==="left"?0:1};
}
function anchorMeasure(doc,index,anchor){
  if(!anchor)return null;
  if(anchor.kind==="time"||anchor.kind==="boundary")return index.measureOrdinal(anchor.measure)===null?null:anchor.measure;
  if(anchor.kind==="event")return index.positionOf(anchor.id)?.measure??null;
  if(anchor.kind==="head")return index.positionOf(doc.score.heads[anchor.id]?.event)?.measure??null;
  return null;
}
function structureFindings(diagnostics){
  return diagnostics.map(d=>finding("structure."+(d.code??"invalid"),"structure",{kind:"score"},[],{measureId:null},d.message??"结构错误",{path:d.path??"",code:d.code??"invalid"},"快照结构变化"));
}
export function inspectScore(docOrBase,options={}){
  const doc=docOrBase.document??docOrBase;
  if(options.schema){
    const diagnostics=validateSnapshot(doc,options.schema);
    if(diagnostics.length)return pack(structureFindings(diagnostics));
  }
  const index=docOrBase.index??buildReadIndex(doc),s=doc.score,out=[];
  const scope=options.measures?new Set(options.measures):null;
  const seen=new Set();
  const push=item=>{
    if(seen.has(item.id)||accepted(doc,item.rule,item.targets))return;
    if(scope&&!item.measures.some(id=>scope.has(id)))return;
    seen.add(item.id);out.push(Object.freeze(item));
  };
  const measureOf=id=>s.measures[id]?id:index.positionOf(s.heads[id]?.event??id)?.measure??null;
  for(const measureId of s.measureOrder){
    if(scope&&!scope.has(measureId))continue;
    const view=inspectMeasure({document:doc,index},measureId);
    for(const voice of view.voices){
      const locate={measureId,voiceId:voice.voiceId},targets=voice.events.filter(e=>!e.grace).map(e=>e.id);
      const use=targets.length?targets:[measureId];
      if(voice.gaps.length)push(finding("rhythm.unknown-gap","review",{kind:"voice",id:voice.voiceId,measureId},use,locate,"声部里有未写明的空白",{gaps:voice.gaps},"本声部时值或小节长度变化",[measureId]));
      if(voice.overlaps.length)push(finding("rhythm.overlap","review",{kind:"voice",id:voice.voiceId,measureId},voice.overlaps,locate,"同一声部的占时区间重叠",{events:voice.overlaps},"本声部时值或位置变化",[measureId]));
      if(voice.overfull)push(finding("rhythm.overfull","review",{kind:"voice",id:voice.voiceId,measureId},use,locate,"声部内容超过已声明的小节长度",{length:view.length},"本声部时值或小节长度变化",[measureId]));
      const at=new Map();
      for(const id of voice.events.filter(e=>!e.grace).map(e=>e.id)){
        const pos=index.positionOf(id);if(!pos?.offset)continue;
        for(const hid of index.headsFor(id)){
          const h=s.heads[hid],k=pos.offset.num+"/"+pos.offset.den+"|"+h.step+h.octave+":"+h.alter;
          if(!at.has(k))at.set(k,[]);at.get(k).push(hid);
        }
      }
      for(const ids of at.values())if(ids.length>1)push(finding("pitch.unison","review",{kind:"voice",id:voice.voiceId,measureId},ids,locate,"同一声部、同一拍上有相同音高",{heads:ids},"音高、起拍或声部变化",[measureId]));
    }
    for(const staff of Object.keys(s.staves)){
      const events=index.eventsInMeasure(measureId).filter(id=>s.events[id].staff===staff||index.headsFor(id).some(h=>(s.heads[h].staff??s.events[id].staff)===staff));
      if(!events.length)continue;
      const ctx=contextAt(doc,index,staff,measureId,ZERO);
      if(ctx.unknown.clef||ctx.unknown.key)push(finding("context.unknown","review",{kind:"staff",id:staff,measureId},[staff,measureId],{measureId,staffId:staff},ctx.unknown.clef?"谱号上下文不明":"调号上下文不明",{clef:ctx.unknown.clef,key:ctx.unknown.key},"谱号或调号变化",[measureId]));
    }
    const bare=index.eventsInMeasure(measureId).flatMap(id=>index.headsFor(id)).filter(id=>!index.regionsFor(id).length);
    if(bare.length)push(finding("evidence.missing","suggestion",{kind:"measure",id:measureId},bare,{measureId},"这些符头没有原图定位",{count:bare.length},"证据链接变化",[measureId]));
  }
  for(const [id,issue] of Object.entries(doc.review.issues)){
    if(issue.state!=="open")continue;
    const mapped=STORED[issue.rule];
    if(!mapped&&!issue.rule.startsWith("migration."))continue;
    const rule=mapped?.[0]??"recognition."+issue.rule.slice("migration.".length);
    const targets=issue.targets.length?issue.targets:[id];
    const measures=targets.map(measureOf).filter(Boolean);
    push(finding(rule,issue.level==="hint"?"suggestion":issue.level==="error"?"repair":"review",{kind:"issue",id},targets,{measureId:measures[0]??null},mapped?.[1]??issue.reason,{issueId:id,sourceRule:issue.rule},"来源证据或对应目标变化",measures));
  }
  if(options.layout!==false){
    const scene=options.scene??layoutScore(doc,{index,width:options.width??720});
    for(const conflict of scene.conflicts){
      const targets=(conflict.targets??[]).filter(id=>typeof id==="string");
      const measures=targets.map(measureOf).filter(Boolean);
      const item=finding("layout.conflict","suggestion",{kind:"layout",code:conflict.code},targets.length?targets:measures,{measureId:measures[0]??null},conflict.message??"排版冲突",{code:conflict.code,fallback:conflict.fallback??null},"排版宽度或记号位置变化",measures);
      item.id+=":"+conflict.code;push(item);
    }
  }
  for(const [id,r] of Object.entries(s.relations)){
    if(r.kind==="tie"||r.kind==="beam"){
      const message=r.kind==="tie"?validRelation({document:doc,index},r,id):validateBeam({document:doc,index},r,id);
      if(!message)continue;
      const targets=r.kind==="tie"?[r.start.id,r.end.id]:r.members;
      const measures=targets.map(measureOf);
      push(finding(r.kind==="tie"?"relation.tie":"relation.beam","repair",{kind:"relation",id},targets,{measureId:measures[0]??null},message,{relationId:id},r.kind==="tie"?"延音端点或音高变化":"符梁成员或时值变化",measures));
    }else if(r.kind==="tuplet"&&r.members.every(m=>m.kind==="event")){
      const measureId=index.positionOf(r.members[0].id)?.measure??null;
      const durations=r.members.map(m=>s.events[m.id]?.duration);
      if(durations.every(d=>d?.kind==="written")){
        const sum=durations.reduce((n,d)=>add(n,durationValue(d)),ZERO);
        if(compare(sum,multiply(r.unit,{num:String(r.actual),den:"1"}))!==0)push(finding("relation.tuplet-ratio","repair",{kind:"relation",id},r.members.map(m=>m.id),{measureId},"连音组书写时值总和不等于实际计数乘单位",{actual:r.actual,normal:r.normal,unit:r.unit},"连音组成员或书写时值变化",[measureId]));
      }
    }else if(r.kind==="repeat"){
      const a=boundaryOrder(index,r.start),b=boundaryOrder(index,r.end);
      if(!a||!b||a.ord>b.ord||a.ord===b.ord&&a.side>=b.side){
        const measureId=r.start?.measure??null;
        push(finding("relation.repeat-unclosed","repair",{kind:"relation",id},[r.start.measure,r.end.measure].filter(Boolean),{measureId},"反复没有从左到右闭合",{passes:r.passes},"反复边界变化",[measureId,r.end?.measure]));
      }
    }else if(r.kind==="jump"){
      const start=anchorMeasure(doc,index,r.start),end=anchorMeasure(doc,index,r.end);
      const same=start&&start===end&&r.start.kind==="time"&&r.end.kind==="time"&&r.start.offset.num===r.end.offset.num&&r.start.offset.den===r.end.offset.den;
      if(!end||same){
        push(finding("relation.jump-target","repair",{kind:"relation",id},[start,end].filter(Boolean),{measureId:start},"跳转没有可用的目标",{instruction:r.instruction},"跳转端点变化",[start,end]));
      }
    }
  }
  return pack(out);
}
