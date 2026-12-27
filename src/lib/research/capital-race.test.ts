import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCapital, learnCutoff } from "./capital-race.ts";
import type { MarketState } from "./regime-state.ts";

const day=(i:number)=>new Date(Date.UTC(2026,0,5+i)).toISOString().slice(0,10);
const symbols=["sh600519","sz300750","sh601398","sh600036"];
const session=(i:number,h=1)=>({
  date:day(i),target:day(i+h),key:"bull" as const,
  rows:symbols.map(symbol=>({symbol,date:day(i),target:day(i+h),up:true as boolean|null,probs:Array(7).fill(.56)})),
});
const state:MarketState={key:"bull",trend:"偏强",month:1,breadth:.7,policies:1,policyThreshold:5,rotation:0,leaders:[]};
const states=new Map(Array.from({length:16},(_,i)=>[day(i),state]));
const data=Array.from({length:16},(_,i)=>({date:day(i),open:100,high:102,low:99,close:101,volume:100}));
const bars=new Map(["sh000300",...symbols].map(s=>[s,data]));

test("B4 cutoff needs both sufficient dates and resolved calls and discards expired evidence",()=>{
  const history=Array.from({length:10},(_,i)=>session(i));
  assert.equal(learnCutoff(history.slice(1),"bull").threshold,null);
  assert.equal(learnCutoff(history,"bull").threshold,.52);
  history[0].rows[0].up=null;
  assert.equal(learnCutoff(history,"bull").threshold,null);
  const stale=Array.from({length:120},(_,i)=>({...session(i+10),rows:[]}));
  assert.equal(learnCutoff([...history,...stale],"bull").options[0].total,0);
  for(const d of history)for(const row of d.rows)row.up=false;
  assert.equal(learnCutoff(history,"bull").threshold,null);
});

test("B4 waits for three-day labels before screening, holds out the live date and uses the same-size peer",()=>{
  const history=Array.from({length:13},(_,i)=>session(i,3));
  const rows=[...history,session(15,3)].flatMap(d=>d.rows);
  const evaluation=evaluateCapital(rows,states,new Map(),3,bars);
  // Day 12 is the first with ten resolved dates. Only it can enter the test.
  assert.equal(evaluation.validated.active,1);
  assert.equal(evaluation.validated.checked,4);
  assert.equal(evaluation.validated.refN,4);
  assert.equal(evaluation.comparison.n,52);
  assert.equal(evaluation.names.length,4);
  assert.equal(evaluation.risk[0].filtered.pending,4);
  for(const row of rows.slice(-4)) row.up=false;
  assert.deepEqual(evaluateCapital(rows,states,new Map(),3,bars),evaluation);
  assert.throws(()=>evaluateCapital(rows.slice(0,-4),states,new Map(),3,bars),/完整验证期/);
});

test("B4 preserves the original screen and regime when a later replay would have selected stocks",()=>{
  const rows=Array.from({length:12},(_,i)=>session(i)).flatMap(d=>d.rows);
  const first=new Map(rows.slice(-8).map(row=>[row.date+"/"+row.symbol,
    {key:"bear" as const,threshold:null,selected:false}]));
  const evaluation=evaluateCapital(rows,states,first,1,bars);
  assert.equal(evaluation.key,"bear");
  assert.equal(evaluation.threshold,null);
  assert.deepEqual(evaluation.names,[]);
  assert.equal(evaluation.validated.checked,0);
  assert.equal(evaluation.validated.precision,null);
  assert.equal(evaluation.risk[0].filtered.trades,0);
  assert.ok(evaluation.risk[0].all.trades>0);
});
