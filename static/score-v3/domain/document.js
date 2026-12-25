import {compatibility} from "./capabilities.js";
import {buildReadIndex} from "../indexes/read-index.js";
import {shapeErrors} from "./shape.js";
import {idTables,referenceErrors} from "./references.js";
const ID=/^[A-Za-z][A-Za-z0-9_.-]{0,95}$/;
export function createEmptySnapshot(id) {
  if(typeof id!=="string"||!ID.test(id))throw Error("Invalid document ID");
  const match=/^obj-([1-9][0-9]*)$/.exec(id);
  const nextId=match?Number(match[1])+1:1;
  if(!Number.isSafeInteger(nextId+4))throw Error("Document ID exceeds allocator range");
  const doc={schemaVersion:3,id,revision:0,identity:{nextId,retiredIds:[]},assets:{},extensions:{},
    score:{parts:{},staves:{},voices:{},measureOrder:[],measures:{},events:{},heads:{},marks:{},relations:{}},
    evidence:{pages:{},runs:{},regions:{},links:[]},provenance:{},pending:{},
    review:{issues:{},confirmations:[]},practice:{annotations:{},sessions:[]}};
  for(const [table,value] of [["parts",{name:"Violin"}],["staves",null],["voices",null],["measures",{label:"1",mode:"unknown",length:null}]]){
    const next=allocateId(doc);doc.identity.nextId=next.nextId;
    if(table==="staves")doc.score.staves[next.id]={part:Object.keys(doc.score.parts)[0],order:1};
    else if(table==="voices")doc.score.voices[next.id]={part:Object.keys(doc.score.parts)[0],label:"1"};
    else doc.score[table][next.id]=value;
    if(table==="measures")doc.score.measureOrder.push(next.id);
  }
  return doc;
}
export function createIdAllocator(doc) {
  const used=new Set([doc.id,...doc.identity.retiredIds,...idTables(doc).flatMap(([,t])=>Object.keys(t))]);
  let nextId=doc.identity.nextId;
  if(!Number.isSafeInteger(nextId)||nextId<1)throw Error("Invalid next ID");
  return Object.freeze({allocate(){
    while(used.has("obj-"+nextId))nextId++;
    if(!Number.isSafeInteger(nextId+1))throw Error("ID space exhausted");
    const id="obj-"+nextId++;
    used.add(id);return {id,nextId};
  }});
}
export function allocateId(doc){return createIdAllocator(doc).allocate();}
export function validateSnapshot(doc,schema) {
  const shape=shapeErrors(doc,schema);
  return shape.length?shape:referenceErrors(doc);
}
function freezeTree(value) {
  if(value&&typeof value==="object"){Object.values(value).forEach(freezeTree);Object.freeze(value);}
  return value;
}
export function openSnapshot(doc,schema) {
  const diagnostics=validateSnapshot(doc,schema);
  if(diagnostics.length) return {document:null,diagnostics,editable:false};
  const document=freezeTree(JSON.parse(JSON.stringify(doc)));
  return {document,index:buildReadIndex(document),diagnostics,compatibility:compatibility(document),editable:false}; // No commands or write permission in S1.
}
