import assert from "node:assert/strict";
import test from "node:test";
import { capitalRisk } from "./capital-risk.ts";
import type { Bar } from "./types.ts";

const date=(i:number)=>new Date(Date.UTC(2026,0,5+i)).toISOString().slice(0,10);
const bank="sh601398",other="sz300750";
const bar=(i:number,close:number,open=100):Bar=>({date:date(i),open,close,high:Math.max(close,open),low:Math.min(close,open),volume:100});
const order=(i:number,...symbols:string[])=>({date:date(i),symbols});
const bars=(rows:Bar[],size=rows.length)=>new Map([
  ["sh000300",Array.from({length:size},(_,i)=>bar(i,100))],[bank,rows],
]);
const near=(got:number|null,want:number)=>assert.ok(got!==null&&Math.abs(got-want)<1e-10,String(got)+" vs "+want);

test("one-day hold uses next open, following close, and a funded round trip",()=>{
  const b=bars([bar(0,100),bar(1,106,105),bar(2,107)]);
  const result=capitalRisk([order(0,bank)],b,1,30);
  near(result.net,107/(105*1.003)-1);
  assert.equal(result.trades,1);
  assert.equal(result.drawdown,0);
});

test("capital at risk cannot be reused on exit day and later batches compound",()=>{
  const b=bars([bar(0,100),bar(1,98),bar(2,105),bar(3,104,105),bar(4,108)]);
  const result=capitalRisk([0,1,2].map(i=>order(i,bank)),b,1,0);
  near(result.net,.08);
  near(result.drawdown,.02);
  assert.deepEqual([result.trades,result.skipped,result.pending],[2,1,0]);
});

test("limit-up skips the affected stock and reserves its allocation in cash",()=>{
  const b=bars([bar(0,100),bar(1,110,110),bar(2,115)]);
  b.set(other,[bar(0,100),bar(1,105,110),bar(2,116)]);
  const r=capitalRisk([order(0,bank,other)],b,1,0);
  near(r.net,(116/110-1)/2);
  near(r.drawdown,(1-105/110)/2);
  assert.deepEqual([r.trades,r.skipped],[1,1]);
});

test("carry the last close through a suspension and defer consecutive lower limits",()=>{
  const b=bars([bar(0,100),bar(1,100),bar(3,90),bar(4,81),bar(5,88)],6);
  const r=capitalRisk([order(0,bank),order(3,bank)],b,1,0);
  near(r.net,-.12);
  near(r.drawdown,.19);
  assert.deepEqual([r.trades,r.skipped,r.pending],[1,1,0]);
});

test("mark unexited holdings to market and distinguish unfilled orders",()=>{
  const b=bars([bar(0,100),bar(1,106),bar(2,95)]);
  const r=capitalRisk([order(0,bank)],b,1,0);
  near(r.net,-.05);
  near(r.drawdown,1-95/106);
  assert.deepEqual([r.trades,r.pending],[0,1]);
  assert.deepEqual(capitalRisk([order(2,bank)],b,3,15),{net:null,drawdown:null,trades:0,skipped:0,pending:1});
  assert.deepEqual(capitalRisk([],b,5,30),{net:null,drawdown:null,trades:0,skipped:0,pending:0});
});

test("reject duplicate symbols, unsorted dates, uncertain board rules and invalid costs",()=>{
  const b=bars([bar(0,100),bar(1,100),bar(2,100)]);
  for(const days of [[order(0,bank,bank)],[order(1,bank),order(0,bank)],[order(0,"xx000001")],[order(3,bank)]])
    assert.throws(()=>capitalRisk(days,b,1,15));
  assert.throws(()=>capitalRisk([order(0,bank)],b,1,NaN));
});
