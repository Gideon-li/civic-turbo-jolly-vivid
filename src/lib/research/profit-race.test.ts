import test from "node:test";
import assert from "node:assert/strict";
import {allocate,profitLive,profitRace,type ProfitBatch} from "./profit-race.ts";
import {CALIBRATION_UNIVERSE} from "./calibration-universe.ts";
import type {MarketState} from "./regime-state.ts";
import {crossReplay} from "./cross-race.ts";

const date=(i:number)=>new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10);
const pool=[...new Set(CALIBRATION_UNIVERSE.map(s=>s.industry))].slice(0,12)
 .map(industry=>CALIBRATION_UNIVERSE.find(s=>s.industry===industry)!.symbol);
const picks=pool.slice(0,5).map(symbol=>({symbol,fraction:.2,stop:.025,take:.045,p:.6,
  probability:.57,expected:.004,downside:.01,n:100,days:20}));
const sum=(items:{fraction:number}[])=>items.reduce((v,s)=>v+s.fraction,0);
const fixture=(n:number)=>{
 const times=Array.from({length:n},(_,i)=>date(i));
 const bars=new Map(["sh000300",...pool].map(symbol=>[symbol,times.map(date=>({
   date,open:100,close:102,high:102,low:99,volume:100,
 }))]));
 const groups=times.map((date,i)=>pool.map((symbol,j)=>({date,symbol,target:times[i+1]??"2027-01-01",
   original:.45,momentum:0,excess:null,probs:Array.from({length:7},()=>.65-.01*j)})));
 const states=new Map<string,MarketState>(times.map(date=>[date,{key:"bull",trend:"偏强",
   policies:0,policyThreshold:2,breadth:.5,leaders:[],rotation:0,month:.05}]));
 return {bars,groups,states};
};

test("C3 position and drawdown caps enforce idle dates even when model scores are positive",()=>{
 const rule=(dd:number,open=0)=>allocate(picks,"bull",dd,open);
 assert.equal(sum(rule(0).orders),.8);
 assert.equal(sum(rule(.04).orders),.4);
 assert.equal(sum(allocate(picks,"bear",0,0).orders),.3);
 assert.equal(rule(.08).orders.length,0);
 assert.equal(rule(0,1).orders.length,0);
 assert.equal(allocate([{...picks[0],expected:.001}],"range",0,0).orders.length,0);
 assert.equal(allocate([{...picks[0],probability:.49}],"range",0,0).orders.length,0);
 assert.equal(allocate([{...picks[0],days:9}],"range",0,0).orders.length,0);
 assert.equal(allocate([{...picks[0],downside:.04,expected:.01}],"range",0,0).orders[0].fraction,.075);
});

test("C3 new prices and exits cannot alter prior decisions or historical account values",()=>{
 const {bars,groups,states}=fixture(100);
 const run=()=>profitRace(groups,states,bars,1,new Map());
 const before=run();
 assert.ok(before.ranks[0].passed);
 assert.equal(before.orders.length,5);
 assert.ok(before.reports[0].books[0].all.trades>0);
 const cut=date(95);
 for(const series of bars.values())for(const b of series){
  if(b.date<=cut)continue;
  b.low=75;b.close=85;
 }
 const after=run();
 assert.deepEqual(after.history.filter(d=>d.date<=cut),before.history.filter(d=>d.date<=cut));
 assert.deepEqual(after.reports[0].curve.filter(d=>d.date<=cut),before.reports[0].curve.filter(d=>d.date<=cut));
 assert.notEqual(after.reports[0].books[0].all.net,before.reports[0].books[0].all.net);
});

test("C3 frozen plans survive model changes, missed dates stay empty and open trades suppress fresh entries",()=>{
 const {bars,groups,states}=fixture(98);
 const prior:ProfitBatch={date:date(96),ref:date(98),h:1,key:"bull",winner:0,candidates:Array(7).fill(picks),
   reason:"冻结",orders:picks.slice(0,2),recordedAt:date(96)+"T12:00:00Z"};
 const calls=new Map([[prior.date,prior]]);
 const r=profitRace(groups,states,bars,1,calls);
 assert.equal(r.positions.length,2);
 assert.equal(r.orders.length,0);
 assert.match(r.reason,/持仓/);
 assert.equal(profitLive(calls,bars,1,date(95)),null);
 const active=profitLive(calls,bars,1,date(97))!;
 assert.equal(active.count,1);
 assert.equal(active.stats.pending,2);
 assert.equal(active.stats.all.trades,0);
 const now={...prior,date:date(97),ref:date(99),winner:null,reason:"原计划空仓",orders:[]};
 calls.set(now.date,now);
 const frozen=profitRace(groups,states,bars,1,calls);
 assert.equal(frozen.frozen,true);
 assert.equal(frozen.reason,now.reason);
 assert.deepEqual(frozen.orders,[]);
});

test("C3 retains unsettled intermediate signals without treating their unknown outcome as a loss",()=>{
 const {groups,bars}=fixture(16);
 const rows=groups.map((day,i)=>day.map(r=>({...r,target:date(i+5),excess:i+5<16 ? .02 : null,groups:[]})));
 const model={h:5 as const,folds:rows.map(([r])=>({h:5 as const,from:r.date,to:r.date,through:r.date,
    n:300,dates:120,calibration:120})),scores:groups.flat().map(s=>s.probs.slice(0,6))};
 const replay=crossReplay(rows,model,new Map(),new Map(),bars,true);
 assert.equal(replay.groups.length,16);
 assert.equal(replay.current.observations,11);
 assert.ok(replay.groups.slice(-5).every(group=>group.every(s=>s.excess===null)));
});
