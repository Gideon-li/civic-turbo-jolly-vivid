import assert from "node:assert/strict";
import test from "node:test";
import type {Bar} from "./types.ts";
import type {ExitDecision} from "./exit-race.ts";
import type {EntryPool} from "./profit-race.ts";
import {profitBook} from "./profit-book.ts";
import {explainExits} from "./joint-attribution.ts";

const symbols=["sh600519","sh688981"];
const day=(i:number)=>new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10);
const near=(x:number,y:number)=>assert.ok(Math.abs(x-y)<1e-10,x+" vs "+y);
const hold=()=>({probability:null,edge:null,n:0,through:null});

function fixture(n:number,h:1|3|5=1){
  const pools:EntryPool[]=Array.from({length:n},(_,i)=>({
    date:day(i),key:"range",winner:0,orders:symbols.map(symbol=>({
      symbol,p:.56,fraction:.2,stop:.03,take:.05,probability:.6,expected:.01,downside:.01,n:90,days:36,
    })),
  }));
  const bars=new Map<string,Bar[]>();
  for(const symbol of ["sh000300",...symbols])bars.set(symbol,pools.map(({date})=>({
    date,open:100,high:105,low:95,close:symbol===symbols[0]?104:98,volume:1000,
  })));
  const decisions:ExitDecision[]=pools.map(({date},i)=>({date,h,ref:day(i+1+h),reason:"无策略通过收益与回撤检验",
    choice:null,orders:[],reviews:[]}));
  const tape=new Map(decisions.map(d=>[d.date,d]));
  const buy=(i:number,symbol:string,fraction:number,take:number|null=null)=>{
    decisions[i].choice=take===null?6:5;
    decisions[i].reason="通过开仓条件";
    decisions[i].orders.push({symbol,fraction,stop:null,take,raw:.6,p:.56});
  };
  const reference=()=>profitBook(pools.map(p=>({date:p.date,orders:p.orders.map(o=>({
    symbol:o.symbol,fraction:o.fraction,stop:null,take:null,
  }))})),bars,h,15);
  const run=()=>explainExits(pools,bars,h,tape,profitBook(decisions,bars,h,15),reference(),hold);
  return {pools,decisions,buy,run};
}

test("C5 attribution separates selection, sizing and exit effects including compounding",()=>{
  const {buy,decisions,run}=fixture(9);
  buy(0,symbols[0],.1,.02);
  decisions[4].reason="回撤触发暂停";
  buy(6,symbols[0],.1,.02);
  const {gap,steps,paired,missed,extra,reasons,examples}=run();
  const win=1.04/1.0015-1,loss=.98/1.0015-1,take=1.02/1.0015-1;
  near(steps[0].net,(1+.2*(win+loss))**4-1);
  near(steps[1].net,(1+.2*win)**2-1);
  near(steps[2].net,(1+.1*win)**2-1);
  near(steps[3].net,(1+.1*take)**2-1);
  near(gap,steps[3].net-steps[0].net);
  near(gap,steps.reduce((s,r)=>s+r.delta,0));
  assert.deepEqual([paired,missed,extra],[2,6,0]);
  const calibration=reasons.find(r=>r.reason.includes("校准"))!;
  assert.equal(calibration.losses,2);
  near(calibration.mean,loss);
  assert.equal(reasons.find(r=>r.reason.includes("样本不足"))!.wins,1);
  assert.equal(reasons.find(r=>r.reason.includes("回撤"))!.losses,1);
  assert.deepEqual(examples.map(e=>e.date),[day(2),day(4)]);
  assert.equal(reasons.reduce((s,r)=>s+r.count,0),missed);
});

test("C5 matches actual entries when exits change availability, even while still open",()=>{
  const {buy,run}=fixture(9,3);
  buy(1,symbols[0],.1);
  buy(5,symbols[1],.1);
  const r=run();
  assert.equal(r.extra,1);
  assert.equal(r.reasons.find(row=>row.reason==="已有持仓")!.count,2);
  assert.equal(r.missed,4);
  assert.equal(r.paired,0);
  const open=fixture(4,3);
  open.buy(0,symbols[0],.2,.02);
  const partial=open.run();
  assert.equal(partial.steps[0].trades,0);
  assert.equal(partial.steps[3].trades,1);
  assert.equal(partial.extra,0);
  near(partial.steps[1].net,.2*(1.04/1.0015-1));
  near(partial.steps[3].delta,.2*(-.02/1.0015));
});

test("C5 rejects attribution with a dynamic pick outside the common candidate set",()=>{
  const {buy,run}=fixture(5);
  buy(0,"sz300750",.2);
  assert.throws(run,/候选/);
});

test("C5 uses only the reference shadow prefix to explain strategy exclusion",()=>{
  const {pools,decisions,buy}=fixture(110);
  const bars=new Map<string,Bar[]>();
  for(const symbol of ["sh000300",...symbols])bars.set(symbol,pools.map(({date},i)=>({
    date,open:100,high:105,low:95,close:i<65?98:104,volume:1000,
  })));
  const model=profitBook(pools.slice(60).map(p=>({date:p.date,orders:p.orders.map(o=>({
    symbol:o.symbol,fraction:o.fraction,stop:null,take:null,
  }))})),bars,1,15);
  for(let i=64;i<110;i+=2)for(const symbol of symbols)buy(i,symbol,.1);
  const tape=new Map(decisions.slice(60).map(d=>[d.date,d]));
  const dynamic=profitBook([...tape.values()],bars,1,15);
  const r=explainExits(pools,bars,1,tape,dynamic,model,hold);
  assert.ok(r.steps[0].net>0);
  assert.equal(r.missed,4);
  assert.equal(r.reasons.length,1);
  assert.match(r.reasons[0].reason,/扣费亏损/);
  assert.equal(r.reasons[0].wins,0);
});
