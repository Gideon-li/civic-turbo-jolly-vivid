import assert from "node:assert/strict";
import { test } from "node:test";
import { measure, type Sample } from "./contest-metrics.ts";
import type { Bar } from "./types.ts";

const date = (i: number) => new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10);

function day(t = 0, size = 20): Sample[] {
  return Array.from({ length: size }, (_, i) => ({
    symbol: "sh" + (600000 + i), date: date(t), t, up: i < 10,
    scores: [0.4, 0.4, 0.4, i / 100, 0.4, 0.4, 0.4],
  }));
}

function series(): Bar[] {
  return Array.from({ length: 7 }, (_, t) => ({
    date: date(t), open: 100, close: t === 0 ? 100 : 101 + t,
    low: 100, high: 110, volume: 100,
  }));
}

function near(actual: number | null, expected: number) {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-12);
}

test("empty panels, unavailable labels and invalid model outputs cannot create spurious metrics", () => {
  assert.deepEqual(measure([], new Map(), 1), {
    from: "", to: "", dates: 0, n: 0, baseRate: null, models: [], intervals: [],
  });
  const missing = day().map(r => ({ ...r, up: null }));
  const result = measure(missing, new Map(), 1);
  assert.equal(result.n, 0);
  assert.equal(result.baseRate, null);
  assert.equal(result.models.length, 7);
  for (const m of result.models) {
    assert.equal(m.accuracy, null);
    assert.equal(m.brier, null);
    assert.equal(m.precision, null);
    assert.deepEqual(m.top10, { signals: 10, n: 0, rate: null, trades: 0, net: null, net30: null });
  }
  const row = missing[0];
  assert.throws(() => measure([row, row], new Map(), 1), /样本重复/);
  for (const scores of [[], Array<number>(7), ...[NaN, Infinity, 1.01, -0.01].map(p => [...row.scores.slice(1), p])]) {
    assert.throws(() => measure([{ ...row, scores }], new Map(), 1), /字段无效/);
  }
});

test("direction, inclusive bullish threshold, precision and Brier use only known results", () => {
  const rows = day(0, 4);
  rows[1].up = false;
  rows[3].up = null;
  rows.forEach((r, i) => r.scores[0] = [0.5, 0.75, 0.25, 0.99][i]);
  const { n, baseRate, models } = measure(rows, new Map(), 3);
  assert.equal(n, 3);
  assert.equal(baseRate, 2 / 3);
  assert.equal(models[0].accuracy, 1 / 3);
  assert.equal(models[0].bullish, 2);
  assert.equal(models[0].precision, 0.5);
  near(models[0].brier, (0.25 + 2 * 0.75 ** 2) / 3);
  assert.equal(models[1].bullish, 0);
  assert.equal(models[1].precision, null);
  assert.equal(models[0].top10.signals, 0);
});

test("rank by date and model before dropping missing labels, even under 50%, with symbol tie breaks", () => {
  const first = day(0, 21);
  first[0].up = null;
  first[20].up = true;
  const second = day(1, 10).map(r => ({ ...r, up: false }));
  // Third period has nine rows. It contributes to overall scores only.
  const rows = [...first, ...second, ...day(2, 9)].reverse();
  const result = measure(rows, new Map(), 1);
  assert.deepEqual([result.from, result.to, result.dates, result.n], [date(0), date(2), 3, 39]);
  const [raw, , , mix] = result.models;
  assert.deepEqual(raw.top10, { signals: 20, n: 19, rate: 9 / 19, trades: 0, net: null, net30: null });
  assert.deepEqual(raw.top20, { signals: 20, n: 19, rate: 9 / 19, trades: 0, net: null, net30: null });
  assert.equal(mix.top10.n, 20);
  assert.equal(mix.top10.rate, 1 / 20);
  assert.equal(mix.top20.rate, 10 / 20);
  assert.equal(mix.bullish, 0);
});

test("1/3/5-day costs apply once to actual fills with matching dates; calendar periods never trade", () => {
  const rows = day();
  const bars = new Map(rows.map(r => [r.symbol, series()]));
  bars.get(rows[0].symbol)![1].open = 110; // locked open
  bars.get(rows[1].symbol)!.length = 2; // outcome can precede trade settlement
  bars.get(rows[2].symbol)![0].date = "2024-12-31"; // stale origin index
  rows[3].up = null;
  for (const h of [1, 3, 5] as const) {
    const { top10, top20 } = measure(rows, bars, h).models[0];
    assert.equal(top10.n, 9);
    assert.equal(top10.trades, 6);
    assert.equal(top20.trades, 16);
    for (const list of [top10, top20]) {
      near(list.net, (h + 2) / 100 - 0.0015);
      near(list.net30, (h + 2) / 100 - 0.003);
    }
  }
  for (const h of ["month", "year"] as const) {
    const { top10, top20 } = measure(rows, bars, h).models[0];
    assert.equal(top10.rate, 1);
    assert.equal(top20.rate, 9 / 19);
    for (const list of [top10, top20]) {
      assert.equal(list.trades, 0);
      assert.equal(list.net, null);
      assert.equal(list.net30, null);
    }
  }
});

test("20-period blocks pool denominators within each top 10, subtracting dynamic from challenger", () => {
  const rows = Array.from({ length: 60 }, (_, t) => day(t).map((r, i) => ({
    ...r, up: i >= 10 ? i < 15 : t % 20 === 0 ? true : i === 0 ? false : null,
  }))).flat();
  // Every 20-period circular block has 10 known wins and 19 known losses for
  // the first model. Dynamic always selects the other ten with 5 wins per day.
  const { intervals } = measure(rows, new Map(), "month");
  assert.deepEqual(intervals[0], { low: 10 / 29 - 0.5, high: 10 / 29 - 0.5 });
  assert.deepEqual(intervals[3], { low: 0, high: 0 });
  assert.equal(measure(rows.slice(20), new Map(), "month").intervals[0], null);
  const sparse = rows.map(r => r.t % 3 === 0 && r.t > 0 ? r : { ...r, up: null });
  assert.equal(measure(sparse, new Map(), "month").intervals[0], null);
});

test("paired date draws cancel identical time-varying predictions and remain reproducible", () => {
  const panel = Array.from({ length: 73 }, (_, t) => day(t).map((r, i) => {
    r.scores[6] = r.scores[3];
    r.up = i >= 10 && t < 35;
    return r;
  })).flat();
  const { intervals } = measure(panel, new Map(), 5);
  assert.deepEqual(intervals[6], { low: 0, high: 0 });
  assert.ok(intervals[0] && intervals[0].low < intervals[0].high && intervals[0].high <= 0);
  assert.deepEqual(measure(panel.reverse(), new Map(), 5).intervals, intervals);
});
