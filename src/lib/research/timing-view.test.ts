import assert from "node:assert/strict";
import { test } from "node:test";
import { CALIBRATION_UNIVERSE as stocks } from "./calibration-universe.ts";
import { timingIntel } from "./timing-intel.ts";
import type { TimingCall } from "./timing-log.server.ts";
import { TIMING_VERSION, type PeerSignal } from "./timing.ts";
import { timingDay, timingResults } from "./timing-view.server.ts";

type Inputs = Parameters<typeof timingResults>[0];
const index = Array.from({ length:60 }, (_,i) => ({
  date:new Date(Date.UTC(2026,7,10+i+2*Math.floor(i/5))).toISOString().slice(0,10),
  open:100, close:100, low:100, high:100, volume:100,
}));
const asOf = index.at(-1)!.date;
const now = new Date(asOf+"T17:15:00+08:00");
const stamp = now.toISOString();
const unknown = timingIntel(null,asOf,now);
const panel = new Map(stocks.map(({symbol}) => [
  symbol, index.slice(-6).map(({date},i)=>({date,share:i<3 ? -0.01 : 0.01})),
]));

// Build the same server-side shape as a completed calibration scan, entirely in memory.
function scan(): Inputs {
  const bars = index.map((bar,i) => ({...bar,close:100+i,high:100+i,volume:100+i}));
  const histories: Inputs["histories"] = new Map();
  for (const {symbol} of stocks) histories.set(symbol,{
    bars,asOf,stale:false,warnings:[],source:"test-"+symbol,fetchedAt:stamp,
  });
  const horizons = ([1,3,5] as const).map(h => ({
    h, through:index.at(-2)!.date, samples:1000,
    rows:stocks.map(({symbol},i) => ({
      symbol,raw:0.4+i/1000+h/100,calibrated:0.9,selected:false,
      accuracy:null,precision:null,n:0,bullish:0,
    })),
  }));
  horizons[1].rows.reverse();
  return {index,histories,view:{
    asOf,horizons,errors:[],count:stocks.length,total:stocks.length,
    originals:stocks.filter(s=>!s.added).length,computed:stamp,
  }};
}

test("timing captures only the completed Shanghai date, from 17:15 inclusive until local midnight", () => {
  const inputs = scan();
  const session = timingResults(inputs,panel);
  assert.ok(session);
  const midnight = Date.parse(asOf+"T00:00:00+08:00")+86_400_000;
  for (const time of [now.getTime()-1,midnight,midnight+18*3_600_000]) {
    assert.equal(timingDay(inputs,session,unknown,new Date(time)),null);
  }
  assert.ok(timingDay(inputs,session,unknown,now));
  assert.ok(timingDay(inputs,session,unknown,new Date(midnight-1)));
  assert.equal(timingDay(inputs,null,unknown,now),null);
});

test("join by symbol and horizon, preserving all raw forecasts and marking alerts without modifying probabilities", () => {
  const inputs = scan();
  const session = timingResults(inputs,panel);
  assert.ok(session?.market && session.count === stocks.length);
  const intel = {...unknown,up:20,down:30,broken:5,breakRate:0.2};
  const day = timingDay(inputs,session,intel,now);
  assert.ok(day);
  assert.deepEqual([day.asOf,day.recordedAt,day.version,day.intel],[asOf,stamp,TIMING_VERSION,intel]);
  assert.equal(day.calls.length,stocks.length*3);
  assert.ok(day.calls.some(c=>c.upProbability<0.5));
  assert.ok(day.calls.some(c=>c.flow && c.sector));
  for (const {h,rows} of inputs.view.horizons) {
    const calls: Map<string,TimingCall> = new Map(day.calls.filter(c=>c.horizon===h).map(c=>[c.symbol,c]));
    assert.equal(calls.size,stocks.length);
    for (const {symbol,raw} of rows) {
      const signal: PeerSignal = session.signals.find(s=>s.symbol===symbol)!;
      const call = calls.get(symbol)!;
      assert.equal(call.upProbability,raw);
      assert.equal(call.source,inputs.histories.get(symbol)!.source);
      assert.equal(call.recordedAt,stamp);
      assert.equal(call.outcome,undefined);
      assert.deepEqual([call.market,call.sector,call.flow,call.alert],[true,signal.sector,signal.flow,true]);
    }
  }
});

test("no flow or limit observations stay unknown, and even one missing forecast cancels the batch", () => {
  const inputs = scan();
  const session = timingResults(inputs,new Map());
  assert.ok(session?.signals.every(s=>s.share===null && s.flowChange===null));
  const day = timingDay(inputs,session,unknown,now);
  assert.ok(day?.calls.every(c=>c.flow===null && c.alert===null));
  inputs.view.horizons[2].rows.pop();
  assert.equal(timingDay(inputs,session,unknown,now),null);
  inputs.view.horizons.pop();
  assert.equal(timingDay(inputs,session,unknown,now),null);
});

test("cross-date joins and duplicate symbols or horizons cannot pass a complete row count", () => {
  const inputs = scan();
  const session = timingResults(inputs,panel);
  assert.ok(session);
  inputs.view.asOf = index.at(-2)!.date;
  assert.equal(timingDay(inputs,session,unknown,now),null);
  inputs.view.asOf = asOf;
  const last = inputs.view.horizons[2];
  last.h = 3;
  assert.equal(timingDay(inputs,session,unknown,now),null);
  last.h = 5;
  last.rows[0] = last.rows[1];
  assert.equal(timingDay(inputs,session,unknown,now),null);
});

test("require a current 60-session index and 80% of the universe with aligned histories", () => {
  const inputs = scan();
  assert.equal(timingResults({...inputs,index:index.slice(1)},panel),null);
  assert.equal(timingResults({...inputs,index:index.slice(0,-1)},panel),null);
  const minimum = Math.ceil(0.8*stocks.length);
  for (const s of stocks.slice(minimum)) inputs.histories.delete(s.symbol);
  const eligible = timingResults(inputs,panel);
  assert.equal(eligible?.count,minimum);
  assert.equal(timingDay(inputs,eligible,unknown,now)?.calls.length,minimum*3);
  const series = inputs.histories.get(stocks[0].symbol)!;
  series.stale = true;
  assert.equal(timingResults(inputs,panel),null);
  series.stale = false;
  series.asOf = index.at(-2)!.date;
  assert.equal(timingResults(inputs,panel),null);
  series.asOf = asOf;
  series.bars = series.bars.slice(-20);
  assert.equal(timingResults(inputs,panel),null);
});
