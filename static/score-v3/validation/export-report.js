// Export stays available for incomplete drafts. A complete export still
// reports remaining findings and unconfirmed scopes instead of a single stamp.
import {inspectScore} from "./inspect.js";
export function buildExportReport(docOrBase,options={}){
  const doc=docOrBase.document??docOrBase,index=docOrBase.index;
  const report=inspectScore(index?{document:doc,index}:doc,{schema:options.schema,layout:options.layout!==false});
  const confirmed=new Set(doc.review.confirmations.map(item=>item.measure+":"+item.scope));
  const measures=doc.score.measureOrder.map(id=>({
    measureId:id,label:doc.score.measures[id]?.label??"",
    rhythm:confirmed.has(id+":rhythm"),notation:confirmed.has(id+":notation")
  }));
  const blocking=report.findings.filter(item=>item.grade==="structure"||item.grade==="repair"||item.grade==="review");
  const complete=measures.every(item=>item.rhythm&&item.notation)&&blocking.length===0;
  return Object.freeze({
    complete,requestedComplete:!!options.complete,
    findings:report.findings.map(item=>({id:item.id,rule:item.rule,grade:item.grade,message:item.message,measures:item.measures})),
    measures,blocking:blocking.length,
    summary:complete?"全部小节已确认，当前没有待修复或待核对项。":
      `草稿可导出。未确认小节 ${measures.filter(item=>!item.rhythm||!item.notation).length}，待处理 ${blocking.length} 项。`
  });
}
