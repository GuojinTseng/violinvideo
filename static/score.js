import {practiceWindow, microphone, bindMicrophoneSource} from "./tuner.js";
import {ScoreEditor, pitchInfo, parsePitchName, flagCount, beamDirection, staffBottom, meterLength, DURATIONS, VIOLIN_MARKS, annotationLabels, RANGE_TYPES} from "./score-editor.js";
import {ScorePlayer, playbackPlan, pureFifthHz} from "./score-playback.js";
import {practiceFrame,summarizePractice,practiceTraceSVG,recurringPractice} from "./score-practice.js";
import {saveStandaloneScore} from "./score-book.js";

let opened, openedMode, closeOpened;
const DRAFT="xianjian.score.draft.v2";
const esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
// Local help is intentionally separate from status/error messages.
const scoreHelp=(label,description,extra="")=>`<button type="button" class="score-help-trigger ${extra}" aria-label="${esc(label)}说明" aria-expanded="false" data-help="${esc(description)}">!</button>`;
function installScoreHelp(panel,body,cleanups){
  const tip=document.createElement("div");tip.className="score-help-popover";tip.setAttribute("popover","manual");tip.setAttribute("role","tooltip");tip.hidden=true;panel.append(tip);
  let active=null,pinned=false;
  function close(){if(!active)return;active.setAttribute("aria-expanded","false");active.removeAttribute("aria-describedby");if(tip.matches(":popover-open"))tip.hidePopover();tip.hidden=true;active=null;pinned=false;}
  tip.id="score-local-help";
  function position(){
    if(!active||!active.getClientRects().length){close();return;}
    const rect=active.getBoundingClientRect();
    const x=Math.max(8,Math.min(rect.left,window.innerWidth-tip.offsetWidth-8));
    const below=rect.bottom+7,above=rect.top-tip.offsetHeight-7;
    const y=below+tip.offsetHeight<=window.innerHeight-8?below:Math.max(8,above);
    tip.style.left=x+"px";tip.style.top=y+"px";
  }
  function show(button){
    if(active!==button){close();active=button;}
    tip.textContent=button.dataset.help;
    tip.hidden=false;if(!tip.matches(":popover-open"))tip.showPopover();
    button.setAttribute("aria-expanded","true");button.setAttribute("aria-describedby",tip.id);position();
  }
  const target=e=>e.target.closest?.(".score-help-trigger");
  body.addEventListener("pointerover",e=>{const b=target(e);if(b&&e.pointerType!=="touch"&&(!pinned||active===b))show(b);});
  body.addEventListener("pointerout",e=>{const b=target(e);if(b&&b===active&&!pinned&&!b.contains(e.relatedTarget))close();});
  body.addEventListener("focusin",e=>{const b=target(e);if(b)show(b);});
  body.addEventListener("focusout",e=>{const b=target(e);if(b&&b===active&&!pinned)close();});
  body.addEventListener("click",e=>{const b=target(e);if(!b)return;if(active===b&&pinned){close();return;}show(b);pinned=true;});
  const outside=e=>{if(active&&!active.contains(e.target)&&!tip.contains(e.target))close();};
  const escape=e=>{if(e.key==="Escape"&&active){e.stopPropagation();e.preventDefault();close();}};
  const reposition=()=>{if(active){if(pinned)position();else close();}};
  document.addEventListener("pointerdown",outside,true);panel.addEventListener("keydown",escape,true);window.addEventListener("resize",reposition);window.addEventListener("scroll",reposition,true);
  cleanups.push(()=>{close();document.removeEventListener("pointerdown",outside,true);panel.removeEventListener("keydown",escape,true);window.removeEventListener("resize",reposition);window.removeEventListener("scroll",reposition,true);});
}
function download(name,data,type="application/json"){
  const url=URL.createObjectURL(new Blob([data],{type})),a=document.createElement("a");
  a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
}
const accidentalGlyph=a=>a.replaceAll("#","♯").replaceAll("b","♭").replaceAll("n","♮");
// **kern key signatures describe the altered letters, not individual octave pitches.
function signatureEntries(key,clef,bottom){
  const letters="CDEFGAB", sharps="FCGDAEB", flats="BEADGCF";
  const positions={G2:[[8,5,9,6,3,7,4],[4,7,3,6,2,5,1]],F4:[[6,3,7,4,8,5,2],[2,5,1,4,0,3,6]],C3:[[7,4,8,5,2,6,3],[3,6,2,5,1,4,0]],C4:[[2,6,3,7,4,8,5],[5,8,4,7,3,6,2]]};
  const entries=Array.from(key.matchAll(/([a-g])([#-]{1,2})/gi),([,l,a])=>({letter:l.toUpperCase(),accidental:a.replaceAll("-","b")}));
  return entries.map(e=>{
    const flat=e.accidental.startsWith("b"), order=flat?flats:sharps;
    const step=positions[clef]?.[flat?1:0][order.indexOf(e.letter)]??((letters.indexOf(e.letter)-bottom%7+7)%7);
    return {...e,step};
  });
}
// Layout for special groups uses one coordinate system (whole visible system when
// cross-staff), with virtual endpoints at bar edges for off-screen continuations.
function specialBeamGroup(g){return g.mixed||g.fan!=="none"||g.links.some(r=>r.kind)||new Set(g.notes.map(n=>n.measure)).size>1;}
function specialGeometry(group,positions,beams,paths,rests,warnings,{left,right,m,staffBases=new Map(),editor}){
  const members=group.events.map((event,index)=>{
    const heads=event.notes.filter(n=>positions.has(n._id)).map(n=>({...positions.get(n._id),n}));
    return heads.length?{event,index,heads,x:heads[0].x,high:Math.min(...heads.map(p=>p.y)),low:Math.max(...heads.map(p=>p.y))}:null;
  });
  const local=members.filter(Boolean);if(!local.length)return;
  const staffs=[...new Set(group.notes.map(n=>n.staff))].sort((a,b)=>a-b),cross=staffs.length>1;
  const explicit=beamDirection(group),mean=local.reduce((s,p)=>s+(p.high+p.low)/2-(staffBases.get(p.event.note.staff)||0),0)/local.length;
  const globalMean=editor?group.events.reduce((s,e)=>s+e.notes.reduce((a,n)=>a-5*(pitchInfo(n,editor.header(n.measure,n.staff,"key")).step-staffBottom(editor.header(n.measure,n.staff,"clef")||"G2")),0)/e.notes.length,0)/group.events.length:mean;
  const uniform=explicit!=="auto"?explicit==="up":globalMean> -20;
  for(const p of local){
    const dir=p.event.notes.find(n=>n.stemDirection!=="auto")?.stemDirection;
    p.up=group.mixed?(dir?dir==="up":cross?p.event.note.staff!==staffs[0]:(p.high+p.low)/2-(staffBases.get(p.event.note.staff)||0)>-20):uniform;
  }
  const first=local[0],last=local.at(-1),span=Math.max(1,last.x-first.x),maxSlope=Math.min(.25,14/span);
  const spacing=(i,side)=>{const t=i/Math.max(1,members.length-1);return group.fan==="accelerate"?7-4*t:group.fan==="decelerate"?3+4*t:5;};
  function fit(){
    const candidates=[];
    const slopes=local.length===1?[0]:Array.from({length:33},(_,i)=>(i-16)*maxSlope/16);
    for(const slope of slopes){let lo=-Infinity,hi=Infinity;
      for(const p of local){const len=(p.event.note.grace?19:27)+Math.max(0,p.event.flags-1)*7;
        const delta=slope*(p.x-first.x);
        if(p.up)hi=Math.min(hi,p.high-len-delta);else lo=Math.max(lo,p.low+len-delta);
      }
      if(lo>hi)continue;
      const origin=Number.isFinite(lo)&&Number.isFinite(hi)?(lo+hi)/2:Number.isFinite(hi)?hi:lo;
      const cost=local.reduce((sum,p)=>sum+Math.abs(origin+slope*(p.x-first.x)-(p.up?p.high:p.low)),0)+Math.abs(slope)*span*.4;
      candidates.push({origin,slope,cost});
    }
    return candidates.sort((a,b)=>a.cost-b.cost)[0];
  }
  let fitted=fit();
  if(!fitted){warnings.push("混合符干间距不足，当前显示统一方向；可调整各音朝向或音高后重新排版。");local.forEach(p=>p.up=uniform);fitted=fit();}
  const {origin,slope}=fitted,beamY=x=>origin+slope*(x-first.x);
  for(const p of local){
    const ordered=[...p.heads].sort((a,b)=>p.up?b.y-a.y:a.y-b.y),sign=p.up?1:-1;let shifted=false;
    for(const [i,h] of ordered.entries()){
      shifted=i>0&&Math.abs(ordered[i-1].y-h.y)<=5&&!shifted;
      positions.get(h.n._id).x=p.x+(shifted?sign*12:0);
      beams.set(h.n._id,{up:p.up,sx:p.x+sign*(h.n.grace?4:6),sy:beamY(p.x+sign*(h.n.grace?4:6)),drawStem:i===0});
    }
    p.sx=beams.get(ordered[0].n._id).sx;
  }
  // In a true mixed group higher beams lie toward the adjacent notehead. When
  // directions differ at an edge, keep the secondary beam on one side, using
  // short stem extensions to touch all beam layers.
  const levelY=(x,i,up,level)=>beamY(x)+(up?1:-1)*level*spacing(i,up);
  for(const [i,link] of group.links.entries()){
    const a=members[i],b=members[i+1];if(!a&&!b)continue;
    const x1=a?.sx??left,x2=b?.sx??right;if(x2<=x1)continue;
    const direction=a?.up??b.up,other=b?.up??a.up;
    for(let level=0;level<link.levels;level++){
      const y1=levelY(x1,i,direction,level),y2=levelY(x2,i+1,direction,level);
      paths.push({x1,y1,x2,y2,level:level+1,continuation:!a||!b,fan:group.fan});
      if(b&&other!==direction&&level){for(const h of b.heads){const stem=beams.get(h.n._id);stem.sy=other?Math.min(stem.sy,y2):Math.max(stem.sy,y2);}}
    }
    if(link.kind==="rest"&&a&&b){const d=b.event.note.onset-a.event.note.onset-a.event.note.duration;
      rests.push({x:(x1+x2)/2,y:(staffBases.get(a.event.note.staff)||0)-20,duration:d});}
  }
  for(const p of local){const i=p.index,l=group.links[i-1]?.levels||0,r=group.links[i]?.levels||0;
    for(let level=Math.max(l,r);level<p.event.flags;level++){
      const manual=p.event.notes.find(n=>n.beamHookLevels?.[level+1])?.beamHookLevels[level+1]||p.event.notes.find(n=>n.beamHookDirection&&n.beamHookDirection!=="auto")?.beamHookDirection;
      const toRight=!l?true:!r?false:manual==="left"?false:manual==="right"?true:r>=l;
      const neighbor=members[i+(toRight?1:-1)],target=neighbor?.sx??(toRight?right:left);
      const dx=target-p.sx,hook=Math.sign(dx)*Math.min(p.event.note.grace?9:14,Math.abs(dx)*.35);
      paths.push({x1:p.sx,y1:levelY(p.sx,i,p.up,level),x2:p.sx+hook,y2:levelY(p.sx+hook,i,p.up,level),level:level+1,hook:true,fan:group.fan});
    }
  }
}
function beamPath(b,base=0){return `<path class="score-note-beam" data-level="${b.level}"${b.hook?' data-hook="true"':""}${b.continuation?' data-continuation="true"':""}${b.fan&&b.fan!=="none"?` data-fan="${b.fan}"`:""} d="M${b.x1} ${base+b.y1}L${b.x2} ${base+b.y2}" stroke="#242833" stroke-width="3.3" fill="none"/>`;}
function restSVG(r,base=0){
  const d=r.duration,x=r.x,y=base+r.y,flags=flagCount({duration:d}),dots=[.1875,.375,.75,1.5,3].includes(d)?1:[.875,1.75].includes(d)?2:0;
  let shape;
  if(d>=2)shape=`<rect x="${x-6}" y="${y-(d>=4?0:4)}" width="12" height="4" fill="#242833"/>`;
  else if(d>=1)shape=`<path d="M${x+1} ${y-13}l-5 9 8 7 -6 2 4 9" stroke="#242833" stroke-width="2.5" stroke-linejoin="round" fill="none"/>`;
  else {shape=`<path d="M${x+5} ${y-10}l-9 ${14+Math.max(0,flags-1)*5}" stroke="#242833" stroke-width="1.8"/>`;for(let j=0;j<flags;j++)shape+=`<ellipse cx="${x-2-j*2}" cy="${y-8+j*5}" rx="3" ry="2.8" fill="#242833"/><path d="M${x-2-j*2} ${y-6+j*5}q5 2 7 -4" stroke="#242833" fill="none"/>`;}
  for(let i=0;i<dots;i++)shape+=`<circle cx="${x+10+i*4}" cy="${y}" r="1.5" fill="#242833"/>`;
  return `<g class="score-beam-rest" aria-label="已确认休止符 ${d} 拍"><title>已确认休止符 ${d} 拍</title>${shape}</g>`;
}
// An editing staff, not a full engraving: every recognized note is independently selectable.
export function staffSVG(editor,m,staff,selected,showAnnotations=true,options={}) {
  const notes=editor.bar(m).filter(n=>n.staff===staff);
  const clef=editor.header(m,staff,"clef")||"G2", key=editor.header(m,staff,"key"), meter=editor.header(m,staff,"meter");
  const bottom=staffBottom(clef), pitches=notes.map(n=>pitchInfo(n,key).step-bottom);
  const upper=Math.max(8,...pitches),lower=Math.min(0,...pitches);

  const marked=showAnnotations?notes.filter(n=>annotationLabels(n.annotation).length||editor.bowTravel(n._id)):[];
  const markSlots=new Map();
  for(const n of marked){if(!markSlots.has(n.onset))markSlots.set(n.onset,[]);markSlots.get(n.onset).push(n);}
  const localRanges=showAnnotations?editor.ranges.filter(r=>{
    const a=editor.note(r.start),b=editor.note(r.end);
    return a&&b&&a.measure<=m&&b.measure>=m&&(r.type!=="slur"||a.staff===staff);
  }):[];
  const rangeHeight=localRanges.length*25;
  const laneHeight=marked.length?Math.max(...[...markSlots.values()].map(group=>group.length))*48+10:0;
  const onsets=options.onsets||[...new Set(notes.map(n=>n.onset))].sort((a,b)=>a-b);
  const graceCounts=new Map();for(const n of notes.filter(n=>n.grace)){const k=n.onset;const a=graceCounts.get(k)||[];a.push(n);graceCounts.set(k,a);}
  for(const [t,a] of graceCounts){a.sort((x,y)=>Number(x._id.slice(1))-Number(y._id.slice(1)));graceCounts.set(t,a.filter((n,i)=>!n.chordId||a.findIndex(x=>x.chordId===n.chordId)===i));}
  const graceRoom=options.graceRoom??Math.max(0,...[...graceCounts.values()].map(a=>a.length*17));
  const time=Math.max(1,meterLength(meter)||0,...notes.map(n=>n.onset+n.duration));
  const signature=signatureEntries(key,clef,bottom), signatureWidth=signature.reduce((sum,e)=>sum+14*e.accidental.length,0);
  const dense=Math.max(0,...onsets.map(t=>notes.filter(n=>n.onset===t&&!n.grace).length-2));
  const meterX=52+signatureWidth+13, left=options.left??(meterX+48+graceRoom+dense*22);
  const w=options.width??Math.max(450,left+20+onsets.length*((marked.length?142:53)+graceRoom+dense*22)), right=w-18;
  const occupied=new Map(), positions=new Map(), beams=new Map(), beamPaths=[],restMarks=[],layoutWarnings=[];
  for(const [i,n] of notes.entries()){
    const step=pitches[i],slot=n.onset+"/"+step,duplicate=occupied.get(slot)||0;occupied.set(slot,duplicate+1);
    const graces=graceCounts.get(n.onset)||[];
    const x=left+onsets.indexOf(n.onset)*(right-left-44)/Math.max(1,onsets.length-1)+(n.grace?-17*(graces.length-graces.findIndex(x=>x._id===n._id||n.chordId&&x.chordId===n.chordId)):duplicate*16);
    const up=n.stemDirection==="up"||(n.stemDirection!=="down"&&step<4);
    positions.set(n._id,{x:options.externalPositions?.get(n._id)?.x??x,y:-step*5,up});
  }
  for(const onset of onsets){
    const at=notes.filter(n=>n.onset===onset&&!n.grace),voices=new Map();
    for(const n of at){const list=voices.get(n.voice)||[];list.push(n);voices.set(n.voice,list);}
    const ranked=[...voices.values()].sort((a,b)=>b.reduce((sum,n)=>sum+n.midi,0)/b.length-a.reduce((sum,n)=>sum+n.midi,0)/a.length);
    if(ranked.length>1)for(const [i,voice] of ranked.entries())for(const n of voice){const pos=positions.get(n._id);if(n.stemDirection==="auto")pos.up=i<ranked.length/2;}
  }
  const groups=options.groups||editor.beamGroups(m,staff);
  const suppressed=new Set();
  for(const group of groups){
    if(!group.notes.some(n=>n.measure===m&&n.staff===staff))continue;
    if(specialBeamGroup(group)){
      if(options.combined&&new Set(group.notes.map(n=>n.staff)).size>1){for(const n of group.notes)suppressed.add(n._id);continue;}
      specialGeometry(group,positions,beams,beamPaths,restMarks,layoutWarnings,{left:left-15,right:right-3,m,staffBases:new Map([[staff,0]]),editor});continue;
    }
    // The beam connects rhythmic events, not each individual pitch in a chord.
    const members=group.events.map(event=>{
      const heads=event.notes.map(n=>({...positions.get(n._id),n}));
      return {event,heads,x:heads[0].x,high:Math.min(...heads.map(p=>p.y)),low:Math.max(...heads.map(p=>p.y))};
    });
    const explicit=beamDirection(group);
    const first=members[0],last=members.at(-1);
    const groupMean=members.reduce((sum,p)=>sum+(p.high+p.low)/2,0)/members.length;
    // In overlapping independent voices, upper voice normally stems up and lower down.
    const others=notes.filter(n=>n.voice!==group.notes[0].voice&&n.onset>=first.event.note.onset&&n.onset<=last.event.note.onset);
    const otherMean=others.length?others.reduce((sum,n)=>sum+positions.get(n._id).y,0)/others.length:null;
    const up=explicit!=="auto"?explicit==="up":otherMean!==null&&Math.abs(groupMean-otherMean)>1e-6?groupMean<otherMean:groupMean> -20;
    const sign=up?1:-1,offset=up?(group.notes[0].grace?4:6):-(group.notes[0].grace?4:6);
    for(const member of members){
      // Displace adjacent chord heads to opposite sides of the common stem.
      const ordered=[...member.heads].sort((a,b)=>up?b.y-a.y:a.y-b.y);
      let shifted=false;
      for(const [i,head] of ordered.entries()){
        shifted=i>0&&Math.abs(ordered[i-1].y-head.y)<=5&&!shifted;
        const pos=positions.get(head.n._id);pos.x=member.x+(shifted?sign*12:0);
      }
      member.stem=ordered[0]; // start at the outermost head, through the chord
    }
    const edgeY=p=>up?p.high:p.low;
    const span=Math.max(1,last.x-first.x),delta=edgeY(last)-edgeY(first);
    const zigzag=members.some(p=>edgeY(p)<Math.min(edgeY(first),edgeY(last))-5||edgeY(p)>Math.max(edgeY(first),edgeY(last))+5);
    const slope=zigzag?0:Math.max(-12,Math.min(12,delta))/span;
    const minLength=p=>(p.event.note.grace?19:30)+Math.max(0,p.event.flags-1)*5;
    const origin=(up?Math.min:Math.max)(...members.map(p=>edgeY(p)-sign*minLength(p)-slope*(p.x-first.x)));
    const beamY=x=>origin+slope*(x-first.x);
    for(const p of members)for(const head of p.heads)beams.set(head.n._id,{up,sx:p.x+offset,sy:beamY(p.x),drawStem:head.n._id===p.stem.n._id});
    for(const [i,link] of group.links.entries()){
      const a=members[i],b=members[i+1];
      for(let level=0;level<link.levels;level++)beamPaths.push({x1:a.x+offset,y1:beamY(a.x)+sign*level*5,x2:b.x+offset,y2:beamY(b.x)+sign*level*5,level:level+1});
    }
    // Hooks are the unpaired higher levels of a connected note. They must stay
    // inside the group and not collide with the opposing hook of its neighbor.
    const beatUnit=/^M?(6|9|12)\/8$/.test(meter)?1.5:1;
    for(const [i,p] of members.entries()){
      const l=group.links[i-1]?.levels||0,r=group.links[i]?.levels||0;
      for(let level=Math.max(l,r);level<p.event.flags;level++){
        const before=members[i-1],after=members[i+1],onset=p.event.note.onset;
        const sameBeat=q=>q&&Math.floor((q.event.note.onset+1e-6)/beatUnit)===Math.floor((onset+1e-6)/beatUnit);
        const manual=p.event.notes.find(n=>n.beamHookLevels?.[level+1])?.beamHookLevels[level+1]||p.event.notes.find(n=>n.beamHookDirection&&n.beamHookDirection!=="auto")?.beamHookDirection;
        const neighbor=!before?after:!after?before:manual==="left"?before:manual==="right"?after:sameBeat(before)!==sameBeat(after)?(sameBeat(before)?before:after):l!==r?(l>r?before:after):after.x-p.x<=p.x-before.x?after:before;
        const dx=neighbor.x-p.x,hook=Math.sign(dx)*Math.min(14,Math.abs(dx)*.35);
        beamPaths.push({x1:p.x+offset,y1:beamY(p.x)+sign*level*5,x2:p.x+offset+hook,y2:beamY(p.x+hook)+sign*level*5,level:level+1,hook:true});
      }
    }
  }
  // Chords without beams still share a stem and their own flag(s). Grouped
  // stems are positioned from the outer notehead, with seconds staggered.
  for(const group of editor.chordGroups(m)){
    const local=group.filter(n=>n.staff===staff);if(!local.length)continue;
    if(options.externalChordIds&&local.some(n=>options.externalChordIds.has(n._id))){local.forEach(n=>suppressed.add(n._id));continue;}
    if(local.length<2||local.some(n=>beams.has(n._id)||suppressed.has(n._id)))continue;
    const heads=local.map(n=>({n,...positions.get(n._id)})),high=Math.min(...heads.map(h=>h.y)),low=Math.max(...heads.map(h=>h.y));
    const explicit=local.find(n=>n.stemDirection!=="auto")?.stemDirection,others=notes.filter(n=>n.onset===local[0].onset&&n.voice!==local[0].voice);
    const otherMean=others.length?others.reduce((sum,n)=>sum+positions.get(n._id).y,0)/others.length:null;
    const up=explicit?explicit==="up":otherMean!=null&&(high+low)/2!==otherMean?(high+low)/2<otherMean:(high+low)/2>-20;
    const sign=up?1:-1,x=heads[0].x,offset=local[0].grace?4:6,sy=(up?high:low)-sign*(local[0].grace?19:30);
    let shifted=false;
    const ordered=heads.sort((a,b)=>up?b.y-a.y:a.y-b.y);
    for(const [i,h] of ordered.entries()){shifted=i>0&&Math.abs(ordered[i-1].y-h.y)<=5&&!shifted;positions.get(h.n._id).x=x+(shifted?sign*2*offset:0);beams.set(h.n._id,{up,sx:x+sign*offset,sy,drawStem:i===0,unbeamed:true});}
  }
  // Preallocate independent accidental columns for notes at a shared position.
  const accidentals=new Map(),accColumns=new Map(),dotRows=new Map();
  const keyAlterations=new Map(signature.map(e=>[e.letter,e.accidental])),barAlterations=new Map();
  for(const n of notes){
    const p=pitchInfo(n,key),pitchKey=p.letter+p.octave,alteration=p.accidental==="n"?"":p.accidental;
    const previous=barAlterations.get(pitchKey)??keyAlterations.get(p.letter)??"";
    const notation=options.headNotation?.get(n._id);
    const automatic=alteration!==previous?(alteration||"n"):p.accidental==="n"?"n":"";
    const accidental=notation?.display==="hidden"?"":["explicit","cautionary"].includes(notation?.display)?(alteration||"n"):automatic;
    barAlterations.set(pitchKey,alteration);
    const slot=n.onset+"/"+(n.grace?n.chordId||n._id:"main");
    if(accidental){const p0=positions.get(n._id),lanes=accColumns.get(slot)||[];let col=0;while(lanes[col]?.some(y=>Math.abs(y-p0.y)<22))col++;(lanes[col]??=[]).push(p0.y);accColumns.set(slot,lanes);accidentals.set(n._id,{accidental,col,slot,cautionary:notation?.display==="cautionary"});}
    if(notation?.dots!==undefined?notation.dots>0:[3,1.5,.75,.375,.1875,.875,1.75].some(v=>Math.abs(n.duration-v)<1e-6)){const p0=positions.get(n._id),rows=dotRows.get(slot)||[];let y=p0.y-((p.step-bottom)%2===0?5:0);while(rows.some(r=>Math.abs(r-y)<5))y-=10;rows.push(y);dotRows.set(slot,rows);p0.dotY=y;}
  }
  const groupMin=new Map(),groupMax=new Map();
  for(const n of notes){const slot=n.onset+"/"+(n.grace?n.chordId||n._id:"main"),x=positions.get(n._id).x;groupMin.set(slot,Math.min(groupMin.get(slot)??Infinity,x));groupMax.set(slot,Math.max(groupMax.get(slot)??-Infinity,x));}
  const topEnds=[],bottomEnds=[];
  for(const n of notes){
    if(n.duration>=4&&!n.grace)continue;
    const p=positions.get(n._id),beam=beams.get(n._id),up=beam?.up??p.up,sy=beam?.sy??p.y+(up?-30:30);
    (up?topEnds:bottomEnds).push(sy);
  }
  for(const b of beamPaths){topEnds.push(b.y1,b.y2);bottomEnds.push(b.y1,b.y2);}
  const beamSlur=editor.notationSlurs.some(r=>beams.has(r.start)||beams.has(r.end));
  const base=Math.ceil(Math.max(42+upper*5, -Math.min(0,...topEnds)+(beamSlur?35:12)))+laneHeight+rangeHeight;
  const height=Math.ceil(base+Math.max(-lower*5+36,Math.max(0,...bottomEnds)+17));
  let svg=`<svg viewBox="0 0 ${w} ${height}" width="${w}" height="${height}" style="min-width:${w}px" role="group" aria-label="第${m}小节 谱表${staff}"><g stroke="#89909c" stroke-width="1">`;
  for(let i=0;i<5;i++) svg+=`<path d="M12 ${base-i*10}H${right}"/>`;
  svg+=`<path d="M12 ${base}V${base-40}M${right} ${base}V${base-40}"/></g><text x="19" y="${base-5}" font-size="43" fill="#242833" font-family="serif">${clef.startsWith("F")?"𝄢":clef.startsWith("C")?"𝄡":"𝄞"}</text>`;
  let signatureX=52;
  svg+=`<g class="score-key-signature" fill="#242833" font-family="serif" font-size="25" aria-label="调号 ${esc(key||"无升降号")}">`;
  for(const entry of signature){svg+=`<text x="${signatureX}" y="${base-entry.step*5+8}">${accidentalGlyph(entry.accidental)}</text>`;signatureX+=14*entry.accidental.length;}
  svg+="</g>";
  const meterParts=/^M?(\d+)\/(\d+)$/.exec(meter);
  if(meterParts)svg+=`<g class="score-time-signature" fill="#242833" font-family="serif" font-weight="bold" font-size="22" text-anchor="middle" aria-label="拍号 ${meterParts[1]}/${meterParts[2]}"><text x="${meterX}" y="${base-21}">${meterParts[1]}</text><text x="${meterX}" y="${base-1}">${meterParts[2]}</text></g>`;
  else if(meter)svg+=`<text x="${meterX}" y="${base-12}" font-size="13" fill="#242833">${esc(meter.replace(/^M/,""))}</text>`;
  const notePositions=new Map();
  for(const n of notes){
    const p=pitchInfo(n,key), step=p.step-bottom, y=base-step*5;
    const pos=positions.get(n._id),x=pos.x,beam=beams.get(n._id);
    notePositions.set(n._id,{x,y,beamTop:beam?.up?base+beam.sy:null});
    const a=n.annotation||{}, markedNotes=markSlots.get(n.onset)||[], markIndex=markedNotes.indexOf(n);
    const sel=n._id===selected, color=sel?"#6d43c5":"#242833", d=n.duration;
    const notation=options.headNotation?.get(n._id),writtenBase=notation?.writtenBase??d;
    const oval=writtenBase>=2&&!n.grace, whole=writtenBase>=4&&!n.grace;
    const dotted=[3,1.5,.75,.375,.1875].some(v=>Math.abs(d-v)<.00001);
    const flags=flagCount(n);
    const stemUp=beam?.up??pos.up, sx=beam?.sx??x+(stemUp?6:-6), sy=beam?base+beam.sy:y+(stemUp?-30:30);
    svg+=`<g class="score-svg-note ${sel?"selected":""}" data-note="${n._id}" tabindex="0" role="button" aria-label="${esc(p.name)}，拍位置 ${n.onset}，时值 ${d}"><title>${esc(p.name)} · ${n.onset} 拍 · ${d} 拍 · 声部 ${esc(n.voice)} ${esc(annotationLabels(a).join(" · "))}</title>`;
    for(let l=step>=10?10:-2;step>=10?l<=step:step<=-2&&l>=step; l+=step>=10?2:-2) svg+=`<path d="M${x-11} ${base-l*5}h22" stroke="${color}" stroke-width="1"/>`;
    const acc=accidentals.get(n._id);if(acc)svg+=`<text class="score-note-accidental" x="${groupMin.get(acc.slot)-18-acc.col*22-(acc.accidental.length-1)*10}" y="${y+6}" font-size="19" font-family="serif" fill="${color}">${esc(acc.cautionary?"("+accidentalGlyph(acc.accidental)+")":accidentalGlyph(acc.accidental))}</text>`;
    if(notation?.shape==="diamond")svg+=`<path class="score-note-head diamond" d="M${x} ${y-5}l7 5 -7 5 -7 -5Z" stroke="${color}" stroke-width="1.6" fill="white"/>`;
    else svg+=`<ellipse class="score-note-head ${oval?"hollow":"solid"}" cx="${x}" cy="${y}" rx="${n.grace?4:6.5}" ry="${n.grace?3:4.2}" transform="rotate(-18 ${x} ${y})" stroke="${color}" stroke-width="1.6" fill="${oval?"white":color}"/>`;
    svg+=`<ellipse class="score-note-hit" cx="${x}" cy="${y}" rx="${n.grace?5:8}" ry="${n.grace?3.5:4.5}" fill="transparent"/>`;
    if(!whole&&!suppressed.has(n._id)&&(!beam||beam.drawStem)){svg+=`<path class="score-note-stem" data-direction="${stemUp?"up":"down"}" d="M${sx} ${y}V${sy}" stroke="${color}" stroke-width="1.5"/>`;for(let j=0;j<(beam&&!beam.unbeamed?0:flags);j++){const yy=sy+(stemUp?1:-1)*j*6;svg+=`<path class="score-note-flag" data-direction="${stemUp?"up":"down"}" d="M${sx} ${yy}q12 ${stemUp?9:-9} 7 ${stemUp?17:-17}" stroke="${color}" stroke-width="2" fill="none"/>`;}}
    if(pos.dotY!=null){const slot=n.onset+"/"+(n.grace?n.chordId||n._id:"main"),dx=groupMax.get(slot)+13,of=notation?.dots??([.875,1.75].includes(d)?2:1);for(let j=0;j<of;j++)svg+=`<circle class="score-note-dot" cx="${dx+j*5}" cy="${base+pos.dotY}" r="2" fill="${color}"/>`;}
    if(n.tremolo&&!whole&&!suppressed.has(n._id)&&(!beam||beam.drawStem)){for(let j=0;j<n.tremolo;j++){const ty=(y+sy)/2+j*5*(stemUp?1:-1);svg+=`<path class="score-tremolo" d="M${sx-7} ${ty+3}l14 -6" stroke="${color}" stroke-width="3"/>`;}}
    if(n.grace)svg+=`<path d="M${x-6} ${y-10}l14 -10" stroke="${color}"/>`;
    if(markIndex>=0){
      const yy=12+rangeHeight+markIndex*48, markX=x-46;
      const lookup=k=>VIOLIN_MARKS[k].find(([v])=>v===a[k])?.[1]||"";
      const first=[markedNotes.length>1?p.name:"",lookup("bowZone"),a.accent==="accent"?">":a.accent==="marcato"?"^":""].filter(Boolean).join(" · ");
      const second=[lookup("articulation"),a.dynamic,a.string?a.string+" 弦":"",a.finger!==undefined?a.finger+" 指":"",a.position?a.position+" 把":"",a.shift?lookup("shift"):""].filter(Boolean);
      const travel=editor.bowTravel(n._id);
      const short2=second.slice(0,3).join(" · "),short3=second.slice(3).concat(travel?[Math.round(travel.from)+"→"+Math.round(travel.to)+"%"]:[],a.text?["笔记"]:[]).join(" · ");
      svg+=`<g class="score-annotation-mark" fill="#7552a4" stroke="#7552a4" stroke-width="1.3" aria-hidden="true">`;
      if(a.bow==="down")svg+=`<path d="M${markX} ${yy+8}v-8h12v8" fill="none"/>`;
      if(a.bow==="up")svg+=`<path d="M${markX} ${yy}l6 9 6 -9" fill="none"/>`;
      svg+=`<text x="${markX+(a.bow?17:0)}" y="${yy+8}" stroke="none" font-size="11" font-weight="600">${esc(first)}</text><text x="${markX}" y="${yy+22}" stroke="none" font-size="10.5">${esc(short2)}</text><text x="${markX}" y="${yy+35}" stroke="none" font-size="10.5">${esc(short3)}</text></g>`;
    }
    svg+="</g>";
  }
  for(const group of editor.chordGroups(m)){const local=group.filter(n=>n.staff===staff);const mark=local.find(n=>n.arpeggio&&n.arpeggio!=="none");if(!mark||local.length<2)continue;
    const x=Math.min(...local.map(n=>{const a=accidentals.get(n._id);return a?groupMin.get(a.slot)-18-a.col*22-(a.accidental.length-1)*10:positions.get(n._id).x-14;}))-9;
    const top=base+Math.min(...local.map(n=>positions.get(n._id).y))-5,bottom=base+Math.max(...local.map(n=>positions.get(n._id).y))+5;
    let path=`M${x} ${top}`;for(let yy=top;yy<bottom;yy+=6)path+="q-5 1.5 0 3q5 1.5 0 3";
    svg+=`<path class="score-arpeggio" d="${path}" stroke="#242833" stroke-width="1.5" fill="none"/>`;
    if(mark.arpeggio!=="plain"){const yy=mark.arpeggio==="up"?top:bottom,sign=mark.arpeggio==="up"?1:-1;svg+=`<path class="score-arpeggio-arrow" d="M${x-4} ${yy+sign*5}L${x} ${yy}L${x+4} ${yy+sign*5}" stroke="#242833" stroke-width="1.5" fill="none"/>`;}
  }
  for(const b of beamPaths)svg+=beamPath(b,base);
  for(const r of restMarks)svg+=restSVG(r,base);
  if(layoutWarnings.length)svg+=`<title class="score-beam-layout-warning">${esc(layoutWarnings.join("；"))}</title>`;
  if(options.capture)options.capture({positions,notePositions,base,height,width:w,left,right,suppressed,layoutWarnings});
  // Original notation is always visible, even when personal performance marks are hidden.
  for(const r of editor.notationSlurs||[]){
    const a=editor.note(r.start),b=editor.note(r.end);
    if(!a||!b||a.staff!==staff||a.measure>m||b.measure<m)continue;
    const p1=notePositions.get(a._id)||{x:left-22,y:base-42},p2=notePositions.get(b._id)||{x:right-4,y:base-42};
    const y1=Math.min(p1.y-7,p1.beamTop==null?Infinity:p1.beamTop-5),y2=Math.min(p2.y-7,p2.beamTop==null?Infinity:p2.beamTop-5);
    const cy=Math.min(y1,y2,...[...notePositions.values()].filter(p=>p.x>=p1.x&&p.x<=p2.x&&p.beamTop!=null).map(p=>p.beamTop-5))-19;
    svg+=`<path class="score-notation-slur" d="M${p1.x} ${y1}Q${(p1.x+p2.x)/2} ${cy} ${p2.x} ${y2}" stroke="#242833" stroke-width="1.7" fill="none"><title>原谱连线（Slur）</title></path>`;
  }
  for(const n of notes){
    const p=notePositions.get(n._id);
    if(n.tieOpen){
      const next=notes.find(x=>x.voice===n.voice&&x.midi===n.midi&&x.onset>n.onset&&x.tieClose);
      const end=next?notePositions.get(next._id):{x:right-4,y:p.y};
      svg+=`<path class="score-notation-tie" d="M${p.x+7} ${p.y+6}Q${(p.x+end.x)/2} ${p.y+22} ${end.x-7} ${end.y+6}" stroke="#242833" stroke-width="1.5" fill="none"><title>延音线（Tie）</title></path>`;
    }
    if(n.tieClose&&!notes.some(x=>x.voice===n.voice&&x.midi===n.midi&&x.onset<n.onset&&x.tieOpen))
      svg+=`<path class="score-notation-tie" d="M${left-22} ${p.y+6}Q${(left-22+p.x)/2} ${p.y+22} ${p.x-7} ${p.y+6}" stroke="#242833" stroke-width="1.5" fill="none"/>`;
  }
  for(const [i,r] of localRanges.entries()){
    const a=editor.note(r.start),b=editor.note(r.end),y=13+i*25;
    const xFor=n=>left+Math.max(0,onsets.indexOf(n.onset))*(right-left-44)/Math.max(1,onsets.length-1);
    const x1=a.measure===m?xFor(a):left-20,x2=b.measure===m?Math.max(x1+24,xFor(b)):right-5;
    const stroke=r.type==="slur"?"#7552a4":r.type==="phrase"?"#167e73":"#b26824";
    const label=r.type==="slur"?`连弓 ${r.from}→${r.to}%`:r.type==="phrase"?(r.label||"练习区间"):`${RANGE_TYPES[r.type]} ${r.from}→${r.to}%`;
    svg+=`<g class="score-range-mark" stroke="${stroke}" fill="none"><title>${esc(label)}</title>`;
    if(r.type==="slur")svg+=`<path d="M${x1} ${y+9}Q${(x1+x2)/2} ${y-5} ${x2} ${y+9}" stroke-width="1.7"/>`;
    else if(r.type==="phrase")svg+=`<path d="M${x1} ${y+9}v-6H${x2}v6" stroke-dasharray="4 2"/>`;
    else svg+=`<path d="M${x1} ${y+(r.type==="crescendo"?5:1)}L${x2} ${y+(r.type==="crescendo"?1:5)}M${x1} ${y+(r.type==="crescendo"?5:9)}L${x2} ${y+(r.type==="crescendo"?9:5)}"/>`;
    svg+=`<text x="${Math.min(x1,right-105)}" y="${y-2}" font-size="10" stroke="none" fill="${stroke}">${a.measure<m?"← ":""}${esc(label)}${b.measure>m?" →":""}</text></g>`;
  }
  return svg+`<text x="12" y="${height-8}" fill="#656a78" font-size="11">谱表 ${staff} · ${esc(key||"无调号信息")} · ${time} 拍范围</text></svg>`;
}

// Cross-staff beams are drawn once over aligned staff SVGs, rather than clipped
// separately inside each staff. Only a bar being corrected is displayed; edges
// into adjacent bars have continuation strokes at each boundary.
export function scoreSystemSVG(editor,m,staves,selected,showAnnotations=true,options={}){
  const groups=editor.allBeamGroups().filter(g=>g.notes.some(n=>n.measure===m));
  const cross=groups.filter(g=>new Set(g.notes.map(n=>n.staff)).size>1);
  const crossChords=editor.chordGroups(m).filter(g=>new Set(g.map(n=>n.staff)).size>1);
  if(!options.align&&!cross.length&&!crossChords.length)return staves.map(staff=>staffSVG(editor,m,staff,selected,showAnnotations,{groups})).join("");
  const notes=editor.bar(m),onsets=options.onsets??[...new Set(notes.map(n=>n.onset))].sort((a,b)=>a-b);
  const graceRoom=Math.max(0,...onsets.map(t=>notes.filter(n=>n.grace&&n.onset===t).length*17));
  const left=Math.max(...staves.map(staff=>65+48+signatureEntries(editor.header(m,staff,"key"),editor.header(m,staff,"clef")||"G2",staffBottom(editor.header(m,staff,"clef")||"G2")).reduce((sum,e)=>sum+14*e.accidental.length,0)))+graceRoom;
  const width=Math.max(options.minWidth??0,450,left+20+onsets.length*(142+graceRoom)),positionMap=new Map(),staffBases=new Map(),parts=[],beamMap=new Map(),paths=[],rests=[],warnings=[];
  let y=0;
  for(const staff of staves){let layout;
    const svg=staffSVG(editor,m,staff,selected,showAnnotations,{groups,onsets,left,width,graceRoom,combined:true,headNotation:options.headNotation,capture:v=>layout=v});
    staffBases.set(staff,y+layout.base);
    for(const [id,p] of layout.positions)positionMap.set(id,{...p,y:p.y+y+layout.base});
    parts.push({staff,y});y+=layout.height+75;
  }
  for(const g of cross)specialGeometry(g,positionMap,beamMap,paths,rests,warnings,{left:left-15,right:width-21,m,staffBases,editor});
  // Render again with the final chord-head x coordinates; stem overlay and noteheads stay aligned.
  const externalChordIds=new Set();
  for(const group of crossChords){
    if(group.some(n=>beamMap.has(n._id)||groups.some(g=>g.notes.some(x=>x._id===n._id)))){warnings.push("跨谱表多音组与符梁同时存在，需对照原谱检查符干。");continue;}
    const heads=group.map(n=>({...positionMap.get(n._id),n})).filter(h=>Number.isFinite(h.y));if(heads.length<2)continue;
    const up=group.find(n=>n.stemDirection!=="auto")?.stemDirection!=="down",ordered=heads.sort((a,b)=>up?b.y-a.y:a.y-b.y),x=ordered[0].x,sign=up?1:-1,sy=ordered.at(-1).y-sign*30;
    for(const [i,h] of ordered.entries()){externalChordIds.add(h.n._id);positionMap.get(h.n._id).x=x;beamMap.set(h.n._id,{up,sx:x+sign*6,sy,drawStem:i===0&&h.n.duration<4,flags:flagCount(h.n)});}
  }
  const finalPositions=new Map(),finalStaves=new Map();
  const staffParts=parts.map(({staff,y})=>{let final;
    const svg=staffSVG(editor,m,staff,selected,showAnnotations,{groups,onsets,left,width,graceRoom,combined:true,headNotation:options.headNotation,externalChordIds,externalPositions:new Map([...beamMap.keys()].map(id=>[id,positionMap.get(id)])),capture:options.capture?v=>final=v:undefined});
    if(final){finalStaves.set(staff,{base:y+final.base,top:y,height:final.height});for(const [id,p] of final.notePositions)finalPositions.set(id,{...p,y:p.y+y,staff});warnings.push(...final.layoutWarnings);}
    return `<g transform="translate(0 ${y})">${svg.replace(/^<svg[^>]*>/,"").replace(/<\/svg>$/,"")}</g>`;});
  let overlay="";
  for(const [id,b] of beamMap){if(!b.drawStem)continue;const p=positionMap.get(id),color=id===selected?"#6d43c5":"#242833";overlay+=`<path class="score-note-stem score-cross-staff-stem" data-direction="${b.up?"up":"down"}" d="M${b.sx} ${p.y}V${b.sy}" stroke="${color}" stroke-width="1.5"/>`;for(let j=0;j<(b.flags||0);j++)overlay+=`<path class="score-note-flag" d="M${b.sx} ${b.sy+(b.up?1:-1)*6*j}q12 ${b.up?9:-9} 7 ${b.up?17:-17}" stroke="${color}" stroke-width="2" fill="none"/>`;}
  const height=y-75,top=Math.min(0,...paths.flatMap(p=>[p.y1-15,p.y2-15])),bottom=Math.max(height,...paths.flatMap(p=>[p.y1+15,p.y2+15]));
  if(options.capture)options.capture({positions:finalPositions,staves:finalStaves,width,top,bottom,left,right:width-18,onsets,warnings});
  return `<svg viewBox="0 ${top} ${width} ${bottom-top}" width="${width}" height="${bottom-top}" style="min-width:${width}px" role="group" aria-label="第${m}小节 跨谱表符梁">${staffParts.join("")}${overlay}${paths.map(p=>beamPath(p)).join("")}${rests.map(r=>restSVG(r)).join("")}${warnings.length?`<title class="score-beam-layout-warning">${esc(warnings.join("；"))}</title>`:""}</svg>`;
}

export function openScore(mode="correction",courseContext=null){
  const correction=mode!=="practice";
  const hasBound=Boolean(courseContext?.data);
  const hasCourse=Boolean(courseContext?.lessonId&&courseContext?.data);
  const hasBook=Boolean(courseContext?.bookId&&courseContext?.data);
  if(opened?.isConnected){
    if(!hasBound&&openedMode===correction&&!opened.dataset.courseLesson&&!opened.dataset.bookId){opened.querySelector(".tuner-heading").focus();return;}
    closeOpened();
  }
  const heading=hasCourse
    ?(correction?`课程乐谱校对 · 第 ${String(courseContext.lessonId).padStart(3,"0")} 课`:`课程乐谱练习 · 第 ${String(courseContext.lessonId).padStart(3,"0")} 课`)
    :hasBook
    ?(correction?`乐谱校对 · ${courseContext.title||"导入乐谱"}`:`乐谱练习 · ${courseContext.title||"导入乐谱"}`)
    :(correction?"乐谱识别与校对":"乐谱练习");
  const {panel,body,close,cleanups}=practiceWindow(heading);
  opened=panel;openedMode=correction;closeOpened=close;
  if(hasCourse)panel.dataset.courseLesson=String(courseContext.lessonId);
  if(hasBook)panel.dataset.bookId=String(courseContext.bookId);
  panel.classList.add("score-window",correction?"score-correction-window":"score-training-window");
  body.innerHTML=`
    <div class="score-toolbar" ${hasBound?"hidden":""}>
      <label class="score-file-label border" ${correction?"":"hidden"}>选择原谱<input class="score-file" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp" aria-label="选择乐谱"></label>
      <span class="score-filename">尚未选择文件</span>
      <label ${correction?"":"hidden"}>页码 <input class="score-page" type="number" value="1" min="1" max="9999"></label>
      <button class="primary score-run" disabled ${correction?"":"hidden"}>识别本页</button>
      <label class="score-file-label border">${correction?"打开校对稿":"打开乐谱"}<input class="score-import" type="file" accept=".json,application/json" aria-label="${correction?"打开校对稿":"打开乐谱"}"></label>
    </div>
    <p class="score-status" role="status" aria-live="polite">${correction?"选择图片或 PDF 开始识别。":"打开乐谱开始练习。"}</p>
    <div class="score-layout">
      <section class="score-source">
        <div class="score-subheading"><b>原始乐谱</b><label>缩放 <select class="score-zoom"><option value="100">适合宽度</option><option value="150">150%</option><option value="200">200%</option></select></label></div>
        <div class="score-preview"><img alt="原始乐谱" hidden><div class="score-placeholder">选择一页乐谱开始识别</div></div>
      </section>
      <section class="score-result">
        <div class="score-subheading"><span class="score-heading-help"><b>${correction?"逐小节校对":"跟谱练习"}</b>${correction?scoreHelp("逐小节校对","对照左侧原谱逐小节修改并确认。跨小节处显示续接线；其他未支持的记号以原谱为准。"):""}</span><span class="score-count"></span></div>
        <div class="score-work" hidden>
          <div class="score-capture-bar" hidden>
            <span class="score-capture-info"></span>
            <button type="button" class="border score-jump-video">▶ 跳回视频</button>
          </div>
          <div class="score-nav">
            <button class="border score-prev" aria-label="上一小节">‹</button>
            <label>第 <input type="number" min="1" value="1" class="score-measure"> 小节</label>
            <button class="border score-next" aria-label="下一小节">›</button>
            <span class="score-nav-space"></span>
            <button class="border score-undo">撤销</button><button class="border score-redo">重做</button>
          </div>
          <div class="score-bars" aria-label="小节导航"></div>
          <div class="score-playback">
            <div class="score-transport">
              <button class="primary score-play" type="button">▶ 播放</button>
              <button class="border score-stop" type="button" disabled>■ 停止</button>
              <label>速度 <input class="score-bpm" type="number" min="20" max="300" value="80" step="1"> BPM</label>
              <select class="score-play-range" aria-label="播放范围"><option value="page">本页全部</option><option value="current">从当前小节</option><option value="bar">仅当前小节</option></select>
              <label class="score-check"><input class="score-loop" type="checkbox">循环</label><label class="score-check" ${correction?"hidden":""}><input class="score-expressive" type="checkbox" checked>演奏力度</label>
            </div>
            <div class="score-play-info">
              <span class="score-play-status" role="status">A4 442 Hz · 五度相生律 · 无揉弦</span>
              <label>音量 <input class="score-volume" type="range" min="0" max="1" step=".05" value=".5"></label>
            </div>
            <progress class="score-progress" max="1" value="0" aria-label="播放进度"></progress>
          </div>
          <div class="score-staff-toolbar" ${correction?"hidden":""}><label class="score-check"><input type="checkbox" class="score-show-marks" checked>显示演奏标记</label></div>
          <div class="score-staves"></div>
          <div class="score-notes" aria-label="本小节音符"></div>
          <div class="score-warnings" role="status"></div>
          <div class="score-inspector">
            <div class="score-subheading"><span class="score-heading-help"><b class="score-selection">选择一个音符</b>${correction?scoreHelp("音符操作","点击符头选择单音；添加同时音可直接输入一个或多个音高。时值、拍位置以整组为单位修改；更多音符操作可拆分、合并或批量修改。"):""}</span><button class="border score-audition" type="button">试听音符</button><button class="border score-add" ${correction?"":"hidden"}>＋ 添加下一音</button></div>
            <div class="score-edit-tabs" role="group" aria-label="练习模式" ${correction?"hidden":""}>
              <button class="border score-edit-tab" data-mode="annotation" aria-pressed="false">小提琴笔记</button>
              <button class="border score-edit-tab" data-mode="plan" aria-pressed="false">运弓 / 乐句</button>
              <button class="border score-edit-tab" data-mode="practice" aria-pressed="false">练习记录</button>
            </div>
            <div class="score-chord-panel" ${correction?"":"hidden"}>
              <div class="score-chord-row"><span class="score-chord-name">同组音符</span><div class="score-chord-heads" aria-label="同组音符"></div><button type="button" class="border score-add-head">＋ 添加同时音</button></div>
              <form class="score-chord-input" hidden><label class="score-chord-input-label">添加音高 <input class="score-head-pitches" placeholder="如 D5 或 D5 F#5" aria-label="添加同组音高" autocomplete="off"></label><button class="primary" type="submit">添加</button><button class="border score-head-cancel" type="button">取消</button></form>
              <details class="score-chord-more">
                <summary>更多音符操作</summary>
                <div class="score-chord-tools">
                  <button class="border score-select-heads" type="button">多选</button>
                  <button class="border score-delete-heads" type="button">删除所选</button>
                  <button class="border score-transpose-heads-down" type="button">整组 − 半音</button><button class="border score-transpose-heads-up" type="button">整组 ＋ 半音</button>
                  <button class="border score-duplicate" type="button">复制整组</button>
                  <button class="border score-delete-group" type="button">删除整组</button>
                  <button class="border score-split-head" type="button">所选音拆为独立声部</button>
                  <label class="score-merge-label">合入同拍音<select class="score-merge-target" aria-label="合入同拍音"></select></label><button class="border score-merge-head" type="button">合并</button>
                  <label>琶音<select class="score-arpeggio-choice" data-field="arpeggio"><option value="none">无</option><option value="plain">波浪线</option><option value="up">向上</option><option value="down">向下</option></select></label>
                  <label>震音线<select class="score-tremolo-choice" aria-label="震音线"><option value="0">无</option><option value="1">1 道</option><option value="2">2 道</option><option value="3">3 道</option><option value="4">4 道</option></select></label>
                </div>
                <form class="score-copy-group-form" hidden><label>复制到拍位置 <input class="score-copy-onset" type="number" step="any" min="0" max="128"></label><button class="primary" type="submit">复制</button><button class="border score-copy-cancel" type="button">取消</button></form>
              </details>
              <div class="score-chord-error" role="alert" hidden></div>
            </div>
            <div class="score-fields" hidden>
              <div class="score-help-field score-pitch-field"><div class="score-field-heading"><label for="score-pitch-spelling">音高 <span class="score-solfege"></span></label>${scoreHelp("音高","可直接输入音名，如 C#5、Db5；− / ＋ 调整半音。MIDI 是该音高的数字编号。")}</div><div class="score-pitch"><button class="border score-down" title="降低半音" aria-label="降低半音">−</button><input id="score-pitch-spelling" data-field="spelling" type="text" aria-label="音名" placeholder="D5" autocomplete="off" spellcheck="false" aria-describedby="score-pitch-reference"><button class="border score-up" title="升高半音" aria-label="升高半音">＋</button></div><small id="score-pitch-reference" class="score-pitch-reference"></small><small class="score-pitch-error" role="alert" hidden></small></div>
              <label><span class="score-duration-label">时值</span><select class="score-duration"></select></label>
              <div class="score-help-field"><div class="score-field-heading"><label for="score-exact-duration" class="score-exact-label">精确时值</label>${scoreHelp("精确时值","以四分音符为 1；八分音符为 0.5，十六分音符为 0.25。同组音符共享时值。")}</div><input id="score-exact-duration" data-field="duration" type="number" min="0" max="128" step="any"></div>
              <div class="score-help-field"><div class="score-field-heading"><label for="score-note-onset" class="score-onset-label">拍位置</label>${scoreHelp("拍位置","从小节开始计数，第一拍位置为 0；以四分音符为 1。")}</div><input id="score-note-onset" data-field="onset" type="number" min="0" max="128" step="any"></div>
              <label>谱表<input data-field="staff" type="number" min="1" max="99"></label>
              <label>声部<input data-field="voice" type="text"></label>
              <label>小节<input data-field="measure" type="number" min="1" max="9999"></label>
              <label>符干 / 符尾方向<select data-field="stemDirection" title="调整符干和符尾的方向"><option value="auto">自动</option><option value="up">↑ 向上</option><option value="down">↓ 向下</option></select></label>
              <div class="score-beam-controls">
                <b><span class="score-heading-help">符梁连接 ${scoreHelp("符梁连接","可分别调整与前后短音的连接层数。开启保留各音符干朝向，可单独调整组内方向；跨休止符、跨谱表使用下方特殊符梁。")}</span><small class="score-beam-summary"></small></b>
                <label>与前一音<select class="score-beam-prev" aria-label="与前一音连接"></select></label>
                <label>与后一音<select class="score-beam-next" aria-label="与后一音连接"></select></label>
                <label class="score-beam-mixed-field score-check"><input type="checkbox" data-field="beamMixed">保留各音符干朝向</label>
                <label class="score-beam-fan-field">符梁形状<select data-field="beamFan" aria-label="符梁形状"><option value="none">普通平行</option><option value="accelerate">羽状 · 左宽右窄</option><option value="decelerate">羽状 · 左窄右宽</option></select></label>
                <label class="score-beam-hook-field">短符梁方向<select data-field="beamHookDirection" aria-label="短符梁方向"><option value="auto">自动</option><option value="left">← 向左</option><option value="right">向右 →</option></select></label><div class="score-hook-levels"></div>
              </div>
              <label class="score-check"><input data-field="grace" type="checkbox">装饰音</label>
              <label class="score-check"><input data-field="tieOpen" type="checkbox">延音线起点</label>
              <label class="score-check"><input data-field="tieClose" type="checkbox">延音线终点</label>
              <label class="score-check score-shift-label"><input class="score-shift" type="checkbox" checked>修改时值时移动同声部后续音符</label>
              <button class="border score-delete">删除选中音符</button>
            </div>
            <div class="score-notation-panel score-special-beam" ${correction?"":"hidden"}>
              <div class="score-subheading"><span class="score-heading-help"><b>特殊符梁</b>${scoreHelp("特殊符梁","仅连接同声部中隔一个可表示的休止符的两个短音；不自动填补漏识别音符。","score-special-help")}</span></div>
              <div class="score-plan-controls"><select class="score-special-kind" aria-label="特殊符梁类型"><option value="rest">跨休止符</option><option value="crossStaff">跨谱表</option></select><button class="border score-beam-start">设为起点</button><button class="border score-beam-end">设为终点</button><select class="score-special-level" aria-label="特殊符梁层数"></select><button class="primary score-special-add">添加连接</button><button class="border score-special-cancel">清除选择</button></div>
              <div class="score-beam-anchors score-range-anchors"></div><small class="score-special-hint" role="status" hidden></small><div class="score-special-list"></div>
            </div>
            <div class="score-notation-panel" ${correction?"":"hidden"}>
              <div class="score-subheading"><span class="score-heading-help"><b>原谱连线（Slur）</b>${scoreHelp("原谱连线","在谱面选择起点音后点击设为起点，再选择终点音并点击设为终点；最后添加连线。可跨小节。延音线（Tie）则连接相同音高，使用上方延音线起点和终点。")}</span></div>
              <div class="score-plan-controls"><button class="border score-slur-start">设为起点</button><button class="border score-slur-end">设为终点</button><button class="primary score-slur-add">添加连线</button><button class="border score-slur-cancel">清除选择</button></div>
              <div class="score-range-anchors score-slur-anchors"></div>
              <div class="score-slur-list"></div>
            </div>
            <div class="score-annotation-panel" hidden>
              <div class="score-annotation-note">
                <div class="score-mark-groups">
                  <div class="score-mark-group"><span>弓向</span><div class="score-mark-buttons" data-mark-group="bow"></div></div>
                  <div class="score-mark-group"><span>弓段</span><div class="score-mark-buttons" data-mark-group="bowZone"></div></div>
                  <div class="score-mark-group"><span>重音</span><div class="score-mark-buttons" data-mark-group="accent"></div></div>
                </div>
                <div class="score-mark-selects">
                  <label>弓法 / 发音<select data-mark-select="articulation"></select></label>
                  <label>力度<select data-mark-select="dynamic"></select></label>
                  <label>指法<select data-mark-select="finger"></select></label>
                  <label>琴弦<select data-mark-select="string"></select></label>
                  <label>把位<select data-mark-select="position"></select></label><label>换把<select data-mark-select="shift"></select></label>
                </div>
                <div class="score-bow-travel">
                  <div class="score-subheading"><b>单音弓量</b><small>0% 弓根 · 100% 弓尖</small></div>
                  <div class="score-bow-line"><i class="score-bow-usage"></i></div>
                  <div class="score-bow-controls"><label>起点 <input class="score-bow-from" type="number" min="0" max="100" placeholder="自动">%</label><label>终点 <input class="score-bow-to" type="number" min="0" max="100" placeholder="自动">%</label><button class="border score-bow-apply">应用</button><button class="border score-bow-reset">按连弓自动</button></div>
                  <small class="score-bow-detail"></small>
                </div>
                <label class="score-text-note">音符笔记<textarea class="score-note-text" maxlength="500" rows="2" placeholder="例如：换弦前放松手腕"></textarea></label>
                <div class="score-note-actions"><button class="border score-clear-marks">清除本音符笔记</button></div>
              </div>
              <label class="score-text-note">本小节练习笔记<textarea class="score-measure-note" maxlength="2000" rows="3" placeholder="例如：慢练；注意上弓至弓根时的音量"></textarea></label>
              <p class="score-hint">笔记独立保存，不改变音高、时值或已校对状态。再次点击已选标记可取消。</p>
            </div>
            <div class="score-plan-panel" hidden>
              <div class="score-plan-controls">
                <label>标记类型 <select class="score-range-type"><option value="slur">跨音符连弓</option><option value="phrase">乐句 / 练习区间</option><option value="crescendo">渐强</option><option value="diminuendo">渐弱</option></select></label>
                <button class="border score-range-start">设所选为起点</button>
                <button class="border score-range-end">设所选为终点</button>
              </div>
              <div class="score-range-anchors"></div>
              <div class="score-range-values">
                <label class="score-range-from-label">起点 <input class="score-range-from" type="number" min="0" max="100" value="0">%</label>
                <label class="score-range-to-label">终点 <input class="score-range-to" type="number" min="0" max="100" value="100">%</label>
                <label class="score-range-name-label">名称 <input class="score-range-name" type="text" maxlength="80" placeholder="例如：第一个乐句"></label>
                <button class="primary score-range-add">添加标记</button><button class="border score-range-cancel" hidden>取消编辑</button>
              </div>
              <p class="score-hint score-plan-hint">先选中起点，切换小节再选终点。连弓按时值分配弓量；0% 弓根、100% 弓尖。</p>
              <div class="score-range-list"></div>
            </div>
            <div class="score-practice-panel" hidden>
              <div class="score-subheading"><b>跟谱练习</b><span class="score-practice-status" role="status">尚未录制</span></div>
              <p class="score-hint">沿用上方播放范围和 BPM；3 秒倒计时后静音走谱。只分析麦克风音准和相对电平，双音不评音准；无需播放伴奏。</p>
              <div class="score-practice-source"></div>
              <div class="score-practice-controls"><button class="primary score-practice-start">开始练习</button><button class="border score-practice-stop" disabled>结束并保存</button></div>
              <div class="score-practice-stats"></div>
              <div class="score-practice-plots"></div>
              <div class="score-practice-problems"></div>
              <div class="score-recurring"></div><div class="score-practice-history"></div>
            </div>
          </div>
          <div class="score-review-row" ${correction?"":"hidden"}><label class="score-check"><input class="score-reviewed" type="checkbox">已对照原谱确认本小节</label><button class="primary score-review-next">确认并下一小节</button></div>
          <div class="score-actions">
            <button class="border score-save">${correction?"保存校对稿":"保存练习稿"}</button><button class="border score-kern" ${correction?"":"hidden"}>原始 Kern</button><button class="primary score-export" disabled ${correction?"":"hidden"}>导出已校对乐谱</button>
            <span class="score-storage"></span>
          </div>
        </div>
      </section>
    </div>`;
  installScoreHelp(panel,body,cleanups);
  const $=s=>body.querySelector(s), file=$(".score-file"),page=$(".score-page"),status=$(".score-status"),run=$(".score-run"),preview=$(".score-preview img");
  let editor=null,measure=1,selected=null,controller,closed=false,busy=false,localURL,editMode=correction?"correction":"annotation",slurStart=null,slurEnd=null,beamStart=null,beamEnd=null,rangeStart=null,rangeEnd=null,rangeEdit=null,practiceRun=null,shownSession=null;
  let multiHead=false,headSelection=new Set(),headGroupKey="";
  if(correction)$(".score-expressive").checked=false;
  const playStatus=$(".score-play-status"), progress=$(".score-progress");
  const player=new ScorePlayer((position,plan)=>{
    const bar=plan.bars.find(b=>position>=b.start&&position<b.end);
    if(bar&&bar.measure!==measure){measure=bar.measure;selected=null;render();}
    const active=new Set(plan.notes.filter(n=>n.start<=position&&n.end>position).map(n=>n._id));
    body.querySelectorAll("[data-note]").forEach(el=>el.classList.toggle("playing",active.has(el.dataset.note)));
    progress.value=plan.duration?position/plan.duration:0;
    const elapsed=Math.floor(position), total=Math.ceil(plan.duration);
    const clock=t=>Math.floor(t/60)+":"+String(t%60).padStart(2,"0");
    playStatus.textContent=`第 ${bar?.measure||measure} 小节 · ${clock(elapsed)} / ${clock(total)} · ${player.samples?.length?"Mac 小提琴采样":"合成小提琴"}`;
  },(state,message)=>{
    $(".score-play").textContent=state==="playing"?"Ⅱ 暂停":state==="paused"?"▶ 继续":state==="loading"?"载入音色…":"▶ 播放";
    $(".score-play").disabled=!!practiceRun||state==="loading"||!editor?.notes.length;
    $(".score-stop").disabled=state==="stopped";
    if(state==="stopped"){body.querySelectorAll(".playing").forEach(el=>el.classList.remove("playing"));progress.value=0;}
    if(state!=="playing")playStatus.textContent=message||(state==="paused"?"已暂停":state==="loading"?"正在载入本地音色…":"A4 442 Hz · 五度相生律 · 无揉弦");
  });
  function stopPlayback(){if(player.state!=="stopped"||player.sources.size)player.stop();if(practiceRun)finishPractice();}
  function selectedPlan(expressive=true){
    const scope=$(".score-play-range").value;
    const phrase=editor.ranges.find(r=>r.type==="phrase"&&r.id===scope);
    return playbackPlan(editor,{from:scope==="page"||phrase?1:measure,to:scope==="bar"?measure:editor.measures,bpm:$(".score-bpm").valueAsNumber,phrase,expressive});
  }
  $(".score-play").onclick=()=>{
    if(player.state==="playing"){player.pause();return;}
    if(player.state==="paused"){player.play(null,{resume:true});return;}
    if(!editor)return;
    if(practiceRun)finishPractice();
    try{
      const plan=selectedPlan($(".score-expressive").checked);
      player.play(plan,{loop:$(".score-loop").checked});
    }catch(e){playStatus.textContent=e.message;}
  };
  $(".score-stop").onclick=()=>player.stop();
  $(".score-volume").oninput=e=>player.setVolume(Number(e.target.value));
  for(const selector of [".score-bpm",".score-play-range",".score-loop",".score-expressive"])$(selector).onchange=stopPlayback;
  $(".score-audition").onclick=()=>{
    stopPlayback();const n=editor?.note(selected);
    if(n)player.audition({...n,hz:pureFifthHz(n,editor.header(n.measure,n.staff,"key"))});
  };
  for(const group of body.querySelectorAll("[data-mark-group]")){
    const key=group.dataset.markGroup;
    group.innerHTML=VIOLIN_MARKS[key].map(([v,label])=>{
      const symbol=key==="bow"?(v==="down"?"⊓ ":"∨ "):key==="accent"?(v==="accent"?"> ":"^ "):"";
      return `<button type="button" class="border score-mark-button" data-mark-value="${v}" aria-pressed="false">${esc(symbol+label)}</button>`;
    }).join("");
    group.onclick=e=>{
      const btn=e.target.closest("[data-mark-value]"),n=editor?.note(selected);
      if(!btn||!n)return;
      editAnnotation({[key]:n.annotation?.[key]===btn.dataset.markValue?"":btn.dataset.markValue});
    };
  }
  for(const select of body.querySelectorAll("[data-mark-select]")){
    const key=select.dataset.markSelect;
    select.innerHTML='<option value="">未标记</option>'+VIOLIN_MARKS[key].map(([v,l])=>`<option value="${esc(v)}">${esc(l)}</option>`).join("");
    select.onchange=()=>editAnnotation({[key]:select.value});
  }
  $(".score-bow-apply").onclick=()=>{
    const from=$(".score-bow-from").valueAsNumber,to=$(".score-bow-to").valueAsNumber;
    if(!Number.isFinite(from)||!Number.isFinite(to)||from<0||from>100||to<0||to>100){status.textContent="请输入 0 至 100 的两个弓段位置。";return;}
    editAnnotation({bowFrom:from,bowTo:to});
  };
  $(".score-bow-reset").onclick=()=>editAnnotation({bowFrom:"",bowTo:""});
  $(".score-range-type").onchange=()=>{
    const type=$(".score-range-type").value;
    $(".score-range-from").value=type==="slur"?0:type==="diminuendo"?80:35;
    $(".score-range-to").value=type==="slur"?100:type==="diminuendo"?35:80;
    renderRanges();
  };
  $(".score-range-start").onclick=()=>{if(selected){rangeStart=selected;renderRanges();}};
  $(".score-range-end").onclick=()=>{if(selected){rangeEnd=selected;renderRanges();}};
  $(".score-range-add").onclick=()=>{
    stopPlayback();try{
      const type=$(".score-range-type").value,from=$(".score-range-from").valueAsNumber,to=$(".score-range-to").valueAsNumber;
      if(type!=="phrase"&&(!Number.isFinite(from)||!Number.isFinite(to)||from<0||from>100||to<0||to>100))throw Error("起止值须为 0–100%。");
      const id=editor.addRange({type,start:rangeStart,end:rangeEnd,from,to,label:$(".score-range-name").value},rangeEdit);
      rangeStart=rangeEnd=rangeEdit=null;$(".score-range-name").value="";render();
      if(type==="phrase")$(".score-play-range").value=id;
      persist();
    }catch(e){status.textContent=e.message;}
  };
  $(".score-range-cancel").onclick=()=>{rangeStart=rangeEnd=rangeEdit=null;$(".score-range-name").value="";renderRanges();};
  function noteLabel(id){
    const n=editor?.note(id);
    return n?`第 ${n.measure} 小节 · ${pitchInfo(n,editor.header(n.measure,n.staff,"key")).name} (${n.onset} 拍)`:"未设置";
  }
  function renderSpecialBeams(){
    if(!editor||!correction)return;
    if(!editor.note(beamStart))beamStart=null;if(!editor.note(beamEnd))beamEnd=null;
    const kind=$(".score-special-kind").value, candidate=beamStart&&beamEnd?editor.specialBeamCandidate(beamStart,beamEnd,kind):null;
    $(".score-beam-start").disabled=$(".score-beam-end").disabled=!selected;
    $(".score-beam-anchors").textContent=`起点：${noteLabel(beamStart)} → 终点：${noteLabel(beamEnd)}`;
    const level=$(".score-special-level"),prior=Number(level.value);level.innerHTML=candidate?Array.from({length:candidate.max},(_,i)=>`<option value="${i+1}">${i+1} 道符梁</option>`).join(""):'<option value="0">未选择</option>';
    level.value=String(candidate?Math.min(candidate.max,Math.max(1,prior)):0);level.disabled=!candidate;
    $(".score-special-add").disabled=!candidate;
    $(".score-special-help").dataset.help=kind==="rest"?"仅连接同声部中隔一个可表示的休止符的两个短音；不自动填补漏识别音符。先选择起点和终点，再选择层数并添加连接。":"选择不同谱表中时间连续的短音，分别设为起点和终点，选择层数后添加连接。";
    const restConfirm=$(".score-special-hint");restConfirm.hidden=candidate?.kind!=="rest";restConfirm.textContent=candidate?.kind==="rest"?`确认原谱中确实有 ${candidate.gap} 拍休止符，再添加连接。`:"";
    $(".score-special-list").innerHTML=editor.beamLinks.filter(r=>r.kind&&(editor.note(r.start)?.measure===measure||editor.note(r.end)?.measure===measure)).map(r=>`<div class="score-range-row"><div><small>${r.kind==="rest"?"跨休止符":"跨谱表"} · ${esc(noteLabel(r.start))} → ${esc(noteLabel(r.end))} · ${r.levels} 层</small></div><button class="border" data-beam-remove="${r.start}" data-beam-end="${r.end}">删除</button></div>`).join("");
  }
  $(".score-special-kind").onchange=renderSpecialBeams;
  $(".score-beam-start").onclick=()=>{beamStart=selected;renderSpecialBeams();};
  $(".score-beam-end").onclick=()=>{beamEnd=selected;renderSpecialBeams();};
  $(".score-special-cancel").onclick=()=>{beamStart=beamEnd=null;renderSpecialBeams();};
  $(".score-special-add").onclick=()=>{stopPlayback();try{editor.setBeam(beamStart,beamEnd,Number($(".score-special-level").value),$(".score-special-kind").value);beamStart=beamEnd=null;render();persist();}catch(e){status.textContent=e.message;}};
  $(".score-special-list").onclick=e=>{const b=e.target.closest("[data-beam-remove]");if(!b)return;stopPlayback();try{editor.setBeam(b.dataset.beamRemove,b.dataset.beamEnd,0);render();persist();}catch(err){status.textContent=err.message;}};
  function renderSlurs(){
    if(!editor||!correction)return;
    if(!editor.note(slurStart))slurStart=null;
    if(!editor.note(slurEnd))slurEnd=null;
    $(".score-slur-start").disabled=$(".score-slur-end").disabled=!selected;
    $(".score-slur-add").disabled=!slurStart||!slurEnd;
    $(".score-slur-anchors").textContent="起点："+noteLabel(slurStart)+" → 终点："+noteLabel(slurEnd);
    $(".score-slur-list").innerHTML=editor.notationSlurs.filter(r=>editor.notationSlurMeasures(r).includes(measure)).map(r=>`<div class="score-range-row"><div><small>${esc(noteLabel(r.start))} → ${esc(noteLabel(r.end))}</small></div><button class="border" data-slur-start="${r.start}" data-slur-end="${r.end}">删除</button></div>`).join("")||'<small>本小节无原谱连线。</small>';
  }
  $(".score-slur-start").onclick=()=>{slurStart=selected;renderSlurs();};
  $(".score-slur-end").onclick=()=>{slurEnd=selected;renderSlurs();};
  $(".score-slur-cancel").onclick=()=>{slurStart=slurEnd=null;renderSlurs();};
  $(".score-slur-add").onclick=()=>{stopPlayback();try{editor.addNotationSlur(slurStart,slurEnd);slurStart=slurEnd=null;render();persist();}catch(e){status.textContent=e.message;}};
  $(".score-slur-list").onclick=e=>{const b=e.target.closest("[data-slur-start]");if(!b)return;stopPlayback();editor.removeNotationSlur(b.dataset.slurStart,b.dataset.slurEnd);render();persist();};
  function renderRanges(){
    if(!editor)return;
    if(rangeEdit&&!editor.ranges.some(r=>r.id===rangeEdit))rangeEdit=null;
    const type=$(".score-range-type").value;
    $(".score-range-from-label").hidden=$(".score-range-to-label").hidden=type==="phrase";
    $(".score-range-name-label").hidden=type!=="phrase";
    $(".score-plan-hint").textContent=type==="slur"?"先设起点，再到任意小节选终点。同一声部连弓按时值分配弓量：0% 弓根，100% 弓尖。":type==="phrase"?"区间从起点音到终点音结束，创建后可在播放范围中选择并循环。":"起止值为相对演奏力度（0–100%），播放时连续变化。";
    $(".score-range-anchors").textContent="起点："+noteLabel(rangeStart)+"　→　终点："+noteLabel(rangeEnd);
    $(".score-range-start").disabled=$(".score-range-end").disabled=!selected;
    $(".score-range-add").disabled=!editor.note(rangeStart)||!editor.note(rangeEnd);
    $(".score-range-add").textContent=rangeEdit?"保存修改":"添加标记";$(".score-range-cancel").hidden=!rangeEdit;
    $(".score-range-list").innerHTML=editor.ranges.map(r=>`<div class="score-range-row"><div><b>${esc(r.label||RANGE_TYPES[r.type])}</b><small>${esc(noteLabel(r.start))} → ${esc(noteLabel(r.end))}${r.type!=="phrase"?" · "+r.from+"→"+r.to+"%":""}</small></div><button class="border" data-range-jump="${r.id}">定位</button><button class="border" data-range-edit="${r.id}">编辑</button>${r.type==="phrase"?`<button class="border" data-range-play="${r.id}">选为练习</button>`:""}<button class="border" data-range-delete="${r.id}" aria-label="删除标记">×</button></div>`).join("")||'<small>尚无区间标记。</small>';
    const scope=$(".score-play-range"),value=scope.value;
    scope.innerHTML='<option value="page">本页全部</option><option value="current">从当前小节</option><option value="bar">仅当前小节</option>'+(correction?[]:editor.ranges).filter(r=>r.type==="phrase").map(r=>`<option value="${r.id}">${esc(r.label||"乐句 "+(editor.note(r.start)?.measure)+"–"+(editor.note(r.end)?.measure))}</option>`).join("");
    scope.value=[...scope.options].some(o=>o.value===value)?value:"page";
  }
  $(".score-range-list").onclick=e=>{
    const b=e.target.closest("button");if(!b)return;
    stopPlayback();
    if(b.dataset.rangeDelete){if(rangeEdit===b.dataset.rangeDelete)rangeStart=rangeEnd=rangeEdit=null;editor.removeRange(b.dataset.rangeDelete);render();persist();return;}
    const r=editor.ranges.find(r=>r.id===(b.dataset.rangeJump||b.dataset.rangePlay||b.dataset.rangeEdit));
    if(!r)return;
    if(b.dataset.rangeEdit){
      rangeEdit=r.id;rangeStart=r.start;rangeEnd=r.end;$(".score-range-type").value=r.type;
      $(".score-range-name").value=r.label||"";$(".score-range-from").value=r.from??0;$(".score-range-to").value=r.to??100;renderRanges();return;
    }
    if(b.dataset.rangePlay){$(".score-play-range").value=r.id;$(".score-loop").checked=true;}
    const n=editor.note(r.start);if(n){measure=n.measure;selected=n._id;render();}
  };
  $(".score-show-marks").onchange=()=>{stopPlayback();render();};
  for(const tab of body.querySelectorAll("[data-mode]"))tab.onclick=()=>{stopPlayback();editMode=tab.dataset.mode;render();};
  $(".score-note-text").onfocus=$(".score-measure-note").onfocus=stopPlayback;
  $(".score-note-text").onchange=e=>editAnnotation({text:e.target.value});
  $(".score-measure-note").onchange=e=>{stopPlayback();editor.measureNote(measure,e.target.value);render();persist();};
  $(".score-clear-marks").onclick=()=>{editAnnotation(Object.fromEntries([...Object.keys(VIOLIN_MARKS),"text","bowFrom","bowTo"].map(k=>[k,""])));};
  function editAnnotation(patch){
    stopPlayback();if(!editor?.note(selected))return;
    editor.annotate(selected,patch);render();persist();
  }
  function renderAnnotations(n){
    for(const tab of body.querySelectorAll("[data-mode]"))tab.setAttribute("aria-pressed",String(tab.dataset.mode===editMode));
    $(".score-annotation-panel").hidden=editMode!=="annotation";
    $(".score-plan-panel").hidden=editMode!=="plan";$(".score-practice-panel").hidden=editMode!=="practice";
    $(".score-annotation-note").hidden=!n;
    const a=n?.annotation||{};
    for(const group of body.querySelectorAll("[data-mark-group]")){
      for(const btn of group.querySelectorAll("button"))btn.setAttribute("aria-pressed",String(a[group.dataset.markGroup]===btn.dataset.markValue));
    }
    for(const select of body.querySelectorAll("[data-mark-select]"))select.value=a[select.dataset.markSelect]||"";
    const travel=n?editor.bowTravel(n._id):null;
    $(".score-bow-from").value=a.bowFrom??"";$(".score-bow-to").value=a.bowTo??"";
    $(".score-bow-usage").style.left=(travel?Math.min(travel.from,travel.to):0)+"%";
    $(".score-bow-usage").style.width=(travel?Math.abs(travel.to-travel.from):0)+"%";
    $(".score-bow-detail").textContent=travel?`${travel.manual?"手动":"连弓自动"} · ${travel.from.toFixed(1)}% → ${travel.to.toFixed(1)}% · 用弓 ${Math.abs(travel.to-travel.from).toFixed(1)}% ${travel.to>travel.from?"下弓":travel.to<travel.from?"上弓":""}`:"尚未规划弓量";
    $(".score-note-text").value=a.text||"";
    $(".score-measure-note").value=editor.measureNotes[measure]||"";
  }
  function renderPractice(session=shownSession||editor?.sessions[0]){
    if(!editor)return;
    const stats=session?.summary,fmt=(v,d=1)=>Number.isFinite(v)?v.toFixed(d):"—";
    const percentage=v=>Number.isFinite(v)?Math.round(v*100)+"%":"—";
    $(".score-practice-stats").innerHTML=stats?`<div><small>平均绝对偏差</small><b>${fmt(stats.meanAbs)} <small>音分</small></b></div><div><small>±16 音分内</small><b>${percentage(stats.within16)}</b></div><div><small>单音检测覆盖率</small><b>${percentage(stats.coverage)}</b></div><div><small>平均相对电平</small><b>${fmt(stats.meanDb)} <small>dBFS</small></b></div><div><small>电平极差</small><b>${fmt(stats.dbSpread)} <small>dB</small></b></div>`:"";
    $(".score-practice-plots").innerHTML=session?.frames?.length?`<div><small>音准 · 音分（±60 贴边）</small>${practiceTraceSVG(session.frames,session.duration,"cents")}</div><div><small>音量 · dBFS</small>${practiceTraceSVG(session.frames,session.duration,"db")}</div>`:"";
    const problems=(stats?.notes||[]).filter(n=>n.pitched&&n.meanAbs!=null).sort((a,b)=>b.meanAbs-a.meanAbs).slice(0,5);
    $(".score-practice-problems").innerHTML=problems.length?'<b>偏差较大的目标音</b>'+problems.map(n=>`<div class="score-problem-row"><span>第 ${n.measure} 小节 · ${esc(pitchInfo({midi:n.midi}).name)} · ${fmt(n.meanAbs)} 音分</span><small>偏低 ${n.below} 帧 / 偏高 ${n.above} 帧 · 电平极差 ${fmt(n.dbSpread)} dB</small>${editor.note(n.noteId)?`<button class="border" data-practice-note="${esc(n.noteId)}">定位</button>`:""}</div>`).join(""):"";
    const recurring=recurringPractice(editor.sessions);
    $(".score-recurring").innerHTML=recurring.length?'<b>反复出现的偏差</b><small>至少两次练习触发：平均绝对偏差 >16 音分或单音电平极差 ≥10 dB（仅提示，不是专业评级）。</small>'+recurring.map(n=>`<div class="score-problem-row"><span>第 ${n.measure} 小节 · ${esc(pitchInfo({midi:n.midi}).name)}</span><small>音准 ${n.pitchRuns}/${n.runs} 次 · 电平 ${n.volumeRuns}/${n.runs} 次</small></div>`).join(""):"";
    $(".score-practice-history").innerHTML=editor.sessions.length?'<b>历史练习（最近 20 次）</b>'+editor.sessions.map(s=>`<div class="score-range-row"><div><b>${esc(s.label||"练习")}</b><small>${esc(new Date(s.date).toLocaleString("zh-CN"))} · ${fmt(s.duration)} 秒 · ${fmt(s.summary?.meanAbs)} 音分</small></div><button class="border" data-session-show="${esc(s.id)}">查看</button><button class="border" data-session-remove="${esc(s.id)}">×</button></div>`).join(""):'<small>尚无历史练习。</small>';
  }
  function practiceHighlight(position,plan){
    const bar=plan.bars.find(b=>position>=b.start&&position<b.end);
    if(bar&&bar.measure!==measure){measure=bar.measure;selected=null;render();}
    const ids=new Set(plan.notes.filter(n=>n.start<=position&&n.end>position).map(n=>n._id));
    body.querySelectorAll("[data-note]").forEach(el=>el.classList.toggle("playing",ids.has(el.dataset.note)));
    progress.value=plan.duration?position/plan.duration:0;
  }
  function finishPractice(message="练习已结束"){
    const run=practiceRun;if(!run)return;
    practiceRun=null;capture.stop();
    $(".score-practice-start").disabled=false;$(".score-practice-stop").disabled=true;
    $(".score-play").disabled=!editor?.notes.length;
    $(".score-practice-status").textContent=message;
    progress.value=0;body.querySelectorAll(".playing").forEach(el=>el.classList.remove("playing"));
    if(run.frames.length){
      const duration=Math.min(run.plan.duration,run.frames.at(-1).t);
      const step=Math.max(1,Math.ceil(run.frames.length/900));
      const session={id:"p"+Date.now()+"-"+Math.random().toString(36).slice(2,8),date:new Date().toISOString(),label:run.label,bpm:run.bpm,duration,
        frames:run.frames.filter((_,i)=>i%step===0),summary:summarizePractice(run.frames,run.plan)};
      editor.addSession(session);shownSession=session;renderPractice(session);persist();
    }
  }
  const capture=microphone.client(frame=>{
    const run=practiceRun;if(!run||run.start==null)return;
    const t=(frame.time-run.start)/1000;
    if(t<0){$(".score-practice-status").textContent="准备 · "+Math.ceil(-t);return;}
    if(t>=run.plan.duration){finishPractice("练习结束 · 记录已保存");return;}
    const point=practiceFrame(run.plan,t,frame);run.frames.push(point);
    practiceHighlight(t,run.plan);
    $(".score-practice-status").textContent=`第 ${point.measure??measure} 小节 · ${t.toFixed(1)} / ${run.plan.duration.toFixed(1)} 秒`+(point.targetHz?` · 目标 ${point.targetHz} Hz`:"");
    if(run.frames.length%4===1)renderPractice({frames:run.frames,duration:run.plan.duration,summary:summarizePractice(run.frames,run.plan)});
  },(state,message)=>{
    if(!practiceRun)return;
    if(state==="on"){practiceRun.start=performance.now()+3000;$(".score-practice-status").textContent="准备 · 3";}
    else if(state==="pending")$(".score-practice-status").textContent=message;
    else if(state==="off")finishPractice(message);
  });
  $(".score-practice-start").onclick=()=>{
    if(practiceRun||!editor)return;
    stopPlayback();
    try{
      const plan=selectedPlan(false);
      if(!plan.notes.length)throw Error("当前范围没有可练习的音符。");
      if(plan.duration>180)throw Error("单次练习最长 180 秒，请缩短练习区间或提高速度。");
      const scope=$(".score-play-range"),label=scope.options[scope.selectedIndex]?.textContent||"练习";
      practiceRun={plan,frames:[],start:null,label,bpm:$(".score-bpm").valueAsNumber};
      shownSession=null;$(".score-practice-start").disabled=true;$(".score-practice-stop").disabled=false;
      $(".score-play").disabled=true;$(".score-practice-status").textContent="正在开启麦克风…";renderPractice({frames:[],duration:plan.duration});capture.start();
    }catch(e){$(".score-practice-status").textContent=e.message;}
  };
  $(".score-practice-stop").onclick=()=>finishPractice("已结束练习");
  cleanups.push(bindMicrophoneSource($(".score-practice-source")));
  $(".score-practice-history").onclick=e=>{
    const b=e.target.closest("button");if(!b)return;stopPlayback();
    if(b.dataset.sessionRemove){editor.removeSession(b.dataset.sessionRemove);shownSession=null;renderPractice();persist();}
    else if(b.dataset.sessionShow){shownSession=editor.sessions.find(s=>s.id===b.dataset.sessionShow)||null;renderPractice();}
  };
  $(".score-practice-problems").onclick=e=>{
    const id=e.target.closest("[data-practice-note]")?.dataset.practiceNote;if(!id)return;
    stopPlayback();const n=editor.note(id);if(n){measure=n.measure;selected=id;render();}
  };
  let activePreviewSrc=null,saveChain=Promise.resolve();
  function setPreview(src){if(src===activePreviewSrc&&src)return;activePreviewSrc=src||null;if(localURL){URL.revokeObjectURL(localURL);localURL=null;}preview.hidden=!src;$(".score-placeholder").hidden=!!src;if(src) preview.src=src;else preview.removeAttribute("src");}
  function fmtClock(t){const s=Math.max(0,Number(t)||0),p=n=>String(n).padStart(2,"0");return [...(s>=3600?[Math.floor(s/3600)]:[]),Math.floor(s/60)%60,Math.floor(s%60)].map(p).join(":");}
  let bookId=hasBook?courseContext.bookId:null,bookRevision=hasBook?(courseContext.revision||0):0;
  function persist(){
    if(courseContext?.onSave){
      const snapshot=editor.export();
      $(".score-storage").textContent=hasCourse?"正在保存课程乐谱…":"正在保存到乐谱册…";
      saveChain=saveChain.then(()=>courseContext.onSave(snapshot,measure)).then(()=>{if(!closed)$(".score-storage").textContent=hasCourse?"已保存到课程乐谱":"已保存到乐谱册";}).catch(()=>{if(!closed)$(".score-storage").textContent=hasCourse?"保存课程乐谱失败，请导出备份":"保存乐谱册失败，请导出备份";});
      return;
    }
    const snapshot=editor.export();
    try{localStorage.setItem(DRAFT,JSON.stringify({data:snapshot,measure,bookId,revision:bookRevision}));$(".score-storage").textContent="已自动保存";}catch{$(".score-storage").textContent="自动保存不可用，请保存校对稿";}
    $(".score-storage").textContent="正在保存到乐谱册…";
    saveChain=saveChain.then(()=>saveStandaloneScore({id:bookId,revision:bookRevision,score:snapshot,measure})).then(saved=>{
      bookId=saved.id;bookRevision=saved.revision;
      try{localStorage.setItem(DRAFT,JSON.stringify({data:snapshot,measure,bookId,revision:bookRevision}));}catch{}
      if(!closed)$(".score-storage").textContent="已保存到乐谱册";
    }).catch(()=>{if(!closed)$(".score-storage").textContent="乐谱册保存失败，草稿仍在本机";});
  }
  function load(data,m=1,{replace=false}={}){
    const next=new ScoreEditor(data);stopPlayback();editor=next;slurStart=slurEnd=beamStart=beamEnd=rangeStart=rangeEnd=rangeEdit=null;shownSession=null;measure=Math.max(1,Math.min(m,editor.measures));selected=null;
    if(!hasBound&&replace){bookId=null;bookRevision=0;}
    setPreview(data.preview||null);$(".score-filename").textContent=data.source||"已识别乐谱";$(".score-work").hidden=false;render();
    status.textContent=[!correction?"练习笔记独立于原谱校对。":"",data.truncated?"模型输出可能截断。":"",...(data.warnings||[])].filter(Boolean).join("；");
  }
  function renderChord(n){
    $(".score-chord-panel").hidden=!correction||!n;if(!correction||!n)return;
    const group=editor.chordMembers(n._id).sort((a,b)=>a.midi-b.midi),ids=group.map(x=>x._id),key=ids.join("|");
    if(key!==headGroupKey){$(".score-chord-error").hidden=true;headGroupKey=key;multiHead=false;headSelection.clear();$(".score-chord-input").hidden=true;$(".score-copy-group-form").hidden=true;}
    $(".score-chord-name").textContent=group.length>1?"同组 · "+group.length+" 音":"当前音组";
    $(".score-chord-heads").hidden=group.length===1;
    $(".score-chord-heads").innerHTML=group.map(x=>`<button type="button" class="border ${(multiHead?headSelection.has(x._id):x._id===selected)?"active":""}" data-head="${x._id}" aria-pressed="${multiHead?headSelection.has(x._id):x._id===selected}">${esc(pitchInfo(x,editor.header(x.measure,x.staff,"key")).name)}</button>`).join("");
    $(".score-select-heads").textContent=multiHead?"退出多选":"多选";
    $(".score-select-heads").hidden=group.length<2;
    $(".score-delete-heads").hidden=!multiHead;$(".score-delete-heads").disabled=!headSelection.size;
    $(".score-delete-group").hidden=group.length<2;$(".score-transpose-heads-down").hidden=$(".score-transpose-heads-up").hidden=group.length<2;
    $(".score-duplicate").textContent=group.length>1?"复制整组":"复制到下一拍";$(".score-duplicate").disabled=n.grace;
    $(".score-split-head").hidden=group.length<2&&!editor.simultaneous(n._id).some(x=>x._id!==n._id&&x.staff===n.staff&&x.voice===n.voice);
    $(".score-arpeggio-choice").closest("label").hidden=group.length<2;
    $(".score-arpeggio-choice").value=n.arpeggio||"none";$(".score-tremolo-choice").value=String(n.tremolo||0);$(".score-tremolo-choice").disabled=n.duration>=4&&!n.grace;
    const candidates=editor.simultaneous(n._id).filter(x=>!ids.includes(x._id)&&!group.some(a=>a.midi===x.midi));
    $(".score-merge-target").innerHTML=candidates.map(x=>`<option value="${x._id}">${esc(pitchInfo(x).name)} · 谱表 ${x.staff} / 声部 ${esc(x.voice)}</option>`).join("");
    $(".score-merge-label").hidden=$(".score-merge-head").hidden=!candidates.length;
    $(".score-duration-label").textContent=group.length>1?"整组时值":"时值";
    $(".score-exact-label").textContent=group.length>1?"整组精确时值":"精确时值";
    $(".score-onset-label").textContent=group.length>1?"整组拍位置":"拍位置";
    $(".score-delete").textContent=group.length>1?"删除所选单音":"删除音符";
  }
  function chordAction(fn){
    stopPlayback();try{const id=fn();if(typeof id==="string")selected=id;$(".score-chord-error").hidden=true;render();persist();}catch(e){$(".score-chord-error").textContent=e.message;$(".score-chord-error").hidden=false;}
  }
  function render(){
    const bar=editor.bar(measure);
    if(!bar.some(n=>n._id===selected))selected=bar[0]?._id||null;
    const capSrc=editor.source.captureSources?.measureMap?.[measure]||null;
    const capBar=$(".score-capture-bar");
    if(capSrc){
      capBar.hidden=false;
      $(".score-capture-info").textContent=`来源片段 ${fmtClock(capSrc.videoTime)}（原第 ${capSrc.originalMeasure} 小节）`;
      const jumpBtn=$(".score-jump-video");
      jumpBtn.textContent=`▶ 跳回视频 ${fmtClock(capSrc.videoTime)}`;
      jumpBtn.hidden=!(courseContext?.onJumpVideo);
      jumpBtn.onclick=()=>{const targetLesson=editor.source.captureSources?.lessonId??courseContext?.lessonId;courseContext?.onJumpVideo?.(targetLesson,capSrc.videoTime);};
      if(capSrc.imageUrl)setPreview(capSrc.imageUrl);
    }else{capBar.hidden=true;}
    $(".score-count").textContent=`${editor.notes.length} 音符 · ${editor.reviewed.size}/${editor.measures} 小节已确认`;
    $(".score-measure").value=measure;$(".score-measure").max=editor.measures;
    $(".score-prev").disabled=measure<=1;$(".score-next").disabled=measure>=editor.measures;
    $(".score-undo").disabled=!editor.undoStack.length;$(".score-redo").disabled=!editor.redoStack.length;
    const annotatedBars=new Set((correction?[]:editor.notes).filter(n=>annotationLabels(n.annotation).length).map(n=>n.measure));
    for(const m of correction?[]:Object.keys(editor.measureNotes))annotatedBars.add(Number(m));
    $(".score-bars").innerHTML=Array.from({length:editor.measures},(_,i)=>`<button class="${i+1===measure?"active":""} ${editor.reviewed.has(i+1)?"reviewed":""} ${annotatedBars.has(i+1)?"annotated":""}" data-bar="${i+1}" aria-label="第${i+1}小节${editor.reviewed.has(i+1)?"，已确认":""}${annotatedBars.has(i+1)?"，有练习笔记":""}">${i+1}</button>`).join("");
    $(".score-bars .active")?.scrollIntoView({block:"nearest",inline:"nearest"});
    const staves=[...new Set([...bar.map(n=>n.staff),...editor.headers.filter(h=>h.measure<=measure).map(h=>h.staff)])].sort((a,b)=>a-b);
    $(".score-staves").innerHTML=scoreSystemSVG(editor,measure,staves.length?staves:[1],selected,!correction&&$(".score-show-marks").checked);
    $(".score-notes").innerHTML=bar.map(n=>`<button class="${n._id===selected?"active":""}" data-note="${n._id}">${esc(pitchInfo(n,editor.header(measure,n.staff,"key")).name)}<small>${n.onset} · ${n.duration}</small>${!correction&&annotationLabels(n.annotation).length?`<span class="score-note-marked" title="有演奏笔记">●</span>`:""}</button>`).join("")||"<span>本小节没有已识别的音符</span>";
    $(".score-warnings").textContent=[...editor.warnings(measure),...new Set([...body.querySelectorAll(".score-beam-layout-warning")].map(x=>x.textContent))].join("  ");
    const n=editor.note(selected);$(".score-fields").hidden=!n||editMode!=="correction";renderAnnotations(n);renderSlurs();renderSpecialBeams();renderRanges();if(editMode==="practice"&&!practiceRun)renderPractice();$(".score-audition").disabled=!n;$(".score-play").disabled=!!practiceRun||player.state==="loading"||!editor.notes.length;
    $(".score-selection").textContent=n?`${pitchInfo(n,editor.header(measure,n.staff,"key")).name} · ${pureFifthHz(n,editor.header(measure,n.staff,"key")).toFixed(2)} Hz · 声部 ${n.voice}`:"没有音符";
    if(n){
      const pitch=pitchInfo(n,editor.header(measure,n.staff,"key"));
      $(".score-solfege").textContent="· "+(["Do","Re","Mi","Fa","Sol","La","Si"]["CDEFGAB".indexOf(pitch.letter)])+accidentalGlyph(pitch.accidental);
      $(".score-pitch-reference").textContent="MIDI "+n.midi;
      $(".score-pitch-error").hidden=true;
      $(".score-down").disabled=n.midi===0;$(".score-up").disabled=n.midi===127;
      body.querySelectorAll("[data-field]").forEach(input=>{const k=input.dataset.field;if(input.type==="checkbox")input.checked=!!n[k];else input.value=k==="spelling"?pitch.name:n[k];});
      const stem=$('[data-field="stemDirection"]');
      stem.value=editor.beamGroupDirection(n._id);
      stem.disabled=n.duration>=4&&!n.grace;
      const info=editor.beamGroupInfo(n._id),group=info?.notes||[n],eventCount=info?.events.length||1;
      const mixed=$('[data-field="beamMixed"]'),fan=$('[data-field="beamFan"]');
      mixed.checked=!!info?.mixed;mixed.disabled=!info||new Set(group.map(x=>x.staff)).size>1;fan.value=info?.fan||"none";fan.disabled=!info||!info.links.some(r=>r.levels>1);
      $(".score-beam-mixed-field").hidden=!info;$(".score-beam-fan-field").hidden=!info||fan.disabled;
      const conflicts=new Set(group.map(x=>x.stemDirection).filter(x=>x!=="auto")).size>1;
      $(".score-beam-summary").textContent=eventCount>1?`${eventCount} 个节奏位置${info?.mixed?" · 独立朝向":conflicts?" · 朝向冲突已统一":""}${new Set(group.map(x=>x.measure)).size>1?" · 跨小节":""}`:"";
      const hook=$('[data-field="beamHookDirection"]');
      hook.value=n.beamHookDirection||"auto";
      hook.disabled=!editor.beamHookEditable(n._id);
      hook.title=hook.disabled?"仅当符梁组内部存在未连接的高层短符梁时可调整":"修改未连接的高层短符梁方向";
      $(".score-beam-hook-field").hidden=hook.disabled;
      const hookLevels=editor.beamHookLevels(n._id);$(".score-hook-levels").innerHTML=hookLevels.length>1?hookLevels.map(level=>`<label>第 ${level} 层短梁<select data-hook-level="${level}" aria-label="第 ${level} 层短梁方向"><option value="auto"${!n.beamHookLevels?.[level]?" selected":""}>沿用总体方向</option><option value="left"${n.beamHookLevels?.[level]==="left"?" selected":""}>← 向左</option><option value="right"${n.beamHookLevels?.[level]==="right"?" selected":""}>向右 →</option></select></label>`).join(""):"";
      for(const [selector,offset] of [[".score-beam-prev",-1],[".score-beam-next",1]]){
        const control=$(selector),neighbor=editor.beamNeighbor(n._id,offset);
        control.disabled=!neighbor;
        control.innerHTML=neighbor?'<option value="0">不连接</option>'+Array.from({length:neighbor.max},(_,i)=>`<option value="${i+1}">${i+1} 道符梁</option>`).join(""):'<option value="0">无可连接音符</option>';
        control.value=String(neighbor?.levels||0);
        control.title=neighbor?noteLabel(neighbor.note._id):"连接连续短音、同组装饰音或跨小节相邻短音；特殊符梁请使用下方设置";
        if(neighbor&&neighbor.note.measure!==measure)control.options[0].textContent=`不连接（第 ${neighbor.note.measure} 小节）`;
      }
      stem.title=stem.disabled?"全音符没有符干与符尾":"调整符干和符尾的方向";
      const duration=$(".score-duration"), match=DURATIONS.find(([v])=>Math.abs(v-n.duration)<1e-6);
      duration.value=match?String(match[0]):"custom";
    }
    renderChord(n);
    $(".score-reviewed").checked=editor.reviewed.has(measure);$(".score-export").disabled=editor.reviewed.size!==editor.measures;
    $(".score-kern").disabled=!(editor.source.kern||editor.source.originalKern);
  }
  function changeBar(m){stopPlayback();measure=Math.min(editor.measures,Math.max(1,m));selected=null;render();}
  function change(patch,shift=false){stopPlayback();try{
    const n=editor.note(selected);if(!n)return;
    if("spelling" in patch){Object.assign(patch,parsePitchName(patch.spelling));}
    editor.update(selected,patch,{shiftFollowing:shift&&$(".score-shift").checked});
    if("measure" in patch)measure=patch.measure;
    render();persist();
  }catch(e){status.textContent=e.message;render();if("spelling" in patch){$(".score-pitch-error").textContent=e.message;$(".score-pitch-error").hidden=false;}}}
  $(".score-duration").innerHTML='<option value="custom">自定义</option>'+DURATIONS.map(([v,l])=>`<option value="${v}">${l}</option>`).join("");
  $(".score-duration").onchange=e=>{if(e.target.value!=="custom")change({duration:Number(e.target.value)},true);};
  body.querySelectorAll("[data-field]").forEach(input=>input.onchange=()=>change({[input.dataset.field]:input.type==="checkbox"?input.checked:input.type==="number"?input.valueAsNumber:input.value},input.dataset.field==="duration"));
  $('[data-field="spelling"]').onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();e.target.blur();}else if(e.key==="Escape"){e.stopPropagation();render();e.target.blur();}};
  for(const [selector,offset] of [[".score-beam-prev",-1],[".score-beam-next",1]])$(selector).onchange=e=>{
    const link=editor.beamNeighbor(selected,offset);if(!link)return;
    stopPlayback();try{editor.setBeam(link.start,link.end,Number(e.target.value));render();persist();}catch(err){status.textContent=err.message;render();}
  };
  $(".score-hook-levels").onchange=e=>{if(!e.target.dataset.hookLevel)return;stopPlayback();try{editor.setBeamHookLevel(selected,Number(e.target.dataset.hookLevel),e.target.value);render();persist();}catch(err){status.textContent=err.message;render();}};
  const transpose=d=>{const n=editor.note(selected);if(n&&n.midi+d>=0&&n.midi+d<=127)change({midi:n.midi+d});};
  $(".score-up").onclick=()=>transpose(1);$(".score-down").onclick=()=>transpose(-1);
  $(".score-staves").onclick=$(".score-notes").onclick=e=>{const item=e.target.closest("[data-note]");if(item){stopPlayback();selected=item.dataset.note;const fromStaff=item.closest("svg");render();if(fromStaff)$(".score-staves [data-note='"+selected+"']")?.focus();}};
  $(".score-staves").onkeydown=e=>{
    const item=e.target.closest("[data-note]");
    if(!item||!["Enter"," ","ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Delete","Backspace"].includes(e.key))return;
    e.preventDefault();e.stopPropagation();stopPlayback();selected=item.dataset.note;
    if(editMode!=="correction"&&["ArrowUp","ArrowDown","Delete","Backspace"].includes(e.key))return;
    if(e.key==="ArrowUp"||e.key==="ArrowDown") transpose(e.key==="ArrowUp"?1:-1);
    else if(e.key==="Delete"||e.key==="Backspace"){const remaining=editor.chordMembers(selected).find(n=>n._id!==selected)?._id;editor.remove(selected);selected=remaining||null;render();persist();}
    else if(e.key==="ArrowLeft"||e.key==="ArrowRight"){
      const bar=editor.bar(measure),i=bar.findIndex(n=>n._id===selected);
      selected=bar[Math.max(0,Math.min(bar.length-1,i+(e.key==="ArrowRight"?1:-1)))]._id;render();
    }else render();
    if(selected)$(".score-staves [data-note='"+selected+"']")?.focus();
  };
  $(".score-bars").onclick=e=>{const btn=e.target.closest("[data-bar]");if(btn)changeBar(Number(btn.dataset.bar));};
  $(".score-measure").onchange=e=>changeBar(Number.isInteger(e.target.valueAsNumber)?e.target.valueAsNumber:measure);
  $(".score-prev").onclick=()=>changeBar(measure-1);$(".score-next").onclick=()=>changeBar(measure+1);
  $(".score-undo").onclick=()=>{stopPlayback();editor.undo();measure=Math.min(measure,editor.measures);render();persist();};
  $(".score-redo").onclick=()=>{stopPlayback();editor.redo();measure=Math.min(measure,editor.measures);render();persist();};
  $(".score-add").onclick=()=>{stopPlayback();const n=editor.note(selected);selected=editor.add({measure,staff:n?.staff||1,voice:n?.voice||"1",midi:n?.midi??69,onset:n?Math.min(128,n.onset+n.duration):0,duration:1});render();persist();};
  $(".score-chord-heads").onclick=e=>{const b=e.target.closest("[data-head]");if(!b)return;if(multiHead){headSelection.has(b.dataset.head)?headSelection.delete(b.dataset.head):headSelection.add(b.dataset.head);renderChord(editor.note(selected));}else{selected=b.dataset.head;render();}};
  $(".score-add-head").onclick=()=>{$(".score-chord-input").hidden=false;$(".score-head-pitches").value="";$(".score-head-pitches").focus();};
  $(".score-head-cancel").onclick=()=>{$(".score-chord-input").hidden=true;};
  $(".score-chord-input").onsubmit=e=>{e.preventDefault();chordAction(()=>{const pitches=$(".score-head-pitches").value.trim().split(/[\s,，、]+/).filter(Boolean).map(parsePitchName);const id=editor.addHeads(selected,pitches);$(".score-chord-input").hidden=true;return id;});};
  $(".score-select-heads").onclick=()=>{multiHead=!multiHead;headSelection=new Set(multiHead?[selected]:[]);renderChord(editor.note(selected));};
  $(".score-delete-heads").onclick=()=>chordAction(()=>{editor.removeMany([...headSelection]);selected=null;multiHead=false;headSelection.clear();});
  $(".score-delete-group").onclick=()=>chordAction(()=>{editor.removeMany(editor.chordMembers(selected).map(n=>n._id));selected=null;});
  $(".score-transpose-heads-down").onclick=()=>chordAction(()=>editor.transposeGroup(selected,-1));$(".score-transpose-heads-up").onclick=()=>chordAction(()=>editor.transposeGroup(selected,1));
  $(".score-split-head").onclick=()=>chordAction(()=>editor.splitHead(selected));
  $(".score-merge-head").onclick=()=>chordAction(()=>editor.mergeHead(selected,$(".score-merge-target").value));
  $(".score-tremolo-choice").onchange=e=>chordAction(()=>editor.update(selected,{tremolo:Number(e.target.value)}));
  $(".score-duplicate").onclick=()=>{const n=editor.note(selected);if(n){$(".score-copy-onset").value=n.onset+n.duration;$(".score-copy-group-form").hidden=false;$(".score-copy-onset").focus();}};
  $(".score-copy-cancel").onclick=()=>{$(".score-copy-group-form").hidden=true;};
  $(".score-copy-group-form").onsubmit=e=>{e.preventDefault();chordAction(()=>{const id=editor.duplicateGroup(selected,$(".score-copy-onset").valueAsNumber);$(".score-copy-group-form").hidden=true;return id;});};
  $(".score-delete").onclick=()=>{stopPlayback();const remaining=editor.chordMembers(selected).find(n=>n._id!==selected)?._id;editor.remove(selected);selected=remaining||null;render();persist();};
  $(".score-reviewed").onchange=e=>{editor.mark(measure,e.target.checked);render();persist();};
  $(".score-review-next").onclick=()=>{editor.mark(measure,true);changeBar(measure<editor.measures?measure+1:measure);persist();};
  $(".score-save").onclick=()=>download(correction?"乐谱-校对稿.json":"乐谱-练习稿.json",JSON.stringify(editor.export(),null,2));
  $(".score-export").onclick=()=>{if(editor.reviewed.size===editor.measures)download("乐谱-已校对.json",JSON.stringify(editor.export(),null,2));};
  $(".score-kern").onclick=()=>download("乐谱-模型原始.krn",editor.source.originalKern||editor.source.kern,"text/plain;charset=utf-8");
  $(".score-zoom").onchange=e=>preview.style.width=e.target.value+"%";
  $(".score-import").onchange=async e=>{const f=e.target.files[0];if(!f)return;if(editor&&!confirm("打开新校对稿将替换当前自动保存的草稿。建议先保存校对稿，是否继续？")){e.target.value="";return;}try{const data=JSON.parse(await f.text());if(!closed){load(data,1,{replace:true});persist();}}catch(err){status.textContent=err.message;}finally{e.target.value="";}};
  file.onchange=()=>{const f=file.files[0];page.value=1;page.disabled=!/\.pdf$/i.test(f?.name||"");run.disabled=!f;$(".score-filename").textContent=f?.name||"尚未选择文件";status.textContent="点击识别本页。当前校对稿将在识别成功后替换。";if(!editor&&f&&/^image\//.test(f.type)){setPreview(null);localURL=URL.createObjectURL(f);preview.src=localURL;preview.hidden=false;$(".score-placeholder").hidden=true;}};
  run.onclick=async()=>{
    const f=file.files[0],n=page.valueAsNumber;if(!f||busy)return;
    if(f.size>30*1024*1024||!Number.isInteger(n)||n<1||n>9999){status.textContent="文件最大 30 MB，页码须为正整数。";return;}
    if(editor&&!confirm("识别成功后将替换当前自动保存的草稿。建议先保存校对稿，是否继续？"))return;
    busy=true;run.disabled=file.disabled=page.disabled=$(".score-import").disabled=true;controller=new AbortController();status.textContent="正在本地识别，请稍候…";
    try{const res=await fetch(`/recognize-score?page=${n}`,{method:"POST",body:f,headers:{"Content-Type":"application/octet-stream"},signal:controller.signal});const data=await res.json();if(!res.ok||data.error)throw Error(data.error||`识别失败（${res.status}）`);if(!closed){load({...data,source:f.name},1,{replace:true});persist();}}
    catch(e){if(!closed)status.textContent=e.name==="AbortError"?"已停止等待。":e.message;}
    finally{busy=false;if(!closed){run.disabled=file.disabled=$(".score-import").disabled=false;page.disabled=!/\.pdf$/i.test(f.name);}}
  };
  if(hasBound){
    try{load(courseContext.data,courseContext.initialMeasure||1);$(".score-storage").textContent=hasCourse?"课程乐谱已载入":"乐谱册已载入";}
    catch(e){status.textContent=e.message||"无法载入乐谱。";}
  }else{
    try{const saved=JSON.parse(localStorage.getItem(DRAFT)||"null");if(saved?.data){bookId=saved.bookId||null;bookRevision=saved.revision||0;load(saved.data,saved.measure);$(".score-storage").textContent="本机草稿已载入";}}
    catch{status.textContent="无法恢复上次草稿，请打开保存的校对稿。";}
  }
  cleanups.push(()=>{if(practiceRun)finishPractice("已结束练习");capture.stop();player.close();closed=true;controller?.abort();if(localURL)URL.revokeObjectURL(localURL);opened=null;});
}
