import assert from "node:assert/strict";
import test from "node:test";
import {dailyArchive} from "./contest-daily-archive.mjs";

const symbols=["sh000300","sh000688","sz399006","a","b","c","d","e"];
const series=(start=1,end=4,close=10)=>({
  source:"day",asOf:"2026-12-0"+end,
  bars:Array.from({length:end-start+1},(_,i)=>({
    date:"2026-12-0"+(start+i),open:10,close,high:12,low:8,volume:100,
  })),
});
const history=()=>Object.fromEntries(symbols.map(s=>[s,series()]));

test("a partial refresh cannot lose same-close symbols, shorten history or revise complete rows",()=>{
  const old=history(),incoming=history();
  delete incoming.a;
  delete incoming.sh000688;
  incoming.b=series(2);
  incoming.c=series(1,3);
  incoming.d=series(1,4,11);
  incoming.e.bars[0].volume=0;
  assert.deepEqual(dailyArchive(symbols,incoming,old),{days:history(),missing:[]});
});

test("missing and late histories can be recovered as complete series, never stitched",()=>{
  const old=history(),incoming=history();
  delete old.a;
  old.b=series(2);
  old.c=series(1,3);
  incoming.b=series(1,4,11);
  assert.deepEqual(dailyArchive(symbols,incoming,old).days,incoming);
  assert.equal(old.b.bars.length,3);
});

test("a stale or suspended symbol cannot become a same-day observation",()=>{
  const now=history();
  now.a=series(1,3);
  const result=dailyArchive(symbols,now);
  assert.deepEqual(result.missing,["a"]);
  assert.equal(result.days.a.asOf,"2026-12-03");
  delete now.b;
  assert.throws(()=>dailyArchive(symbols,now),/缺少同日行情/);
  assert.throws(()=>dailyArchive(symbols,history(),{sh000300:series(1,3)}),/日期/);
  assert.throws(()=>dailyArchive(symbols,{...history(),sh000300:null},history()),/日期/);
});
