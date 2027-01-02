import assert from "node:assert/strict";
import test from "node:test";
import {exitRace,type ExitReplay} from "./exit-race.ts";
import {jointAudit} from "./joint-audit.ts";
import type {JointDay} from "./joint-fit.ts";
import {jointLedger,jointRace} from "./joint-race.ts";
import {elect,gateEvidence,jointOrders,policies} from "./joint-selection.ts";
import {profitBook} from "./profit-book.ts";
import type {EntryPool} from "./profit-race.ts";
import type {Bar} from "./types.ts";

const index="sh000300",symbols=["sh600009","sh600011","sh600019","sh600025","sh600028"];
const day=(i:number)=>new Date(Date.UTC(2025,0,6+i+2*Math.floor(i/5))).toISOString().slice(0,10);
const near=(x:number,y:number)=>assert.ok(Math.abs(x-y)<1e-10,x+" vs "+y);

function fixture(n:number){
  const days:JointDay[]=Array.from({length:n},(_,i)=>({
    date:day(i),n:90,through:day(i),market:.6,
    stocks:symbols.map((symbol,j)=>({symbol,relative:.64-j/100,up:.58-j/100,
      marketUp:.7-j/100,marketDown:.4-j/100,edge:.01})),
  }));
  const pools:EntryPool[]=days.map(({date})=>({
    date,key:"range",winner:0,orders:symbols.slice(0,3).map(symbol=>({
      symbol,p:.57,fraction:.15,stop:.025,take:.045,probability:.6,expected:.005,downside:.01,n:100,days:40,
    })),
  }));
  const bars=new Map<string,Bar[]>();
  for(const symbol of [index,...symbols])bars.set(symbol,days.map(({date})=>({
    date,open:100,high:105,low:99,close:symbol===index?101:104,volume:1000,
  })));
  return {days,pools,bars};
}

test("C5 replays the same decisions on a common prefix and keeps the C4 control identical",()=>{
  const {pools,days,bars}=fixture(110);
  function run(length:number){
    const subset=pools.slice(0,length);
    const series=new Map([...bars].map(([key,rows])=>[key,rows.slice(0,length)]));
    let replay:ExitReplay|undefined;
    const c4=exitRace(subset,series,3,new Map(),[],r=>{replay=r;});
    const r=jointRace(subset,days.slice(0,length),series,3,replay!,new Map());
    near(r.previous.net,c4.stats.net);
    near(r.trials.find(t=>t.rank.i===0)!.stats.net,c4.trials.find(t=>t.rank.i===3)!.stats.net);
    assert.equal(r.trials.length,policies.length);
    assert.equal(r.start,day(60));
    return r;
  }
  const short=run(105),full=run(110);
  const common=(race:typeof full)=>race.history.filter(d=>d.date>=day(100)&&d.date<day(105));
  assert.ok(common(full).some(d=>d.orders>0&&d.leader!==null));
  assert.deepEqual(common(full),common(short));
  assert.ok(full.stats.net>full.stress&&full.stress>0);
  assert.equal(full.audit.market.n,110-60-4);
  for(const rows of bars.values())for(const b of rows.slice(105)){b.low=93;b.close=94;}
  for(const d of pools.slice(105))d.orders=[];
  for(const d of days.slice(105))d.stocks=[];
  const changed=run(110);
  assert.deepEqual(common(changed),common(short));
  assert.notEqual(changed.stats.net,full.stats.net);
  days[90].through=day(91);
  assert.throws(()=>run(110),/日期/);
});

test("C5 tests actual entry timing at reduced size and can recover after the old losses expire",()=>{
  const {pools,bars}=fixture(30);
  for(const symbol of symbols)for(const r of bars.get(symbol)!.slice(0,13)){r.close=99;r.high=101;}
  const book=profitBook(pools,bars,1,30);
  assert.equal(gateEvidence(book,day(0),day(9)).scale,.25);
  assert.equal(gateEvidence(book,day(0),day(10)).scale,0);
  assert.equal(gateEvidence(book,day(14),day(29)).scale,1);
});

test("C5 retains a close incumbent but immediately drops a failed or unavailable strategy",()=>{
  const challenger={i:2,score:.125,passed:true,available:true};
  const old={...challenger,i:1,score:.12};
  assert.equal(elect([old,challenger],null),2);
  assert.equal(elect([challenger,old],1),1);
  assert.equal(elect([old,{...challenger,score:.14}],1),2);
  for(const drop of [{passed:false},{available:false}]){
    assert.equal(elect([challenger,{...old,...drop}],1),2);
    assert.equal(elect([{...old,...drop}],1),null);
  }
});

