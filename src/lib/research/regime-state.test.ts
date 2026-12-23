import assert from "node:assert/strict";
import test from "node:test";
import { CALIBRATION_UNIVERSE as stocks } from "./calibration-universe.ts";
import type { Point } from "./contest.ts";
import { classifyMarket } from "./regime-state.ts";
import type { Bar } from "./types.ts";

const date = (t: number) => new Date(Date.UTC(2025, 0, t + 1)).toISOString().slice(0, 10);
const first = 59;
const hot = ["银行", "煤炭", "电子"], old = ["通信", "钢铁", "汽车"];

function fixture({ days = 21, slope = 0, rotating = false, news = 2, strength = 1,
  counts = (_i: number): number => 0 } = {}) {
  const series = (price: (t: number) => number): Bar[] => Array.from({ length: first + days }, (_, t) => ({
    date: date(t), open: 100, high: 150, low: 50, close: price(t), volume: 100,
  }));
  const bars = new Map([["sh000300", series(t => 100 + slope * t)]]);
  const factors = new Map<string, number[][]>();
  const last = first + days - 1;
  for (const { symbol, industry } of stocks) {
    const n = hot.indexOf(industry);
    bars.set(symbol, series(t => {
      if (!rotating) return 100;
      if (n >= 0 && t > last - 5) return 100 + (5 - n) * strength;
      if (old.includes(industry) && t > last - 10) return 104;
      return 100;
    }));
  }
  const batches = Array.from({ length: days }, (_, i) => stocks.map(({ symbol, industry, board }): Point => {
    const t = i + first;
    const heat = Number(hot.slice(0, news).includes(industry));
    factors.set(date(t) + "/" + symbol, [[counts(i)], [], [0, 0, 0, heat]]);
    return { symbol, board, t, date: date(t), target: date(t + 1), ref: date(t + 1),
      regime: "震荡", baseline: .5, x: [], up: null };
  }));
  return { bars, batches, factors };
}

type Data = ReturnType<typeof fixture>;
const run = (d: Data) => classifyMarket(d.batches, d.bars, d.factors);
const current = (d: Data) => run(d).get(d.batches.at(-1)![0].date)!;

test("market trend follows the index's 20 and 60-session averages and 20-session move", () => {
  for (const [slope, trend, key] of [[.2, "偏强", "bull"], [-.2, "偏弱", "bear"], [.05, "震荡", "range"]] as const) {
    const state = current(fixture({ slope, days: 1 }));
    assert.equal(state.key, key);
    assert.equal(state.trend, trend);
    assert.equal(state.breadth, 0);
    assert.equal(state.month, (100 + slope * first) / (100 + slope * (first - 20)) - 1);
  }
});

test("rotation requires complete sector turnover, relative strength and rising coverage in two leaders", () => {
  const state = current(fixture({ rotating: true }));
  assert.equal(state.rotation, 1);
  assert.deepEqual(state.leaders, hot);
  assert.equal(state.key, "rotation");
  assert.equal(current(fixture({ rotating: true, news: 1 })).key, "range");
  assert.equal(current(fixture({ rotating: true, strength: .2 })).key, "range");
});

test("policy activity takes precedence after a warmup, counting each market headline once", () => {
  const states = run(fixture({ rotating: true, counts: i => Number(i >= 19) * 2 }));
  assert.notEqual(states.get(date(first + 19))!.key, "policy");
  const state = states.get(date(first + 20))!;
  assert.equal(state.rotation, 1);
  assert.equal(state.key, "policy");
  assert.equal(state.policies, 2);
  assert.equal(state.policyThreshold, 2);
  assert.equal(current(fixture({ counts: i => Number(i === 20) })).key, "range");
});

test("trailing percentile excludes the current and expired observations", () => {
  const state = current(fixture({ days: 81, counts: i => i < 20 ? 9 : i < 68 ? 2 : 3 }));
  // Previous 60 observations have 48 twos and 12 threes. Position 48 is two.
  assert.equal(state.policyThreshold, 3);
  assert.equal(state.key, "policy");
  const regular = current(fixture({ counts: () => 3 }));
  assert.equal(regular.policyThreshold, 4);
  assert.equal(regular.key, "range");
});

test("future market and news changes and all future labels leave prior states unchanged", () => {
  const data = fixture({ days: 22 });
  const states = run(data);
  const last = data.batches.at(-1)!;
  for (const batch of data.batches) for (const row of batch) row.up = true;
  data.bars.get("sh000300")!.at(-1)!.close = 115;
  for (const row of last) data.factors.get(row.date + "/" + row.symbol)![0][0] = 10;
  const changed = run(data);
  assert.notEqual(changed.get(last[0].date)!.key, states.get(last[0].date)!.key);
  assert.deepEqual([...changed].slice(0, -1), [...states].slice(0, -1));
});

test("malformed, duplicated, incomplete and conflicting data fail closed", () => {
  const data = fixture({ days: 2 });
  const [a, b] = data.batches;
  const key = a[0].date + "/" + a[0].symbol;
  for (const batches of [[b, a], [[...a, a[0]]], [a.slice(0, 95)]])
    assert.throws(() => run({ ...data, batches }), /市场环境/);
  const f = data.factors.get(key)!;
  f[2][3] = 0.123;
  assert.throws(() => run(data), /情报不一致/);
  f[2][3] = 0;
  f[0][0] = 1;
  assert.throws(() => run(data), /情报不一致/);
  data.factors.delete(key);
  assert.throws(() => run(data), /情报不一致/);
});
