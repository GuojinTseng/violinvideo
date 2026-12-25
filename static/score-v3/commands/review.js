// Review confirmations and accepted exceptions. No automatic confirm, and
// suggestions never block. Content edits still invalidate by measure.
import {createIdAllocator} from "../domain/document.js";
import {inspectScore} from "../validation/inspect.js";
import {layoutScore} from "../layout/index.js";
const own=(o,k)=>Object.hasOwn(o,k);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const blocked=message=>({status:"blocked",message});
const keys=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&same(Object.keys(o).sort(),k.split(" ").sort());
const RHYTHM_RULE=/^(rhythm|pitch|context)\./;
export function isReviewCommand(c){return c?.kind==="confirmMeasure"||c?.kind==="acceptFinding";}
export function normalizeReviewCommand(c){
  if(c?.kind==="confirmMeasure"&&keys(c,"kind measureId scope")&&typeof c.measureId==="string"&&["rhythm","notation"].includes(c.scope))
    return {kind:c.kind,measureId:c.measureId,scope:c.scope};
  if(c?.kind==="acceptFinding"&&keys(c,"kind reason rule targets")&&typeof c.rule==="string"&&c.rule.length>0&&c.rule.length<=128&&
     typeof c.reason==="string"&&c.reason.length>0&&c.reason.length<=512&&Array.isArray(c.targets)&&c.targets.length<=128&&
     c.targets.every(id=>typeof id==="string"&&id.length>0&&id.length<=96)&&new Set(c.targets).size===c.targets.length)
    return {kind:c.kind,rule:c.rule,targets:[...c.targets].sort(),reason:c.reason};
  return null;
}
function findingKey(rule,targets){return rule+":"+[...targets].sort().join(",");}
function blockers(doc,index,measureId,scope){
  const report=inspectScore({document:doc,index},{layout:false});
  const hits=report.findings.filter(item=>item.grade==="repair"||item.grade==="review");
  if(scope==="rhythm")return hits.filter(item=>RHYTHM_RULE.test(item.rule)&&item.measures.includes(measureId));
  const local=hits.filter(item=>!item.measures.length||item.measures.includes(measureId));
  const scene=layoutScore(doc,{index,width:720,showPractice:false});
  const unsupported=scene.unsupported.filter(item=>{
    const rel=doc.score.relations[item.id];
    if(!rel)return true;
    const members=rel.kind==="beam"?rel.members:rel.kind==="tuplet"?rel.members.map(m=>m.id):rel.kind==="grace"?rel.members:[];
    return members.some(id=>index.positionOf(id)?.measure===measureId);
  });
  return [...local,...unsupported.map(item=>({rule:"unsupported."+item.kind,message:item.reason,grade:"repair"}))];
}
export function planReviewChange(base,c){
  const doc=base.document,index=base.index,s=doc.score;
  if(c.kind==="confirmMeasure"){
    if(!own(s.measures,c.measureId))return blocked("Unknown measure");
    if(doc.review.confirmations.some(item=>item.measure===c.measureId&&item.scope===c.scope))return {status:"unchanged"};
    if(c.scope==="notation"&&!doc.review.confirmations.some(item=>item.measure===c.measureId&&item.scope==="rhythm"))
      return blocked("Confirm pitch and rhythm before original notation");
    const open=blockers(doc,index,c.measureId,c.scope);
    if(open.length)return blocked(c.scope==="rhythm"?"Resolve or accept pitch and rhythm findings first":"Resolve remaining notation findings first");
    const after=[...doc.review.confirmations,{measure:c.measureId,scope:c.scope,revision:doc.revision+1}];
    return {status:"planned",changes:[{kind:"confirmations",id:"confirmations",before:doc.review.confirmations,after}],affectedMeasures:[],relationIds:[],warnings:[],nextId:doc.identity.nextId};
  }
  if(c.kind==="acceptFinding"){
    const report=inspectScore({document:doc,index},{layout:false});
    const hit=report.findings.find(item=>findingKey(item.rule,item.targets)===findingKey(c.rule,c.targets));
    if(!hit)return blocked("No matching open finding");
    if(hit.grade!=="review")return blocked("Only review findings can be marked as original");
    const storedId=hit.evidence?.issueId??(hit.scope?.kind==="issue"?hit.scope.id:null);
    if(storedId&&doc.review.issues[storedId]?.state==="open"){
      const before=doc.review.issues[storedId];
      return {status:"planned",changes:[{kind:"issue",id:storedId,before,after:{...before,state:"accepted",reason:c.reason,revision:doc.revision+1}}],affectedMeasures:[],relationIds:[],warnings:[],nextId:doc.identity.nextId};
    }
    if(Object.values(doc.review.issues).some(issue=>issue.state==="accepted"&&findingKey(issue.rule,issue.targets)===findingKey(c.rule,c.targets)))
      return {status:"unchanged"};
    const scoreIds=new Set(["parts","staves","voices","measures","events","heads","marks","relations"].flatMap(table=>Object.keys(s[table])));
    const targets=[...c.targets].filter(id=>scoreIds.has(id)).sort();
    const alloc=createIdAllocator(doc),issued=alloc.allocate();
    const issue={rule:c.rule,level:"review",targets,regions:[],state:"accepted",reason:c.reason,revision:doc.revision+1};
    return {status:"planned",changes:[{kind:"issue",id:issued.id,before:null,after:issue}],affectedMeasures:[],relationIds:[],warnings:[],nextId:issued.nextId};
  }
  return blocked("Unsupported review command");
}
