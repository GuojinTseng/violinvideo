// An isolated IndexedDB namespace, never the V2 localStorage key.
// Only test/development databases are permitted until client acceptance.
export const STORE_NAMES=Object.freeze(["heads","snapshots","assets","stages","commits"]);
const TEST_PREFIX="xianjian.score.v3.test.";
function checkName(name){
  if(typeof name!=="string"||!name.startsWith(TEST_PREFIX)||name.length>160||name.length===TEST_PREFIX.length)
    throw Error("Only isolated V3 test database names are currently allowed");
}
function requestPromise(request){
  return new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error??Error("IndexedDB request failed"));
  });
}
export async function openIndexedDb(name,{factory=globalThis.indexedDB}={}){
  checkName(name);
  if(!factory)throw Error("IndexedDB unavailable in this client");
  const database=await new Promise((resolve,reject)=>{
    let abandoned=false;
    const request=factory.open(name,1);
    request.onupgradeneeded=event=>{
      const db=request.result;
      if(event.oldVersion!==0){request.transaction.abort();return;}
      for(const store of STORE_NAMES)db.createObjectStore(store);
    };
    request.onblocked=()=>{abandoned=true;reject(Error("IndexedDB upgrade blocked by another connection"));};
    request.onerror=()=>reject(request.error??Error("IndexedDB open failed"));
    request.onsuccess=()=>{
      if(abandoned){request.result.close();return;}
      const db=request.result;
      if(STORE_NAMES.some(s=>!db.objectStoreNames.contains(s))){db.close();reject(Error("Unexpected database schema"));return;}
      resolve(db);
    };
  });
  let closed=false;
  const close=()=>{if(!closed){closed=true;database.close();}};
  database.onversionchange=close;
  // Work must await only transaction requests. Hashes, validation and other
  // asynchronous tasks happen outside the transaction, never between requests.
  async function run(names,mode,work){
    if(closed)throw Error("IndexedDB connection closed");
    const tx=database.transaction(names,mode);
    const complete=new Promise((resolve,reject)=>{
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(tx.error??Error("IndexedDB transaction aborted"));
      // Request errors abort by default; no preventDefault or silent retry.
    });
    // Attach rejection handler immediately (including early aborts).
    complete.catch(()=>{});
    const store=name=>tx.objectStore(name);
    const api={
      get:(name,key)=>requestPromise(store(name).get(key)),
      getAll:name=>requestPromise(store(name).getAll()),
      add:(name,key,value)=>requestPromise(store(name).add(value,key)),
      put:(name,key,value)=>requestPromise(store(name).put(value,key)),
      delete:(name,key)=>requestPromise(store(name).delete(key))
    };
    try{
      const result=await work(api);
      await complete; // Never acknowledge a successful request as committed.
      return result;
    }catch(error){
      try{tx.abort();}catch{} // Already completed or aborted.
      await complete.catch(()=>{});
      throw error;
    }
  }
  return Object.freeze({name,run,close});
}
