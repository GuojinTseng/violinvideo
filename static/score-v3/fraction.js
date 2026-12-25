// Exact nonnegative quarter-note units. JSON boundary: canonical decimal strings.
// BigInt is internal only; derived floats must never replace persisted fractions.
const UINT = /^(0|[1-9][0-9]*)$/;
const POS = /^[1-9][0-9]*$/;
const MAX_DIGITS = 256; // imported numeric field limit, not a musical assumption
const MAX_DOTS = 64; // computation guard; report unsupported input rather than approximate
function gcd(a,b) { while(b) [a,b]=[b,a%b]; return a; }
function reduced(n,d) {
  if(n<0n || d<=0n) throw RangeError("分数必须非负且分母为正。");
  const g=gcd(n,d);
  const num=String(n/g),den=String(d/g);
  if(num.length>MAX_DIGITS||den.length>MAX_DIGITS) throw RangeError("分数超出精确计算上限。");
  return Object.freeze({num,den});
}
function parts(value) {
  if (!value || typeof value.num!=="string" || typeof value.den!=="string" ||
      value.num.length>MAX_DIGITS || value.den.length>MAX_DIGITS ||
      !UINT.test(value.num) || !POS.test(value.den)) throw TypeError("非法分数字段。");
  return [BigInt(value.num),BigInt(value.den)];
}
export function fraction(value) { return reduced(...parts(value)); }
export function isCanonical(value) {
  try { const f=fraction(value); return Object.keys(value).length===2&&f.num===value.num&&f.den===value.den; } catch { return false; }
}
export function add(a,b) { const [n,d]=parts(a),[m,e]=parts(b);return reduced(n*e+m*d,d*e); }
export function subtract(a,b) { const [n,d]=parts(a),[m,e]=parts(b);return reduced(n*e-m*d,d*e); }
export function multiply(a,b) { const [n,d]=parts(a),[m,e]=parts(b);return reduced(n*m,d*e); }
export function divide(a,b) { const [n,d]=parts(a),[m,e]=parts(b);return reduced(n*e,d*m); }
export function compare(a,b) { const [n,d]=parts(a),[m,e]=parts(b),diff=n*e-m*d;return diff<0n?-1:diff>0n?1:0; }
export const ZERO=Object.freeze({num:"0",den:"1"});
export const ONE=Object.freeze({num:"1",den:"1"});
function positive(value) {
  const f=fraction(value);
  if (f.num==="0") throw RangeError("时值必须为正。");
  return f;
}
// 'ratios' entries represent each tuplet normal/actual factor, in exact units.
// Exact duration already includes all ratios; measure rests use actual known length.
export function durationValue(duration, {ratios=[], measureLength=null, isRest=false}={}) {
  if (duration?.kind==="exact") return positive(duration.value);
  if (duration?.kind==="measure") {
    if (!isRest) throw Error("全小节时值仅适用于休止。");
    return measureLength===null ? null : positive(measureLength);
  }
  if (duration?.kind!=="written") throw Error("未知时值类型。");
  if (!Number.isInteger(duration.dots)||duration.dots<0||duration.dots>MAX_DOTS) throw RangeError("附点数量无效或超出计算上限。");
  const den=2n**BigInt(duration.dots);
  let result=multiply(positive(duration.base),reduced(2n*den-1n,den));
  for (const ratio of ratios) result=multiply(result,positive(ratio));
  return result;
}
