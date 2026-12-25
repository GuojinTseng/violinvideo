// Explicit capability registry, not a plugin runtime. Unknown kinds never
// fall through to noteGroup or claim support for layout/playback/export.
const kinds={
  structure:["part","staff","voice","measure","head"],
  event:["noteGroup","rest"],
  mark:["clef","key","meter","barline","tempo","tremolo","bow","articulation","fingering","dynamic","ornament","text","navigation","arpeggio"],
  relation:["tie","slur","hairpin","octave","alternation","beam","tuplet","grace","repeat","ending","jump","multiRest"],
  auxiliary:["asset","page","run","region","provenance","pending","issue","confirmation","annotation","session","extension"]
};
const known=Object.freeze({read:"snapshot",validate:"shape-and-references",import:"not-implemented",edit:false,
  layout:false,hit:false,playback:false,exchange:false,draft:"preserve",downgrade:"not-implemented"});
const unknown=Object.freeze({read:"opaque",validate:"size-only",import:"isolate",edit:false,
  layout:false,hit:false,playback:false,exchange:false,draft:"preserve-original",downgrade:"blocked"});
export const OBJECT_KINDS=Object.freeze(Object.fromEntries(Object.entries(kinds).map(([family,list])=>[family,Object.freeze(list)])));
const opaqueKnown=Object.freeze({...known,read:"opaque-envelope",validate:"envelope-and-size"});
export function capability(family,kind){
  if(family==="auxiliary"&&["session","extension","pending"].includes(kind))return opaqueKnown;
  return Object.hasOwn(OBJECT_KINDS,family)&&OBJECT_KINDS[family].includes(kind)?known:unknown;
}
export function compatibility(doc){
  const blockers=[];
  for(const [name,x] of Object.entries(doc.extensions)){
    // No extension implementation is registered in S1. Noncritical extension
    // stays opaque. Critical extension must prevent future editing.
    if(x.requiredForEdit)blockers.push(Object.freeze({code:"required-extension",name,version:x.version}));
  }
  return Object.freeze({schemaVersion:3,editBlockers:Object.freeze(blockers),canEdit:false});
}
