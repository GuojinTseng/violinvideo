// Synthetic S6.5 exercise. The known bar length and empty second voice make
// insertion and a safe halfway split testable without inventing source facts.
import {createEmptySnapshot} from "./domain/document.js";

const fraction=(num,den=1)=>({num:String(num),den:String(den)});
export function createNoviceSample(id){
  const doc=createEmptySnapshot(id),s=doc.score;
  const measure=s.measureOrder[0],staff=Object.keys(s.staves)[0],voice=Object.keys(s.voices)[0],part=s.voices[voice].part;
  s.measures[measure]={label:"1",mode:"regular",length:fraction(1)};
  const second="obj-"+doc.identity.nextId++;
  s.voices[second]={part,label:"2"};
  const mark=value=>{
    const key="obj-"+doc.identity.nextId++;
    s.marks[key]={anchor:{kind:"time",measure,offset:fraction(0),side:"after"},scope:{kind:"staff",id:staff},value};
  };
  mark({kind:"clef",sign:"G",line:2,octaves:0});
  mark({kind:"key",alterations:[{step:"F",alter:1}]});
  mark({kind:"meter",groups:[4],unit:4});
  for(const [offset,step] of [[fraction(0),"G"],[fraction(1,4),"A"],[fraction(1,2),"B"]]){
    const event="obj-"+doc.identity.nextId++,head="obj-"+doc.identity.nextId++;
    s.events[event]={kind:"noteGroup",voice,staff,position:{kind:"time",measure,offset,side:"after"},duration:{kind:"written",base:fraction(1,4),dots:0},stem:"auto"};
    s.heads[head]={event,step,octave:4,alter:0,display:"auto",shape:"normal"};
  }
  return doc;
}
