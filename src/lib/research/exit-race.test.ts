import assert from "node:assert/strict";
import test from "node:test";
import {exitLedger,exitRace,type ExitCall} from "./exit-race.ts";
import type {EntryPool} from "./profit-race.ts";
import type {Bar} from "./types.ts";

const index="sh000300",stocks=["sh600519","sz300750","sh688981"];
const day=(i:number)=>new Date(Date.UTC(2025,0,6+i+2*Math.floor(i/5))).toISOString().slice(0,10);
const near=(x:number,y:number)=>assert.ok(Math.abs(x-y)<1e-10,x+" vs "+y);

// Synthetic bars isolate the decision clock. A regular daily close of 102
// rewards holding, while 98 makes next open attractive but still loses fees.
function fixture(n:number,close=102){
  const pools:EntryPool[]=Array.from({length:n},(_,i)=>({
    date:day(i),key:"range",winner:0,orders:stocks.map(symbol=>({
      symbol,p:.57,fraction:.18,stop:.025,take:.045,
      probability:.6,expected:.005,downside:.01,n:100,days:40,
    })),
  }));
  const bars=new Map<string,Bar[]>();
  for(const symbol of [index,...stocks])bars.set(symbol,pools.map(({date})=>({
    date,open:100,high:103,low:97,close:symbol===index?100:close,volume:1000,
  })));
  return {bars,pools};
}

test("C4 ranks ten independent accounts on past fills and calibrates matched trades after warmup",()=>{
  const {pools,bars}=fixture(128);
  const race=exitRace(pools,bars,1,new Map());
  const trial=(i:number)=>race.trials.find(t=>t.rank.i===i)!;
  assert.equal(race.start,day(60));
  assert.equal(new Set(race.trials.map(t=>t.rank.i)).size,10);
  assert.equal(race.trials[0].rank.passed,true);
  assert.equal(race.decision.choice,race.trials[0].rank.i);
  assert.equal(race.decision.orders.length,3);
  assert.ok(race.stats.net>race.hard.net&&race.hard.net>0);
  assert.ok(race.stats.trades>0);
  assert.equal(race.audit.n,race.stats.trades);
  assert.equal(trial(0).stats.stop,trial(0).stats.trades);
  assert.equal(trial(0).rank.passed,false);
  assert.equal(trial(1).orders[0].stop,null);
  assert.ok(trial(2).orders[0].stop!>.025);
  near(trial(2).orders[0].fraction*trial(2).orders[0].stop!,.006);
  for(let i=0;i<5;i++){
    const {orders,stats,audit}=trial(i),half=trial(i+5);
    assert.ok(stats.trades>0);
    assert.equal(stats.trades,audit.n);
    assert.equal(audit.bins.reduce((n,b)=>n+b.n,0),audit.n);
    assert.equal(half.stats.trades,stats.trades);
    near(half.orders[0].fraction,orders[0].fraction/2);
    near(half.orders[0].p,orders[0].p);
    near(audit.raw!,stats.stop ? .36 : .16);
    assert.ok(audit.calibrated!<audit.raw!);
  }
});

test("C4 can remain in cash while rejected accounts gather sell and probability evidence",()=>{
  const {pools,bars}=fixture(120,98);
  const r=exitRace(pools,bars,3,new Map());
  assert.ok(r.trials.every(t=>!t.rank.passed));
  assert.equal(r.decision.choice,null);
  assert.deepEqual(r.decision.orders,[]);
  assert.equal(r.stats.trades,0);
  assert.equal(r.stats.net,0);
  assert.equal(r.audit.calibrated,null);
  assert.ok(r.trials.every(t=>t.audit.n>0));
  const model=r.trials.find(t=>t.rank.i===3)!;
  assert.ok(model.stats.sold>0);
  assert.ok(r.sale.signals>0&&r.sale.signals<=model.stats.sold);
  near(r.sale.edge!,2/98);
  assert.ok(r.sale.latest.every(x=>x.due<=r.date&&x.through!<=x.date));
});

