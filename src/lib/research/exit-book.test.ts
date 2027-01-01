import assert from "node:assert/strict";
import test from "node:test";
import {adaptiveLimits,profitBook,type ExitContext} from "./profit-book.ts";
import type {Bar} from "./types.ts";

const symbol="sh601398";
const date=(i:number)=>new Date(Date.UTC(2026,0,5+i)).toISOString().slice(0,10);
const bar=(i:number,changes:Partial<Bar>={}):Bar=>({
  date:date(i),open:100,close:100,low:99,high:101,volume:1000,...changes,
});
const rows=(n:number)=>Array.from({length:n},(_,i)=>bar(i));
const panel=(prices:Bar[],n=prices.length)=>new Map([["sh000300",rows(n)],[symbol,prices]]);
const orders=[{date:date(0),orders:[{symbol,fraction:.6,stop:.04,take:.06}]}];
const near=(actual:number,expected:number)=>assert.ok(Math.abs(actual-expected)<1e-10,actual+" vs "+expected);

test("C4 learns the entry close before deciding to exit, then queues a sale at the following open",()=>{
  const prices=[bar(0),bar(1,{open:102,close:103,high:110,low:84})];
  const decisions:ExitContext[]=[];
  const pending=profitBook(orders,panel(prices),1,15,undefined,ctx=>{decisions.push(ctx);return true;});
  assert.deepEqual(decisions,[{symbol,issue:date(0),date:date(1),entry:date(1),price:102,close:103}]);
  assert.equal(pending.positions[0].sellNext,true);
  assert.equal(pending.fills.length,0);
  assert.equal(pending.blocked,0);
  for(const open of [97,109]){
    const full=profitBook(orders,panel([...prices,bar(2,{open,high:111,low:94})]),1,15,undefined,()=>true);
    assert.deepEqual(full.marks.slice(0,2),pending.marks);
    assert.equal(full.fills[0].reason,"model");
    assert.equal(full.fills[0].exit,date(2));
    near(full.fills[0].net,open/(102*1.0015)-1);
  }
});

test("C4 queues one sale across suspension and limit-down, retaining model priority past maturity",()=>{
  const prices=[bar(0),bar(1),bar(3,{open:90,low:90,close:90}),bar(4,{volume:0}),bar(5,{open:91,low:91})];
  const seen:string[]=[];
  const blocked=profitBook(orders,panel(prices.slice(0,4),5),1,0,undefined,c=>{seen.push(c.date);return true;});
  assert.deepEqual(seen,[date(1)]);
  assert.equal(blocked.positions[0].sellNext,true);
  assert.equal(blocked.blocked,3);
  const full=profitBook(orders,panel(prices,6),1,0,undefined,()=>true);
  assert.equal(full.blocked,3);
  assert.equal(full.fills[0].reason,"model");
  assert.equal(full.fills[0].exit,date(5));
  near(full.fills[0].net,-.09);
});

test("C4 asks only about traded positions before maturity and never overrides an executed or blocked stop",()=>{
  const seen:string[]=[];
  const hold=(ctx:ExitContext)=>{seen.push(ctx.date);return false;};
  const prices=panel([bar(0),bar(1),bar(2,{volume:0}),bar(3),bar(4),bar(5)]);
  assert.deepEqual(profitBook(orders,prices,3,0,undefined,hold),profitBook(orders,prices,3,0));
  assert.deepEqual(seen,[date(1),date(3)]);
  for(const open of [90,100]){
    seen.length=0;
    const data=panel([bar(0),bar(1),bar(2,{open,low:90,high:110}),bar(3)]);
    const book=profitBook(orders,data,5,0,undefined,c=>{seen.push(c.date);return c.date>=date(2);});
    assert.deepEqual(seen,[date(1)]);
    assert.equal(book.fills[0].reason,"stop");
    assert.equal(book.blocked,open===90?1:0);
    assert.equal(book.fills[0].exit,open===90?date(3):date(2));
  }
});

test("C4 exit decisions apply to individual lots and do not free cash on the decision date",()=>{
  const data=panel(rows(5));
  const other="sz300750";
  data.set(other,rows(5));
  const order={...orders[0].orders[0],fraction:.5};
  const closed:string[]=[];
  const book=profitBook([],data,3,0,m=>m.date===date(0)?[order,{...order,symbol:other}]:[],
    ctx=>{closed.push(ctx.symbol+ctx.date);return ctx.symbol===other&&ctx.date===date(2);});
  assert.deepEqual(book.marks.map(m=>m.open),[0,2,2,1,0]);
  assert.deepEqual(book.fills.map(f=>[f.symbol,f.reason,f.exit]),[[other,"model",date(3)],[symbol,"due",date(4)]]);
  assert.deepEqual(closed,[symbol+date(1),other+date(1),symbol+date(2),other+date(2),symbol+date(3)]);
});

test("C4 stop and target distances use normalized trailing true range, regime and holding horizon only",()=>{
  const prices=rows(15);
  prices[0]=bar(0,{close:105,high:105});
  const base=(6+13*2)/14/100;
  for(const [key,scale,target] of [
    ["bull",1.1,2],["bear",.85,1.35],["range",1,1.5],["policy",1.05,1.8],["rotation",.95,1.6],
  ] as const){
    for(const [h,days] of [[1,1],[3,1.25],[5,1.5]] as const){
      const rule=adaptiveLimits(prices,date(14),h,key)!;
      near(rule.stop,base*scale*days);
      near(rule.take,rule.stop*target);
      assert.deepEqual(rule,adaptiveLimits([...prices,bar(15,{high:999,low:0})],date(14),h,key));
    }
  }
  assert.equal(adaptiveLimits(rows(15).map(b=>({...b,high:100,low:100})),date(14),5,"bull")!.stop,.015);
  assert.equal(adaptiveLimits(rows(15).map(b=>({...b,high:190})),date(14),1,"bear")!.stop,.075);
});

test("C4 refuses missing or invalid volatility windows",()=>{
  assert.equal(adaptiveLimits(rows(14),date(13),1,"range"),null);
  assert.equal(adaptiveLimits(rows(15),date(15),1,"range"),null);
  assert.equal(adaptiveLimits(rows(15),date(14),1,"unknown"),null);
  for(const patch of [{volume:0},{close:NaN},{date:date(3)},{low:101},{high:99},{open:0}]){
    const prices=rows(15);
    prices[5]=bar(5,patch);
    assert.equal(adaptiveLimits(prices,date(14),3,"bull"),null);
  }
});
