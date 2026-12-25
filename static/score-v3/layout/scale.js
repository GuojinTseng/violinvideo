// Zoom scales derived geometry only. Notation time and stored relations stay
// unchanged; hit testing uses the same scaled coordinates as drawing.
const NUM=new Set(["x","y","w","h","x1","y1","x2","y2","cx","cy","left","right","top","bottom","staffTop","staffBottom","midY","width","height"]);
function scaleBox(b,z){return b?{x:b.x*z,y:b.y*z,w:b.w*z,h:b.h*z}:b;}
function scaleItem(item,z){
  if(!item||typeof item!=="object")return item;
  if(Array.isArray(item))return item.map(x=>scaleItem(x,z));
  const out={};
  for(const [k,v] of Object.entries(item)){
    if(k==="box")out[k]=scaleBox(v,z);
    else if(NUM.has(k)&&typeof v==="number")out[k]=v*z;
    else if(v&&typeof v==="object")out[k]=scaleItem(v,z);
    else out[k]=v;
  }
  return out;
}
export function scaleScene(scene,zoom){
  const z=Number(zoom);
  if(!Number.isFinite(z)||z===1)return scene;
  return scaleItem(scene,z);
}
