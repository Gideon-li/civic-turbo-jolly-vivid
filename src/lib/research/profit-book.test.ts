import test from "node:test";
import assert from "node:assert/strict";
import {profitBook,type Mark,type ProfitOrder} from "./profit-book.ts";
import type {Bar} from "./types.ts";

const bank="sh601398",cell="sz300750",chip="sh688981";
const dates=["2026-01-05","2026-01-06","2026-01-07","2026-01-08","2026-01-09","2026-01-12","2026-01-13"];
const bar=(i:number,open=10,close=open,low=Math.min(open,close),high=Math.max(open,close),volume=1000000):Bar=>
  ({date:dates[i],open,close,low,high,volume});
const history=(rows:Bar[],sessions=rows.length)=>new Map([
  ["sh000300",dates.slice(0,sessions).map((_,i)=>bar(i,3900))],[bank,rows],
]);
const buy=(fraction=1,symbol=bank,stop:number|null=null,take:number|null=null):ProfitOrder=>
  ({symbol,fraction,stop,take});
const plan=(i:number,...orders:ProfitOrder[])=>({date:dates[i],orders});
const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-10,a+" vs "+b);

test("C3 reserves the full round trip, marks to close, and ignores entry-day barriers",()=>{
  const rows=[bar(0),bar(1,10.1,10.3,9.45,10.85),bar(2,10.2,10.4)];
  for(const cost of [15,30]){
    const r=profitBook([plan(0,buy(.4,bank,.05,.05))],history(rows),1,cost);
    const basis=10.1*(1+cost/10000);
    assert.equal(r.fills.length,1);
    const f=r.fills[0];
    assert.deepEqual([f.date,f.entry,f.exit,f.reason,f.fraction],[dates[0],dates[1],dates[2],"due",.4]);
    near(f.net,10.4/basis-1);
    near(r.marks[1].nav,.6+.4*10.3/basis);
    near(r.marks[1].exposure,.4*10.3/basis/r.marks[1].nav);
    near(r.marks[2].nav,1+.4*f.net);
    assert.deepEqual(r.marks.map(m=>m.open),[0,1,0]);
    assert.equal(r.pending,0);
  }
});

test("C3 honors opening gaps before daily extrema and conservatively prices ambiguous bars",()=>{
  const orders=[plan(0,buy(1,bank,.04,.06))];
  for(const [b,kind,price] of [
    [bar(2,10,10,9.5,10.8),"stop",9.6],
    [bar(2,10.8,10.1,9.5,10.8),"take",10.8],
    [bar(2,9.3,10,9.3,10.8),"stop",9.3],
    [bar(2,10,9.9,9.9,10.6),"take",10.6],
    [bar(2,10,9.6,9.6,10.4),"stop",9.6],
    [bar(2,10,9,9,10.2),"stop",9.6],
  ] as const){
    const r=profitBook(orders,history([bar(0),bar(1),b]),3,15);
    assert.equal(r.fills[0].reason,kind);
    near(r.fills[0].net,price/10.015-1);
    assert.equal(r.blocked,0);
  }
});

test("C3 carries marks through a halt and retries a blocked stop at the next executable open",()=>{
  const rows=[bar(0),bar(1),bar(2,9),bar(4,8.1),bar(5,8.2,8.6)];
  const r=profitBook([plan(0,buy(.5,bank,.04,.06)),plan(4,buy(1))],history(rows,6),3,0);
  assert.deepEqual(r.marks.map(m=>m.open),[0,1,1,1,1,0]);
  near(r.marks[2].nav,.95);
  near(r.marks[3].nav,.95);
  near(r.marks[4].nav,.905);
  near(r.marks[5].nav,.91);
  assert.equal(r.fills[0].reason,"stop");
  assert.equal(r.fills[0].exit,dates[5]);
  assert.equal(r.blocked,3);
  assert.equal(r.skipped,1);
});

