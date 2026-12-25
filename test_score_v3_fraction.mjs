import {test} from "node:test";
import assert from "node:assert/strict";
import {fraction,isCanonical,add,subtract,multiply,divide,compare,durationValue,ZERO,ONE} from "./static/score-v3/fraction.js";
const f=(n,d=1)=>({num:String(n),den:String(d)});
test("canonical nonnegative fractions and invalid inputs",()=>{
  assert.deepEqual(fraction(f(12,18)),f(2,3));
  assert.deepEqual(fraction(f(0,5)),ZERO);
  assert.equal(isCanonical(f(2,3)),true);assert.equal(isCanonical(f(2,4)),false);
  for(const bad of [f(1,0),f(-1),f(1,-1),{num:1,den:"1"},{num:"01",den:"1"},{num:"1e3",den:"1"},null])
    assert.throws(()=>fraction(bad));
  assert.throws(()=>subtract(ZERO,ONE));assert.throws(()=>divide(ONE,ZERO));
});
test("exact arithmetic beyond number precision, repeated split/merge",()=>{
  const x=f("9007199254740993","9007199254740992");
  assert.equal(compare(x,ONE),1);assert.deepEqual(subtract(x,ONE),f("1","9007199254740992"));
  let value=f(7,3);
  for(let i=0;i<1000;i++){
    const left=divide(value,f(3)),right=subtract(value,left);
    value=add(left,right);
  }
  assert.deepEqual(value,f(7,3));assert.deepEqual(multiply(f(2,3),f(9,4)),f(3,2));
});
test("dotted durations, nested tuplet factors and exact bypass",()=>{
  const written=(base,dots)=>({kind:"written",base,dots});
  assert.deepEqual(durationValue(written(ONE,0)),ONE);
  assert.deepEqual(durationValue(written(ONE,1)),f(3,2));
  assert.deepEqual(durationValue(written(f(1,2),2)),f(7,8));
  assert.deepEqual(durationValue(written(ONE,1),{ratios:[f(2,3),f(4,5)]}),f(4,5));
  assert.deepEqual(durationValue({kind:"exact",value:f(1,3)},{ratios:[f(2,3)]}),f(1,3));
  assert.equal(durationValue({kind:"measure"},{isRest:true}),null);
  assert.deepEqual(durationValue({kind:"measure"},{isRest:true,measureLength:f(3,2)}),f(3,2));
  assert.throws(()=>durationValue({kind:"measure"}));assert.throws(()=>durationValue(written(ZERO,0)));
  assert.throws(()=>durationValue(written(ONE,-1)));assert.throws(()=>durationValue(written(ONE,1000)));
});
