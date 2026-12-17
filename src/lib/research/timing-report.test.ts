import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateTiming, type TimingSample } from "./timing-report.ts";
import { MARKET_REASONS } from "./timing.ts";
import type { Bar } from "./types.ts";

const symbol = "sh600519", other = "sz000001";
const date = (t: number) => new Date(Date.UTC(2026, 2, 31 + t)).toISOString().slice(0, 10);
const series = (closes: number[]): Bar[] => closes.map((close, i) => ({
  date: date(i), open: 100, close, low: Math.min(100, close), high: Math.max(100, close), volume: 100,
}));
function sample(t: number, patch: Partial<TimingSample> = {}): TimingSample {
  return { symbol, date: date(t), t, h: 1, raw: 0.5, up: true, market: true, sector: true, ...patch };
}

test("both gates are required, rejected calls are counted once and coverage uses all forecasts", () => {
  const bars = new Map([[symbol, series([100, 101, 99, 98, 100, 100, 101])]]);
  const report = evaluateTiming([
    sample(4, { up: false, market: false, sector: false }),
    sample(3, { raw: 0.49999 }),
    sample(2, { up: false, market: false }),
    sample(1, { up: false, sector: false }),
    sample(0),
  ], bars);
  assert.deepEqual([report.n, report.dates, report.from, report.until, report.baseRate], [5, 5, date(0), date(4), 2/5]);
  const { baseline, market, sector, rejected } = report;
  assert.deepEqual([baseline, market, sector, rejected].map(r => [r.count, r.hits, r.precision, r.coverage]), [
    [4, 1, 1/4, 4/5], [2, 1, 1/2, 2/5], [1, 1, 1, 1/5], [3, 0, 0, 3/5],
  ]);
  assert.equal(report.interval, null);
  assert.deepEqual(report.breakdown.map(b => [b.quarter, b.sector, b.trades]), [
    ["2026Q1", sector.net15, 1], ["2026Q2", null, 0],
  ]);
  assert.equal(report.breakdown[0].baseline, sector.net15);
  assert.equal(report.breakdown[1].baseline, rejected.net15);
  assert.deepEqual([sector.winRate, sector.quarters, sector.positiveQuarters], [0, 1, 0]);
  assert.ok(Math.abs(sector.net15! - (-0.01 - 0.0015)) < 1e-12);
  assert.ok(Math.abs(sector.net30! - (-0.01 - 0.003)) < 1e-12);
});

test("empty windows, no signals and signals without completed trades have distinct denominators", () => {
  const empty = evaluateTiming([], new Map());
  assert.deepEqual([empty.from, empty.until, empty.baseRate, empty.sector.coverage], [null, null, null, null]);
  assert.deepEqual(empty.breakdown, []);
  const skipped = series([100, 110, 110]);
  skipped[1].open = 110;
  const bars = new Map([[symbol, series([100, 101])], [other, skipped]]);
  const none = evaluateTiming([sample(0, { raw: 0 })], bars);
  assert.deepEqual([none.baseline.precision, none.baseline.coverage], [null, 0]);
  const report = evaluateTiming([sample(0), sample(0, { symbol: other })], bars);
  const { sector } = report;
  assert.deepEqual([sector.count, sector.hits, sector.days, sector.trades, sector.skipped, sector.pending], [2, 2, 1, 0, 1, 1]);
  assert.deepEqual([sector.net15, sector.net30, sector.winRate, sector.quarters], [null, null, null, 0]);
  assert.deepEqual(report.breakdown, [{ quarter: "2026Q1", baseline: null, sector: null, trades: 0 }]);
});

test("paired interval measures final minus baseline precision and includes dates without bullish signals", () => {
  const rows = Array.from({length: 60}, (_, t) => {
    const raw = t % 2 ? 0 : 0.5;
    return [sample(t, { raw }), sample(t, { raw, symbol: other, up: false, market: false })];
  }).flat();
  const bars = new Map([
    [symbol, series(Array.from({ length: 62 }, (_, i) => 100 + i/100))],
    [other, series(Array.from({ length: 62 }, (_, i) => 100 - i/100))],
  ]);
  assert.deepEqual(evaluateTiming(rows, bars).interval, { low: 0.5, high: 0.5 });
  assert.equal(evaluateTiming(rows.slice(2), bars).interval, null);
});

test("validate the whole window before filtering, including rejected and non-bullish observations", () => {
  const data = series([100, 101, 102, 103, 104]);
  const bars = new Map([[symbol, data]]);
  const a = sample(0, { h: 3, raw: 0.2 });
  assert.throws(() => evaluateTiming([a, a], bars));
  assert.throws(() => evaluateTiming([a, sample(1)], bars));
  for (const patch of [
    { symbol: other }, { date: date(1) }, { t: -1 }, { t: 0.1 }, { up: false }, { raw: NaN }, { raw: -0.1 },
    { raw: 1.1 }, { market: undefined }, { sector: undefined }, { t: 2, date: date(2) },
  ]) assert.throws(() => evaluateTiming([{ ...a, ...patch } as TimingSample], bars));
  for (const patch of [{ date: date(0) }, { date: "2026-03-32" }, { close: NaN }, { volume: 0 }]) {
    const bad = data.map((d, i) => i === 1 ? { ...d, ...patch } : d);
    assert.throws(() => evaluateTiming([a], new Map([[symbol, bad]])));
  }
});

test("a market rejection can have multiple reasons without counting an extra rejection or blaming the sector", () => {
  const bars = new Map([[symbol,series([100,101,102,103,104,105])]]);
  const report = evaluateTiming([
    sample(0,{market:false,sector:false,industryPass:false,reasons:MARKET_REASONS.slice(0,2)}),
    sample(1,{sector:false,industryPass:false}), sample(2,{sector:false,industryPass:true}),
    sample(3,{market:false,raw:0.48,reasons:[MARKET_REASONS[2]]}),
  ],bars);
  assert.equal(report.rejected.count,3);
  assert.deepEqual(report.exclusions.map(r=>r.count),[1,1,0,1,1]);
  assert.equal(report.exclusions[2].precision,null);
});
