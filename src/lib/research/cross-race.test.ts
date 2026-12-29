import {test} from "node:test";
import assert from "node:assert/strict";
import {allocation,crossLive,crossRace} from "./cross-race.ts";
import {crossMetrics} from "./cross-metrics.ts";
import type {CrossRow} from "./cross-features.ts";

const date=(i:number)=>new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10);
const pool=Array.from({length:12},(_,j)=>"sh6000"+String(10+j));
const probs=(j:number)=>[.4+.01*j,.4+.01*j,.55-.01*j,.54-.01*j,.53-.01*j,.52-.01*j];
const weights=[1,0,0,0,0,0];
const signals=pool.map((symbol,j)=>({symbol,date:date(0),target:date(1),excess:j/100-.05,
  probs:[...probs(j),probs(j)[0]],original:.48+j/100,momentum:j/100}));
const stats=crossMetrics([signals]);
const calls=()=>new Map(signals.map((s,i)=>[s.date+"/"+s.symbol,{...s,weights,ref:date(1),selected:i>=2}]));
const paths=weights.map(()=>[{date:date(0),nav:1},{date:date(1),nav:1},{date:date(2),nav:1}]);

test("only realized labels and portfolio closes move the independent weights",()=>{
  const feedback=Array.from({length:124},(_,i)=>({date:date(i+1),stats,live:i===0}));
  const first=allocation(feedback,paths,date(1));
  const altered=structuredClone(paths);
  altered[0][2].nav=.2;
  assert.deepEqual(allocation(feedback,altered,date(1)),first);
  assert.ok(allocation(feedback,altered,date(2)).weights[0]<allocation(feedback,paths,date(2)).weights[0]);
  assert.deepEqual(allocation(feedback,paths,date(0)).weights,weights.map(()=>1/6));
  assert.equal(first.observations,1);
  assert.equal(first.liveDays,1);
  const late=allocation(feedback,paths,date(124));
  assert.equal(late.observations,120);
  assert.equal(late.liveDays,0);
  assert.ok(late.diagnostics[0].correlationPenalty>.99);
  assert.ok(Math.abs(late.weights.reduce((s,v)=>s+v)-1)<1e-10);
  assert.ok(late.weights[0]>late.weights[2]);
});

test("live settlement groups by actual index date and never substitutes an unranked security",()=>{
  const issued=calls();
  const missing=issued.get(date(0)+"/"+pool[11])!;
  const partial:Parameters<typeof crossLive>[0]=new Map(issued);
  partial.set(date(0)+"/"+pool[11],{...missing,ref:date(3),target:undefined,excess:undefined});
  const pending=crossLive(partial,date(0));
  assert.equal(pending.issued,12);
  assert.equal(pending.n,0);
  assert.equal(pending.models[6].topRate,null);
  const settled=crossLive(partial,date(1));
  assert.equal(settled.n,11);
  assert.equal(settled.models[6].topN,9);
  assert.equal(settled.models[6].topHits,5);
  assert.equal(settled.bySymbol[pool[1]].picks,0);
});

function example(){
  const bars=new Map(["sh000300",...pool].map(symbol=>[symbol,Array.from({length:5},(_,i)=>({
    date:date(i),open:100,close:101,low:99,high:102,volume:100,
  }))]));
  const rows:CrossRow[][]=Array.from({length:4},(_,i)=>pool.map((symbol,j)=>({
    date:date(i),target:date(i+1),symbol,groups:[],momentum:j/100,excess:i<3?.02:null,
  })));
  const folded={h:1 as const,folds:rows.map(([r])=>({h:1 as const,from:r.date,to:r.date,through:r.date,
    n:300,dates:120,calibration:120})),scores:rows.flatMap(b=>b.map((_,j)=>probs(j)))};
  const baseline=new Map(rows.flat().map((r,i)=>[r.date+"/"+r.symbol,.5-(i%12)/100]));
  return {rows,folded,baseline,bars};
}

test("revisions cannot replace first calls, alter the issued pool or overwrite frozen weights",()=>{
  const {rows,folded,baseline,bars}=example();
  rows[0].pop();
  folded.scores.splice(11,1);
  const v=crossRace(rows,folded,baseline,calls(),bars);
  assert.equal(v.feedback,12);
  assert.equal(v.all.n,36);
  assert.equal(v.all.models[6].topHits,26);
  assert.equal(v.all.models[6].topN,30);
  assert.equal(v.all.models[7].topHits,26);
  assert.equal(v.signals.filter(s=>s.selected).length,10);
  assert.ok(v.risk[0].models[6].net!>v.risk[1].models[6].net!);
  assert.equal(v.liveDays,1);
  assert.equal(v.omitted[0].topN,20);
  assert.equal(v.omitted[1].topN,30);
});

test("misaligned folds, missing controls and future outcomes are rejected",()=>{
  const {rows,folded,baseline,bars}=example();
  const run=()=>crossRace(rows,folded,baseline,new Map(),bars);
  rows[3][1].excess=.05;
  assert.throws(run,/未到期/);
  rows[3][1].excess=null;
  baseline.delete(date(3)+"/"+pool[1]);
  assert.throws(run,/对照/);
  folded.folds[0].through=date(1);
  assert.throws(run,/错位/);
});
