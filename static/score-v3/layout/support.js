// Per-type display / edit / playback declaration for S5. Playback stays
// closed until S7; unsupported layout is reported, never silently dropped.
const row=(edit,layout,hit,playback,note)=>({edit,layout,hit,playback,note});
export const NOTATION_SUPPORT=Object.freeze({
  head:row("command","scene","scene",false,"音高、提示变音、菱形符头可编辑可显示"),
  rest:row("command","scene","scene",false,"普通/附点/全小节休止可显示"),
  beam:row("command","scene","scene",false,"多层、短梁、羽状、混合方向、跨休止/小节/谱表"),
  tie:row("command","scene","scene",false,"按符头端点显示；跨系统分段续接"),
  slur:row("command","scene","scene",false,"方向与嵌套按跨度由近到远分配弧位"),
  tuplet:row("command","scene","scene",false,"数字与括号独立于符梁"),
  grace:row("command","scene","scene",false,"组内顺序可改；主音未锚定则提示"),
  bow:row("command","scene","scene",false,"原谱弓向，与练习注释分开"),
  fingering:row("command","scene","scene",false,"原谱指法锚定符头"),
  articulation:row("command","scene","scene",false,"重音、顿弓、保持等"),
  dynamic:row("command","scene","scene",false,"力度记号"),
  tempo:row("command","scene","scene",false,"速度；播放积分属 S7"),
  ornament:row("command","scene","scene",false,"颤音/波音/回音/泛音"),
  arpeggio:row("command","scene","scene",false,"多音符组琶音"),
  tremolo:row("command","scene","scene",false,"单音震音斜线；不改写时值"),
  alternation:row("none","scene","scene",false,"交替震音按两端事件画斜线，不改写时值"),
  hairpin:row("none","scene","scene",false,"渐强渐弱按端点画楔形，跨系统分段续接"),
  octave:row("none","scene","scene",false,"八度记号按端点画虚线，跨系统分段续接"),
  accidental:row("derived","scene","none",false,"显示由调号、小节状态和 display 派生"),
  "practice-text":row("command","optional","none",false,"个人注释默认不进入原谱排版")
});
export function supportOf(kind){return NOTATION_SUPPORT[kind]??{edit:"none",layout:"preserve",hit:"none",playback:false,note:"未声明类型只保留，不降级成音符"};}
