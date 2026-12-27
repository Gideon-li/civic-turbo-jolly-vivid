import assert from "node:assert/strict";
import test from "node:test";
import { capitalColumns, capitalFeatures, type CapitalEvent } from "./capital-features.ts";
import type { Point } from "./contest.ts";
import type { Bar } from "./types.ts";

const day=(t:number)=>new Date(Date.UTC(2025,0,2+t)).toISOString().slice(0,10);
const main="sh600009",peer="sh600029",star="sh688981";
function fixture(){
  const bars=new Map<string,Bar[]>();
  const symbols=[main,peer,star];
  for(const symbol of ["sh000300",...symbols])
    bars.set(symbol,Array.from({length:16},(_,t)=>({date:day(t),open:100,high:100,low:100,close:100,volume:30})));
  const batches=[12,13].map(t=>symbols.map((symbol):Point=>({date:day(t),symbol,t,
    target:day(t+1),ref:day(t+1),x:[],baseline:.5,up:null,regime:"震荡",board:""})));
  return {bars,batches};
}
const event=(kind:CapitalEvent["kind"],symbol:string,t:number,value:number,delay=1):CapitalEvent=>
  ({kind,symbol,date:day(t),value,available:day(t+delay),history:true});
const near=(x:number,y:number)=>assert.ok(Math.abs(x-y)<1e-10);

test("B4 preserves dimensions and labels, blanks and genuine zeros are distinguishable",()=>{
  const {batches,bars}=fixture();
  const result=capitalFeatures(batches,bars,[event("flow",peer,11,0),event("billboard",peer,11,0)]);
  for(const groups of result.values()){
    assert.deepEqual(groups.map(g=>g.length),capitalColumns.map(g=>g.length));
    assert.ok(groups.flat().every(Number.isFinite));
  }
  const first=result.get(day(12)+"/"+main)!;
  const other=result.get(day(12)+"/"+peer)!;
  assert.deepEqual(first[0].slice(0,3),[-1,0,0]);
  assert.deepEqual(other[0].slice(0,3),[1,0,1]);
  assert.equal(first[2][5],0);
  assert.equal(other[2][5],1);
  assert.deepEqual(result.get(day(12)+"/"+star)![3],Array(12).fill(0));
});

test("B4 never uses future prices, labels, late releases or later cross sections",()=>{
  const {batches,bars}=fixture();
  const initial=capitalFeatures([batches[0]],bars,[]);
  for(const b of batches) for(const r of b) r.up=true;
  Object.assign(bars.get(main)![13],{close:105,high:108});
  const result=capitalFeatures(batches,bars,[event("flow",main,12,.04),
    event("billboard",main,10,9e6,3),event("margin","market",11,.001,2),event("flow",peer,14,.8)]);
  for(const [k,v] of initial) assert.deepEqual(result.get(k),v);
  const next=result.get(day(13)+"/"+main)!;
  assert.equal(next[0][1],.04);
  assert.equal(next[2][0],2);
  assert.equal(next[2][1],.001);
  assert.equal(next[2][7],3);
  near(next[2][8],Math.asinh(9));
});

test("B4 detects continuous inflow and price divergence only on matched dates",()=>{
  const {batches,bars}=fixture();
  Object.assign(bars.get(main)![11],{low:98,close:98});
  const rows=[11,10,8].map(t=>event("flow",main,t,.06));
  const result=capitalFeatures(batches,bars,[...rows,event("margin","market",9,.01)]);
  const first=result.get(day(12)+"/"+main)!;
  const second=result.get(day(13)+"/"+main)!;
  assert.equal(first[0][4],2);
  assert.equal(first[0][6],1);
  assert.equal(first[2][0],-1);
  assert.equal(first[2][1],0);
  assert.equal(second[0][0],-1);
  assert.equal(second[0][1],0);
  assert.equal(second[0][4],0);
  assert.equal(second[0][6],0);
});

test("B4 respects different board thresholds and uses observed sample breadth only",()=>{
  const {batches,bars}=fixture();
  Object.assign(bars.get(main)![11],{close:110,high:110});
  Object.assign(bars.get(main)![12],{close:121,high:121,volume:60});
  Object.assign(bars.get(peer)![12],{close:106,high:110});
  Object.assign(bars.get(star)![12],{close:110,high:110});
  const result=capitalFeatures([batches[0]],bars,[]);
  assert.deepEqual(result.get(day(12)+"/"+main)![1],[1,0,0,2,0,2,0,1/3,0,.5,1/3,1/3]);
  assert.equal(result.get(day(12)+"/"+star)![1][0],0);
  assert.equal(result.get(day(12)+"/"+peer)![1][2],1);
});

test("B4 sector flow shifts use complete matched peers and exclude the subject",()=>{
  const {batches,bars}=fixture();
  const events=Array.from({length:10},(_,i)=>event("flow",peer,i+2,i<5?-.1:.05));
  const group=capitalFeatures([batches[0]],bars,events).get(day(12)+"/"+main)![3];
  assert.equal(group[6],1);
  near(group[7],.05);
  near(group[10],.15);
  const partial=capitalFeatures([batches[0]],bars,events.slice(1)).get(day(12)+"/"+main)![3];
  assert.equal(partial[9],0);
  assert.equal(partial[10],0);
});

test("B4 rejects bad events, invalid sessions and missing prices",()=>{
  const {batches,bars}=fixture();
  const valid=event("flow",main,11,.04);
  for(const events of [[valid,valid],[{...valid,value:1.1}],[{...valid,available:day(10)}],
    [event("margin",peer,10,0)],[event("billboard",main,9,Infinity)]])
    assert.throws(()=>capitalFeatures(batches,bars,events));
  assert.throws(()=>capitalFeatures([[batches[0][0],batches[0][0]]],bars,[]));
  assert.throws(()=>capitalFeatures(batches.slice().reverse(),bars,[]));
  bars.get(main)!.splice(5,1);
  assert.throws(()=>capitalFeatures(batches,bars,[]));
});
