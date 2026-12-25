// A silent, tempo-guided run: compare monophonic microphone frames against
// the written note at the current time, not the nearest chromatic pitch.
export function practiceFrame(plan,position,frame){
  const active=plan.notes.filter(n=>n.start<=position&&position<n.end);
  const distinct=[...new Set(active.map(n=>n.hz.toFixed(5)))];
  const target=distinct.length===1?active[0]:null;
  const db=Number.isFinite(frame.db)?Math.max(-100,Math.min(0,frame.db)):-100;
  const cents=target&&Number.isFinite(frame.pitch)&&frame.pitch>0?1200*Math.log2(frame.pitch/target.hz):null;
  return {t:Math.round(position*1000)/1000,db:Math.round(db*10)/10,cents:cents==null?null:Math.round(cents*10)/10,
    noteId:target?._id||null,measure:target?.measure??plan.bars.find(b=>position>=b.start&&position<b.end)?.measure??null,
    targetHz:target?Math.round(target.hz*100)/100:null,
    reason:target?"single":active.length?"chord":"rest"};
}
export function summarizePractice(frames,plan){
  const avg=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
  const pitches=frames.filter(f=>Number.isFinite(f.cents));
  const voiced=frames.filter(f=>f.db>-70&&f.reason!=="rest");
  const expected=frames.filter(f=>f.reason==="single");
  const byNote={};
  for(const n of plan.notes)byNote[n._id]={noteId:n._id,measure:n.measure,midi:n.midi,hz:n.hz,samples:0,pitched:0,absolute:0,below:0,above:0,db:[],onTarget:0};
  for(const f of frames){
    const n=byNote[f.noteId];if(!n)continue;n.samples++;
    if(f.db>-70)n.db.push(f.db);
    if(f.cents==null)continue;
    n.pitched++;n.absolute+=Math.abs(f.cents);
    if(Math.abs(f.cents)<=16)n.onTarget++;
    if(f.cents < -16)n.below++;if(f.cents>16)n.above++;
  }
  return {frames:frames.length,pitched:pitches.length,coverage:expected.length?pitches.length/expected.length:null,
    meanAbs:avg(pitches.map(f=>Math.abs(f.cents))),within16:pitches.length?pitches.filter(f=>Math.abs(f.cents)<=16).length/pitches.length:null,
    meanDb:avg(voiced.map(f=>f.db)),dbSpread:voiced.length?Math.max(...voiced.map(f=>f.db))-Math.min(...voiced.map(f=>f.db)):null,
    notes:Object.values(byNote).filter(n=>n.samples).map(({db,absolute,...n})=>({...n,meanAbs:n.pitched?absolute/n.pitched:null,meanDb:avg(db),dbSpread:db.length?Math.max(...db)-Math.min(...db):null}))};
}
export function practiceTraceSVG(frames,duration,kind){
  const W=480,H=90,x=t=>24+(W-29)*Math.max(0,Math.min(1,t/Math.max(.01,duration)));
  const pitch=kind==="cents",min=pitch?-60:-80,max=pitch?60:0,y=v=>H-13-(H-23)*(Math.max(min,Math.min(max,v))-min)/(max-min);
  let path="",prev=null;
  for(const f of frames){
    const value=f[kind];
    if(!Number.isFinite(value)){prev=null;continue;}
    const join=prev&&f.t-prev.t<.25&&(!pitch||f.noteId===prev.noteId);
    path+=(join?"L":"M")+x(f.t).toFixed(1)+" "+y(value).toFixed(1);
    prev=f;
  }
  const grid=(pitch?[-60,0,60]:[-80,-40,0]).map(v=>`<path d="M24 ${y(v)}H475" stroke="#454653"/><text x="1" y="${y(v)+3}" font-size="9" fill="#b8b8c8">${v}</text>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${pitch?"音分偏差":"相对音量"}曲线">${grid}<path d="${path}" fill="none" stroke="${pitch?"#6cdbb1":"#c1aaff"}" stroke-width="1.5"/><text x="24" y="86" fill="#b8b8c8" font-size="9">0 s</text><text x="475" y="86" text-anchor="end" fill="#b8b8c8" font-size="9">${duration.toFixed(1)} s</text></svg>`;
}

export function recurringPractice(sessions){
  const results=new Map();
  for(const session of sessions){
    for(const n of session.summary?.notes||[]){
      if(!n.samples)continue;
      const key=n.noteId+"/"+n.midi,entry=results.get(key)||{noteId:n.noteId,midi:n.midi,measure:n.measure,runs:0,pitchRuns:0,volumeRuns:0};
      entry.runs++;
      if(n.pitched>=3&&n.meanAbs>16)entry.pitchRuns++;
      if(n.dbSpread!=null&&n.dbSpread>=10)entry.volumeRuns++;
      results.set(key,entry);
    }
  }
  return [...results.values()].filter(n=>n.pitchRuns>=2||n.volumeRuns>=2).sort((a,b)=>b.pitchRuns+b.volumeRuns-a.pitchRuns-a.volumeRuns).slice(0,8);
}
