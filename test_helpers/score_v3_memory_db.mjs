import {STORE_NAMES} from "../static/score-v3/storage/indexed-db.js";
// A test-only transaction adapter. Serializes transactions and commits a
// cloned write set atomically. No claim that this simulates browser-specific
// quota accounting, lifecycle or IndexedDB event scheduling.
export function memoryDatabase(){
  let stores=new Map(STORE_NAMES.map(n=>[n,new Map()])),tail=Promise.resolve(),fault=null;
  const writes=new Map();
  const key=k=>JSON.stringify(k);
  const clone=v=>v===undefined?undefined:structuredClone(v);
  function inject(predicate,name="QuotaExceededError"){
    fault={predicate,name};
  }
  function fail(op,store,k){
    if(fault?.predicate(op,store,k)){
      const err=new Error("Injected transaction failure: "+op+" "+store);err.name=fault.name;fault=null;throw err;
    }
  }
  function connect(){
    let closed=false;
    return {close(){closed=true;},run(names,mode,work){
      if(closed)return Promise.reject(Error("Connection closed"));
      const job=tail.then(async()=>{
        const rw=mode==="readwrite";
        const tables=rw?new Map(names.map(n=>[n,new Map([...stores.get(n)].map(([k,v])=>[k,clone(v)]))])):new Map(names.map(n=>[n,stores.get(n)]));
        const changed=[];
        const table=n=>{if(!tables.has(n))throw Error("Store not in transaction");return tables.get(n);};
        const write=(op,n,k,v)=>{
          if(!rw)throw Error("Readonly transaction");
          fail(op,n,k);const t=table(n),q=key(k);
          if(op==="add"&&t.has(q))throw Error("ConstraintError");
          if(op==="delete")t.delete(q);else t.set(q,clone(v));
          changed.push(n);
        };
        const api={
          get:async(n,k)=>clone(table(n).get(key(k))),
          getAll:async n=>[...table(n).values()].map(clone),
          add:async(n,k,v)=>write("add",n,k,v),put:async(n,k,v)=>write("put",n,k,v),
          delete:async(n,k)=>write("delete",n,k)
        };
        const result=await work(api);
        if(rw){
          fail("complete","transaction",null);
          for(const [n,t] of tables)stores.set(n,t);
          for(const n of changed)writes.set(n,(writes.get(n)??0)+1);
        }
        return result;
      });
      tail=job.catch(()=>{});return job;
    }};
  }
  return {connect,inject,writes,count:n=>stores.get(n).size,
    // Corruption injection is deliberately outside the production repository.
    corrupt:(n,k,transform)=>{const t=stores.get(n),q=key(k);t.set(q,transform(clone(t.get(q))));},
    remove:(n,k)=>stores.get(n).delete(key(k))};
}