test("C4 future label and price changes cannot select a different historical policy",()=>{
  const {pools,bars}=fixture(127);
  const run=()=>exitRace(pools,bars,3,new Map());
  const original=run(),cut=day(121);
  const prefix=(r:typeof original)=>r.history.filter(d=>d.date<=cut);
  assert.ok(prefix(original).some(d=>d.buys>0&&d.choice!==null));
  for(const s of stocks)for(const b of bars.get(s)!)if(b.date>cut)b.close=97;
  for(const d of pools)if(d.date>cut)d.orders=[];
  const changed=run();
  assert.deepEqual(prefix(changed),prefix(original));
  assert.notEqual(changed.stats.net,original.stats.net);
  const shorter=exitRace(pools.slice(0,122),new Map([...bars].map(([k,v])=>[k,v.slice(0,122)])),3,new Map());
  assert.deepEqual(shorter.history.slice(0,prefix(original).length),prefix(original));
});

function purchase(i:number,choice=3):ExitCall{
  return {h:3,date:day(i),ref:day(i+4),choice,reason:"建仓",reviews:[],recordedAt:day(i)+"T10:00:00Z",
    orders:[{symbol:stocks[0],fraction:.1,stop:null,take:null,raw:.65,p:.57}]};
}
function sale(i:number):ExitCall{
  return {h:3,date:day(i+1),ref:day(i+5),choice:null,reason:"仅卖出",orders:[],recordedAt:day(i+1)+"T10:00:00Z",
    reviews:[{symbol:stocks[0],issue:day(i),entry:day(i+1),sell:true,probability:.7,edge:.01,n:93,through:day(i)}]};
}

test("C4 freezes sell-only decisions, binds them to the issue, and never fills an unrecorded model sale",()=>{
  const {bars}=fixture(106,98);
  const buy=purchase(100),sell=sale(100);
  const calls=new Map([[buy.date,buy]]);
  const run=()=>exitLedger(calls,bars,3);
  const missed=run();
  assert.equal(missed.actual!.count,1);
  assert.equal(missed.book.fills[0].reason,"due");
  assert.equal(missed.book.fills[0].exit,day(104));
  calls.set(sell.date,{...sell,reviews:[{...sell.reviews[0],issue:day(99)}]});
  assert.deepEqual(run().book.fills,missed.book.fills);
  calls.set(sell.date,sell);
  const actual=run().actual!;
  assert.equal(actual.count,2);
  assert.equal(actual.recent[0].sells,1);
  assert.equal(actual.stats.sold,1);
  assert.equal(actual.stats.fills[0].exit,day(102));
  near(actual.audit.raw!,.65**2);
  near(actual.audit.calibrated!,.57**2);
  assert.throws(()=>exitLedger(calls,bars,5),/周期/);
  assert.equal(exitLedger(new Map(),bars,3).actual,null);
});

test("C4 open positions follow their original exit rule even if no policy is eligible today",()=>{
  const {pools,bars}=fixture(102,98);
  for(const choice of [1,3]){
    const buy=purchase(100,choice);
    const calls=new Map([[buy.date,buy]]);
    const run=()=>exitRace(pools,bars,3,calls);
    const r=run();
    assert.equal(r.decision.choice,null);
    assert.equal(r.positions.length,1);
    assert.equal(r.decision.orders.length,0);
    assert.ok(r.decision.reviews[0].probability!>=.55);
    assert.equal(r.decision.reviews[0].sell,choice===3);
    assert.equal(r.frozen,false);
    if(choice===3){
      const locked=sale(100);
      calls.set(locked.date,locked);
      const replay=run();
      assert.equal(replay.frozen,true);
      assert.deepEqual(replay.decision,locked);
      assert.equal(replay.positions[0].sellNext,true);
      assert.equal(exitLedger(calls,bars,3).actual!.audit.n,0);
    }
  }
});
