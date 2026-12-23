import test from "node:test";
import assert from "node:assert/strict";
import { allocate, gate, pairCandidates, qualifies, regimeRace } from "./regime-race.ts";
import type { MarketState, RegimeKey } from "./regime-state.ts";
import type { RaceRow } from "./boost.ts";

const day=(i:number)=>new Date(Date.UTC(2025,0,6+i+2*Math.floor(i/5))).toISOString().slice(0,10);
const state=(key:RegimeKey="range"):MarketState=>({key,month:0,trend:"震荡",leaders:[],policies:0,
  policyThreshold:2,rotation:0,breadth:.5});
const symbol="sh600519";
const vec=(p:number)=>Array<number>(10).fill(p);
function data(n:number,h=1){
  const dates=new Map<string,MarketState>();
  const inputs=Array.from({length:n+1},(_,i)=>{
    const t=i===n?n+h-1:i;
    dates.set(day(t),state());
    return {date:day(t),target:day(t+h),symbol,raw:vec(.6),up:i===n?null:i%2===0,benchmark:.51};
  });
  return {dates,inputs};
}
test("B3 joins both sets by date and symbol, retaining missing labels and the B2 baseline",()=>{
  const row:RaceRow={date:day(0),symbol,target:day(1),probs:Array(7).fill(.4),up:true};
  const alt={...row,symbol:"sz300750",up:false};
  const out=pairCandidates([row,alt],[{...alt,probs:Array(7).fill(.65)},{...row,up:null}]);
  assert.deepEqual(out[0].raw,[...vec(.4).slice(0,5),...vec(.65).slice(0,5)]);
  assert.equal(out[0].benchmark,.65);
  assert.equal(out[1].up,null);
  assert.throws(()=>pairCandidates([row,alt],[row,row]));
  assert.throws(()=>pairCandidates([row],[{...row,target:day(2)}]));
  assert.throws(()=>pairCandidates([row],[{...row,probs:[NaN]}]));
});

test("state votes shrink toward a 60-date pooled control and inactive candidates can return",()=>{
  const history=(key:RegimeKey,n:number,v:number)=>Array.from({length:n},()=>({key,values:[v,...vec(.25).slice(1)]}));
  const losses=[...history("bear",65,.24),...history("bull",60,.26)];
  assert.equal(allocate(losses,"bull").weights[0],0);
  assert.equal(allocate(losses,"bear").support,60);
  assert.ok(allocate(losses,"bear").weights[0]>.1);
  assert.deepEqual(allocate(losses,"range"),allocate(losses));
  assert.ok(allocate([...losses,...history("bull",60,.23)],"bull").weights[0]>.1);
});

test("high confidence needs enough resolved dates, 7 bullish votes and 55% mix",()=>{
  const p=[...Array(7).fill(.6),.42,.32,.2,.55];
  assert.ok(qualifies(p,gate.support));
  assert.ok(!qualifies(p,gate.support-1));
  assert.ok(!qualifies([...p.slice(0,10),.549],gate.support));
  assert.ok(!qualifies([.49,...p.slice(1)],gate.support));
});

test("3-day feedback starts at the target close and goes to the original state",()=>{
  const {dates,inputs}=data(16,3);
  dates.set(day(18),state("bear"));
  const report=regimeRace(3,inputs,dates);
  assert.equal(report.all.all.selected,2); // Issues 14 and 15 have 12 and 13 resolved days.
  assert.equal(report.support,0);
  assert.equal(report.signals[0].selected,false);
  assert.equal(report.allocations.find(g=>g.key==="range")?.support,16);
  inputs.at(-1)!.up=true;
  assert.deepEqual(regimeRace(3,inputs,dates),report);
});

test("frozen calls keep original regime, scores, gate decision and withheld labels",()=>{
  const {dates,inputs}=data(16);
  const call={state:state("policy"),support:17,weights:vec(.1),pooledWeights:vec(.1),
    probs:[...vec(.3),.3,.3,.4],selected:false};
  const first=new Map<string,typeof call & {up?:boolean;target?:string}>([[day(1)+"/"+symbol,{...call,up:false,target:day(2)}],
    [day(2)+"/"+symbol,{...call,up:true,target:day(9)}],
    [day(3)+"/"+symbol,call],[day(16)+"/"+symbol,call]]);
  const r=regimeRace(1,inputs,dates,first);
  assert.equal(r.feedback,1);
  assert.equal(r.all.all.n,14);
  assert.equal(r.all.groups.find(g=>g.key==="policy")?.stats.n,1);
  assert.equal(r.state.key,"policy");
  assert.equal(r.support,17);
  assert.equal(r.signals[0].probs[10],.3);
  assert.equal(r.signals[0].selected,false);
  assert.equal(r.signals[0].hits,8); // Seven resolved ups and the frozen non-rise.
});

test("including abstentions in coverage, never substitute a missing first pick in the control",()=>{
  const {dates,inputs}=data(80);
  const both=inputs.flatMap((r,i)=>[r,{...r,symbol:"sz300750",raw:vec(.41),benchmark:.9,up:i===12?null:false}]);
  const r=regimeRace(1,both,dates);
  assert.equal(r.all.all.active,68);
  assert.equal(r.all.all.coverage,68/160);
  assert.equal(r.all.all.precision,.5);
  assert.equal(r.all.all.control,0);
  assert.equal(r.all.all.refN,67);
  assert.equal(r.recent.all.dates,60);
  assert.equal(r.recent.all.selected,60);
  assert.ok(r.all.all.pickInterval);
  assert.equal(r.all.groups.find(g=>g.key==="bull")?.stats.precision,null);
  assert.equal(r.all.groups.find(g=>g.key==="bull")?.stats.coverage,null);
  assert.equal(r.all.groups.find(g=>g.key==="bull")?.stats.pickInterval,null);
});

test("missing outcomes count as issued even when a high-confidence stock cannot be settled",()=>{
  const {dates,inputs}=data(14);
  inputs[12].up=null;
  const r=regimeRace(1,inputs,dates);
  assert.equal(r.all.all.selected,2);
  assert.equal(r.all.all.checked,1);
  assert.equal(r.all.all.n,13);
  assert.equal(r.support,13);
  assert.equal(r.signals[0].checked,1);
  assert.equal(r.all.all.pickInterval,null);
  assert.throws(()=>regimeRace(1,[...inputs,inputs[0]],dates));
  assert.throws(()=>regimeRace(1,inputs,new Map()));
});