test("C5 keeps weak strategies out of the paper account while they continue to collect evidence",()=>{
  const {days,pools,bars}=fixture(109);
  for(const p of pools)p.orders=[];
  for(const symbol of symbols)for(const row of bars.get(symbol)!)row.close=100.2;
  const empty=profitBook([],bars,1,15);
  const r=jointRace(pools,days,bars,1,{
    dynamic:empty,model:empty,tape:new Map(),
    predict:()=>({probability:null,edge:null,n:0,through:null}),
  },new Map());
  assert.equal(r.stats.trades,0);
  assert.equal(r.leader,null);
  assert.deepEqual(r.decision.orders,[]);
  const joint=r.trials.find(t=>t.rank.i===2)!;
  assert.ok(joint.stats.trades>30);
  assert.ok(joint.stats.net>0&&joint.stress<0);
  assert.equal(joint.rank.passed,false);
});

test("C5 separates relative and joint selection and enforces sector and market budgets",()=>{
  const {days,pools,bars}=fixture(20);
  const d=days[19],pool=pools[19];
  const orders=(i:number)=>jointOrders(i,d,pool,bars,3);
  d.stocks[0].edge=-.002;
  assert.equal(orders(1)[0].symbol,symbols[0]);
  assert.deepEqual(orders(2).map(o=>o.symbol),[symbols[1],symbols[2],symbols[4]]);
  d.market=.25;
  assert.ok(orders(3)[0].fraction<orders(2)[0].fraction);
  assert.ok(orders(4).every(o=>o.stop&&o.take&&o.fraction*o.stop<=.006+1e-12));
  d.n=0;
  assert.deepEqual(orders(2),[]);
  assert.equal(orders(0).length,3);
});

test("C5 counts each matured index once and distinguishes net gains from beating the index",()=>{
  const {days,bars}=fixture(3);
  bars.get(symbols[0])![2].close=100.1; // positive gross, loss after 15 bp
  bars.get(symbols[1])![2].close=100.8; // profit but lags index
  bars.get(symbols[2])![1].volume=0;
  const {market,up,relative,symbols:scored,recent}=jointAudit(days,bars,1);
  assert.equal(market.n,1);
  assert.equal(market.hits,1);
  near(market.brier!,.16);
  assert.equal(up.n,4);
  assert.equal(up.hits,3);
  assert.equal(relative.hits,2);
  assert.equal(scored[symbols[2]],undefined);
  assert.equal(recent[0].due,day(2));
  for(const symbol of symbols)bars.get(symbol)![1].volume=0;
  const suspended=jointAudit(days,bars,1);
  assert.deepEqual(suspended.market,market);
  assert.equal(suspended.top.n,0);
  assert.equal(suspended.up.brier,null);
  assert.equal(jointAudit(days,bars,3).market.n,0);
});

test("C5 binds sales to the entry policy and never reconstructs a missed or frozen review",()=>{
  const {days,pools,bars}=fixture(105);
  for(const p of pools)p.orders=[];
  const cut=day(101),issue=day(100),symbol=symbols[0];
  const calls:Parameters<typeof jointLedger>[0]=new Map();
  let sell=true;
  function run(){
    const series=new Map([...bars].map(([k,v])=>[k,v.slice(0,102)]));
    const empty=profitBook([],series,3,15);
    return jointRace(pools.slice(0,102),days.slice(0,102),series,3,{
      dynamic:empty,model:empty,tape:new Map(),
      predict:()=>({probability:sell?.7:.3,edge:.01,n:100,through:issue}),
    },calls);
  }
  assert.equal(jointLedger(calls,bars,3),null);
  for(const leader of [5,0]){
    calls.set(issue,{...days[100],h:3,leader,ref:day(104),recordedAt:issue+"T10:00:00Z",decision:{
      h:3,date:issue,ref:day(104),choice:policies[leader],reason:"通过开仓条件",reviews:[],
      orders:[{symbol,fraction:.1,stop:null,take:null,raw:.58,p:.58}],
    }});
    const r=run();
    assert.equal(r.positions.length,1);
    assert.equal(r.decision.orders.length,0);
    assert.equal(r.decision.reviews[0].sell,leader===0);
    assert.equal(jointLedger(calls,bars,3)!.account.stats.fills[0].exit,day(104));
  }
  const latest=run();
  calls.set(cut,{...days[101],h:3,leader:latest.leader,ref:latest.ref,recordedAt:cut+"T10:00:00Z",
    decision:latest.decision});
  sell=false;
  days[101]={...days[101],stocks:[],market:.25};
  const locked=run();
  assert.equal(locked.frozen,true);
  assert.deepEqual(locked.decision,latest.decision);
  assert.deepEqual(locked.stocks,latest.stocks);
  assert.equal(locked.market,latest.market);
  assert.equal(locked.positions[0].sellNext,true);
  const actual=jointLedger(calls,bars,3)!;
  assert.equal(actual.account.stats.fills[0].exit,day(102));
  assert.equal(actual.account.stats.sold,1);
  assert.equal(actual.audit.market.n,1);
  assert.equal(actual.audit.up.n,symbols.length);
});
