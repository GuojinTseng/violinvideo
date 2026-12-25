// A deliberately narrow reader for this project's trusted JSON Schema vocabulary.
// Not a general-purpose JSON Schema implementation. Unknown keywords fail closed.
// The offline Draft202012Validator remains the independent contract checker.
const supported = new Set(["$schema","$defs","title","$ref","type","const","enum","oneOf","properties","required","additionalProperties","propertyNames","items","minItems","maxItems","uniqueItems","minimum","maximum","pattern","maxLength"]);
const object = v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const pointer = (p,k)=>p+"/"+String(k).replaceAll("~","~0").replaceAll("/","~1");
const error=(path,message)=>({code:"shape",path,message});
function checkSchema(schema) {
  const visit=s=>{
    for(const key of Object.keys(s))if(!supported.has(key))throw Error("Unsupported schema keyword: "+key);
    for(const group of [s.$defs,s.properties])if(group)for(const child of Object.values(group))visit(child);
    for(const child of s.oneOf??[])visit(child);
    for(const child of [s.items,s.propertyNames,s.additionalProperties])if(object(child))visit(child);
    if(s.$ref&&(!/^#\/\$defs\/[A-Za-z]+$/.test(s.$ref)||Object.keys(s).length!==1))throw Error("Unsupported schema reference or sibling");
    if(s.oneOf&&Object.keys(s).length!==1)throw Error("Unsupported oneOf sibling");
  };
  visit(schema);
}
export function jsonBounds(value) {
  // Input is JSON data, not arbitrary application objects. Limits prevent
  // adversarial recursion/large opaque payloads before cloning or validation.
  const stack=[[value,"",0,false]],ancestors=new WeakSet();
  let nodes=0,chars=0;
  while(stack.length){
    const [v,p,depth,exit]=stack.pop();
    if(exit){ancestors.delete(v);continue;}
    if(++nodes>2000000||depth>48||chars>64*1024*1024)return error(p,"JSON exceeds safety budget");
    if(v===null||typeof v==="boolean")continue;
    if(typeof v==="string"){chars+=v.length;continue;}
    if(typeof v==="number"){if(!Number.isFinite(v))return error(p,"Non-finite number");continue;}
    if(typeof v!=="object"||ancestors.has(v))return error(p,"Not an independent JSON tree");
    if(!Array.isArray(v)&&![Object.prototype,null].includes(Object.getPrototypeOf(v)))return error(p,"Non-JSON object");
    const fields=Object.entries(v);
    if(Array.isArray(v)&&(fields.length!==v.length||fields.some(([k],i)=>k!==String(i))))return error(p,"Sparse or decorated array");
    ancestors.add(v);stack.push([v,p,depth,true]);
    for(const [key,child] of fields){
      chars+=key.length;stack.push([child,pointer(p,key),depth+1,false]);
    }
  }
  return chars>64*1024*1024?error("","JSON exceeds safety budget"):null;
}
export function shapeErrors(value,schema) {
  checkSchema(schema);
  const check=(v,s,p,out)=>{
    if(s.$ref){const def=schema.$defs[s.$ref.split("/").at(-1)];if(!def)throw Error("Schema definition missing");return check(v,def,p,out);}
    if(s.oneOf){
      const branches=s.oneOf.map(b=>{const problems=[];check(v,b,p,problems);return problems;});
      const matches=branches.filter(b=>!b.length).length;
      if(matches!==1){
        if(matches===0){const best=branches.sort((a,b)=>a.length-b.length)[0];out.push(...best);}
        else out.push(error(p,"Ambiguous schema alternative"));
      }
      return;
    }
    const type=s.type;
    if(type){
      const ok=type==="object"?object(v):type==="array"?Array.isArray(v):type==="null"?v===null:type==="integer"?Number.isSafeInteger(v):typeof v===type;
      if(!ok){out.push(error(p,"Expected "+type));return;}
    }
    if(Object.hasOwn(s,"const")&&v!==s.const)out.push(error(p,"Unexpected value"));
    if(s.enum&&!s.enum.includes(v))out.push(error(p,"Unknown value"));
    if(typeof v==="number"&&((s.minimum!==undefined&&v<s.minimum)||(s.maximum!==undefined&&v>s.maximum)))out.push(error(p,"Number outside range"));
    if(typeof v==="string"){
      if(s.maxLength!==undefined&&v.length>s.maxLength&&(v.length>s.maxLength*2||Array.from(v).length>s.maxLength))out.push(error(p,"String too long"));
      if(s.pattern&&!new RegExp(s.pattern,"u").test(v))out.push(error(p,"Invalid string"));
    }
    if(Array.isArray(v)){
      if((s.minItems!==undefined&&v.length<s.minItems)||(s.maxItems!==undefined&&v.length>s.maxItems))out.push(error(p,"Array length outside range"));
      if(s.uniqueItems&&new Set(v.map(x=>JSON.stringify(x))).size!==v.length)out.push(error(p,"Duplicate array member"));
      if(s.items)v.forEach((x,i)=>check(x,s.items,pointer(p,i),out));
    }else if(object(v)){
      for(const key of s.required??[])if(!Object.hasOwn(v,key))out.push(error(pointer(p,key),"Missing field"));
      for(const [key,x] of Object.entries(v)){
        if(s.propertyNames)check(key,s.propertyNames,pointer(p,key),out);
        if(s.properties&&Object.hasOwn(s.properties,key))check(x,s.properties[key],pointer(p,key),out);
        else if(s.additionalProperties===false)out.push(error(pointer(p,key),"Unknown field"));
        else if(object(s.additionalProperties))check(x,s.additionalProperties,pointer(p,key),out);
      }
    }
  };
  const bounded=jsonBounds(value);if(bounded)return[bounded];
  const out=[];check(value,schema,"",out);return out;
}
