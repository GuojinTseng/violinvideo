// Disposable SVG for the isolated layout preview. No editor, save, or
// playback objects escape this renderer.
const esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
function beamSlab(p){
  const dx=p.x2-p.x1,dy=p.y2-p.y1,len=Math.hypot(dx,dy)||1,nx=-dy/len*1.7,ny=dx/len*1.7;
  return `M${p.x1+nx} ${p.y1+ny}L${p.x2+nx} ${p.y2+ny}L${p.x2-nx} ${p.y2-ny}L${p.x1-nx} ${p.y1-ny}Z`;
}
export function sceneSVG(scene,{selected=null}={}){
  const w=scene.width,h=scene.height;
  let svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="V3 排版预览">`;
  for(const system of scene.systems){
    for(const band of system.staffBands){
      for(let i=0;i<5;i++)svg+=`<path d="M12 ${band.staffTop+i*10}H${w-12}" stroke="#89909c" fill="none"/>`;
    }
  }
  for(const p of scene.primitives){
    if(p.kind==="head"){
      svg+=`<ellipse class="score-note-head" data-head="${esc(p.objectId)}" cx="${p.box.x+p.box.w/2}" cy="${p.box.y+p.box.h/2}" rx="${p.grace?4:6}" ry="${p.grace?3.5:5}" fill="#242833"/>`;
      if(selected===p.objectId||p.selected)svg+=`<rect class="score-selection" x="${p.box.x-2}" y="${p.box.y-2}" width="${p.box.w+4}" height="${p.box.h+4}" fill="none" stroke="#3b6ea5"/>`;
    }else if(p.kind==="stem")svg+=`<path class="score-note-stem" data-direction="${p.up?"up":"down"}" d="M${p.x} ${p.y1}V${p.y2}" stroke="#242833" fill="none"/>`;
    else if(p.kind==="beam")svg+=`<path class="score-note-beam" data-level="${p.level}"${p.hook?' data-hook="true"':""}${p.continuation?' data-continuation="true"':""}${p.fan&&p.fan!=="none"?` data-fan="${p.fan}"`:""} d="${beamSlab(p)}" fill="#242833"/>`;
    else if(p.kind==="accidental")svg+=`<text x="${p.x}" y="${p.y+4}" font-size="14" fill="#242833">${esc(p.text)}</text>`;
    else if(p.kind==="dot")svg+=`<circle cx="${p.x}" cy="${p.y}" r="1.6" fill="#242833"/>`;
    else if(p.kind==="rest")svg+=`<rect x="${p.box.x}" y="${p.box.y}" width="${p.box.w}" height="${p.box.h}" fill="#242833"/>`;
    else if(p.kind==="tie"||p.kind==="slur")svg+=`<path class="score-${p.kind}" data-relation="${esc(p.objectId)}"${p.continuation?' data-continuation="true"':""} d="M${p.x1} ${p.y1}Q${p.cx} ${p.cy} ${p.x2} ${p.y2}" stroke="#242833" fill="none"/>`;
    else if(p.kind==="tuplet")svg+=`<path d="M${p.x1} ${p.y}H${p.x2}" stroke="#242833" fill="none"/><text x="${(p.x1+p.x2)/2}" y="${p.y-2}" font-size="11" text-anchor="middle">${p.number==="hide"?"":p.actual}</text>`;
    else if(p.kind==="hairpin"){
      const open=p.symbol!=="diminuendo"&&p.direction!=="down";
      svg+=`<path class="score-hairpin" data-relation="${esc(p.objectId)}" d="M${p.x1} ${open?p.y:p.y-6}L${p.x2} ${open?p.y-6:p.y}M${p.x1} ${open?p.y:p.y+6}L${p.x2} ${open?p.y+6:p.y}" stroke="#242833" fill="none"/>`;
    }else if(p.kind==="octave")svg+=`<path class="score-octave" data-relation="${esc(p.objectId)}" d="M${p.x1} ${p.y}H${p.x2}" stroke="#242833" stroke-dasharray="4 3" fill="none"/><text x="${p.x1}" y="${p.y-2}" font-size="11">${esc(p.symbol||"8va")}</text>`;
    else if(p.kind==="alternation")svg+=`<path class="score-alternation" data-relation="${esc(p.objectId)}" d="M${(p.x1+p.x2)/2-5} ${p.y-6}L${(p.x1+p.x2)/2+5} ${p.y+2}M${(p.x1+p.x2)/2-5} ${p.y-1}L${(p.x1+p.x2)/2+5} ${p.y+7}" stroke="#242833" fill="none"/>`;
    else if(p.kind==="tremolo")svg+=`<path class="score-tremolo" data-mark="${esc(p.objectId)}" d="M${p.x1} ${p.y1}L${p.x2} ${p.y2}" stroke="#242833" stroke-width="1.6" fill="none"/>`;
    else if(p.kind==="mark")svg+=`<text data-mark="${esc(p.objectId)}" x="${p.x}" y="${p.y}" font-size="12" text-anchor="middle">${esc(p.symbol||p.mark)}</text>`;
    else if(p.kind==="header")svg+=`<text x="${p.x}" y="${p.y}" font-size="11" fill="#586258">${esc(p.text)}</text>`;
    else if(p.kind==="practice")svg+=`<text x="${p.x}" y="${p.y}" font-size="11" fill="#365d50">${esc(p.text)}</text>`;
    else if(p.kind==="flag")svg+=`<path class="score-note-flag" d="M${p.x} ${p.y}q8 6 2 14" stroke="#242833" fill="none"/>`;
  }
  if(scene.conflicts.length)svg+=`<desc>${esc(scene.conflicts.map(c=>c.message).join("；"))}</desc>`;
  return svg+"</svg>";
}