test("C3 defers a scheduled sale through suspension or a limit close without changing intent",()=>{
  for(const b of [bar(2,10,9),bar(2,8,8,8,8,0)]){
    const r=profitBook([plan(0,buy())],history([bar(0),bar(1),b,bar(3,9.65,9.8)]),1,0);
    assert.equal(r.fills[0].reason,"due");
    near(r.fills[0].net,-.035);
    assert.equal(r.blocked,1);
    assert.equal(r.pending,0);
  }
});

test("C3 board-specific entry checks leave skipped budgets in cash and protect later orders",()=>{
  const data=history([bar(0),bar(1,11),bar(2,10.5)]);
  data.set(cell,[bar(0),bar(1,11,11.1),bar(2,11.2,11.5)]);
  data.set(chip,[bar(0),bar(1,12),bar(2,12.3)]);
  const r=profitBook([plan(0,buy(.3),buy(.3,cell),buy(.4,chip)),plan(1,buy(.8)),plan(2,buy(.9))],data,1,0);
  assert.equal(r.skipped,3);
  assert.equal(r.fills[0].symbol,cell);
  assert.equal(r.fills.length,1);
  near(r.marks[2].nav,.7+.3*11.5/11);
  assert.equal(r.pending,0);
});

test("C3 empty plans leave active holdings intact and pending returns include costs",()=>{
  const data=history([bar(0),bar(1,10,10.1),bar(2,10,10.4)]);
  const r=profitBook([plan(0,buy(.6)),plan(1)],data,5,30);
  assert.equal(r.fills.length,0);
  assert.equal(r.pending,1);
  const p=r.positions[0];
  assert.equal(p.entry,dates[1]);
  assert.equal(p.due,null);
  near(p.returnNow,10.4/10.03-1);
  near(p.fraction,.6*(1+p.returnNow)/r.marks[2].nav);
  const empty=profitBook([],data,3,30,()=>[]);
  assert.ok(empty.marks.every(m=>m.nav===1&&!m.open&&!m.exposure));
  assert.deepEqual(empty.positions,[]);
});

test("C3 callback acts only on closed marks; extending the series preserves all past marks and fills",()=>{
  const rows=[bar(0),bar(1,10,10.3),bar(2,10,10.5),bar(3,10.5),bar(4,10.6,10.7),bar(5,10.8)];
  const decide=(m:Mark)=>m.open?[]:[buy(m.nav>1?.5:.8)];
  const full=profitBook([],history(rows),1,0,decide);
  const explicit=profitBook([plan(0,buy(.8)),plan(2,buy(.5)),plan(4,buy(.5))],history(rows),1,0);
  assert.deepEqual(full,explicit);
  near(full.marks[4].nav,1.04*(.5+.5*10.7/10.5));
  for(let n=1;n<=rows.length;n++){
    const part=profitBook([],history(rows.slice(0,n)),1,0,decide);
    assert.deepEqual(part.marks,full.marks.slice(0,n));
    assert.deepEqual(part.fills,full.fills.filter(f=>f.exit<=dates[n-1]));
  }
});

test("C3 rejects leverage, unknown symbols, duplicates, invalid stops, malformed calendars and mixed plans",()=>{
  const data=history([bar(0),bar(1),bar(2)]);
  for(const rules of [[buy(.6),buy(.41,cell)],[buy(.2),buy(.4)],[buy(0)],[buy(NaN)],
    [buy(1,"sh000300")],[buy(1,bank,0)],[buy(1,bank,1)],[buy(1,bank,null,-.1)]]){
    assert.throws(()=>profitBook([plan(0,...rules)],data,1,15));
    assert.throws(()=>profitBook([],data,1,15,()=>rules));
  }
  assert.throws(()=>profitBook([plan(0,buy())],data,1,15,()=>[]));
  assert.throws(()=>profitBook([plan(1),plan(0)],data,1,15));
  assert.throws(()=>profitBook([plan(5)],data,1,15));
  assert.throws(()=>profitBook([],data,3,NaN));
  assert.throws(()=>profitBook([],data,1,-1));
  assert.throws(()=>profitBook([plan(0,buy())],history([bar(0),bar(2),bar(1)]),1,0));
  data.get("sh000300")!.reverse();
  assert.throws(()=>profitBook([],data,1,15));
});
