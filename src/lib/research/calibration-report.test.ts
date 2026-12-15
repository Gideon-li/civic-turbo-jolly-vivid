import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateCalibration, type CalibrationSample } from "./calibration-report.ts";
import type { Bar } from "./types.ts";

const symbol = "sh600519";
const dates = ["2026-03-31", "2026-04-01", "2026-04-02", "2026-04-03", "2026-04-07", "2026-04-08", "2026-04-09"];

function bars(...closes: number[]): Bar[] {
  return closes.map((close, i) => ({
    date: dates[i], open: 100, close, high: Math.max(close, 100), low: Math.min(close, 100), volume: 100,
  }));
}

function sample(patch: Partial<CalibrationSample> = {}): CalibrationSample {
  return { symbol, t: 0, date: dates[0], h: 1, raw: 0.55, calibrated: 0.52, up: true, selected: true, added: false, ...patch };
}

function near(actual: number | null, expected: number) {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-12, "expected " + expected + ", received " + actual);
}

test("5-point ECE uses each model's own bins, displayed paired means keep the original membership", () => {
  const series = bars(100, 101, 101, 102, 101);
  const rows = [0.50, 0.549, 0.55, 0.60].map((raw, t) => sample({
    t, date: dates[t], up: t % 2 === 0, raw, calibrated: [0.45, 0.55, 0.59, 0.49][t], selected: t === 2,
  }));
  const result = evaluateCalibration(rows, new Map([[symbol, series]]));
  assert.deepEqual([result.n, result.dates, result.from, result.until, result.baseRate], [4, 4, dates[0], dates[3], 0.5]);
  near(result.raw.ece, (Math.abs(-0.50 + 0.549) + 0.45 + 0.60) / 4);
  near(result.calibrated.ece, (Math.abs(-0.55 + 0.49) + Math.abs(0.55 - 0.41)) / 4);
  near(result.raw.brier, (0.50 ** 2 + 0.549 ** 2 + 0.45 ** 2 + 0.60 ** 2) / 4);
  near(result.calibrated.brier, (0.55 ** 2 + 0.55 ** 2 + 0.41 ** 2 + 0.49 ** 2) / 4);
  near(result.calibrated.mean, 0.52);
  assert.deepEqual([result.raw.accuracy, result.raw.bullish, result.raw.precision, result.raw.coverage], [0.5, 4, 0.5, 1]);
  assert.deepEqual([result.calibrated.accuracy, result.calibrated.bullish, result.calibrated.coverage], [0.5, 2, 0.5]);
  assert.deepEqual(result.bins.map(b => b.n), [0, 0, 2, 1, 1]);
  assert.deepEqual(result.bins[2], { lower: 0.50, upper: 0.55, n: 2, raw: (0.50 + 0.549) / 2, calibrated: 0.50, actual: 0.5 });
  assert.deepEqual([result.raw55.count, result.raw55.hits, result.raw55.coverage], [2, 1, 0.5]);
  assert.deepEqual([result.picks.count, result.picks.hits, result.picks.precision, result.picks.coverage], [1, 1, 1, 0.25]);
});

test("0/1 probabilities and a flat close are scored, empty denominators remain unavailable", () => {
  const empty = evaluateCalibration([], new Map());
  assert.deepEqual([empty.n, empty.from, empty.until, empty.baseRate], [0, null, null, null]);
  assert.deepEqual(empty.raw, { accuracy: null, brier: null, precision: null, coverage: null, mean: null, bullish: 0, ece: null });
  assert.deepEqual(empty.calibrated, empty.raw);
  assert.ok(empty.bins.every(b => !b.n && b.raw === null && b.calibrated === null && b.actual === null));
  assert.equal(empty.picks.coverage, null);
  const result = evaluateCalibration([
    sample({ raw: 0, calibrated: 0, up: false, selected: false }),
    sample({ t: 1, date: dates[1], raw: 1, calibrated: 0.45, selected: false }),
  ], new Map([[symbol, bars(100, 100, 101)]]));
  assert.deepEqual(result.bins.map(b => b.n), [1, 0, 0, 0, 1]);
  assert.deepEqual([result.raw.ece, result.raw.brier, result.raw.accuracy], [0, 0, 1]);
  assert.deepEqual([result.calibrated.precision, result.calibrated.coverage], [null, 0]);
  assert.deepEqual([result.picks.precision, result.picks.coverage, result.picks.net15], [null, 0, null]);
});

test("simulation uses next open, a later exit for each horizon and a single round-trip cost", () => {
  for (const h of [1, 3, 5] as const) {
    const series = bars(98, 101, 102, 103, 104, 105, 106);
    const result = evaluateCalibration([sample({ h })], new Map([[symbol, series]]));
    const gross = (h + 1) / 100;
    near(result.picks.net15, gross - 0.0015);
    near(result.picks.net30, gross - 0.003);
    assert.deepEqual(result.raw55, result.picks);
    assert.equal(result.picks.winRate, 1);
    assert.equal(result.picks.breakdown[0].quarter, "2026Q1");
  }
});

test("signal quarters include partial periods, overlapping trades and skipped or unfinished orders", () => {
  const other = "sz000001";
  const skipped = bars(100, 110, 108);
  skipped[1].open = 110;
  const result = evaluateCalibration([
    sample({ date: dates[1], t: 1 }),
    sample({ symbol: other, added: true }),
    sample({ date: dates[2], t: 2, up: false }),
    sample(),
  ], new Map([[symbol, bars(100, 101, 103, 99)], [other, skipped]]));
  const group = result.picks;
  assert.deepEqual([group.count, group.days, group.hits, group.precision], [4, 3, 3, 0.75]);
  assert.deepEqual([group.trades, group.winRate, group.skipped, group.pending], [2, 0.5, 1, 1]);
  near(group.net15, (0.03 - 0.01) / 2 - 0.0015);
  near(group.net30, (0.03 - 0.01) / 2 - 0.003);
  assert.deepEqual([group.quarters, group.positiveQuarters], [2, 1]);
  assert.deepEqual(group.breakdown.map(b => [b.quarter, b.trades]), [["2026Q1", 1], ["2026Q2", 1]]);
  near(group.breakdown[0].net15, 0.03 - 0.0015);
  near(group.breakdown[1].net15, -0.01 - 0.0015);
});

test("a known direction with an unavailable exit or entry has no recorded return", () => {
  const noOpen = bars(100, 101, 102);
  noOpen[1].open = NaN;
  for (const series of [noOpen, bars(100, 101), bars(100, 101, 90)]) {
    const { picks } = evaluateCalibration([sample()], new Map([[symbol, series]]));
    assert.deepEqual([picks.hits, picks.trades, picks.pending, picks.quarters, picks.positiveQuarters], [1, 0, 1, 0, 0]);
    assert.deepEqual([picks.net15, picks.net30, picks.winRate], [null, null, null]);
    assert.deepEqual(picks.breakdown, [{ quarter: "2026Q1", trades: 0, net15: null }]);
  }
});

test("reject duplicate, mixed-horizon, unresolved, mislabelled and malformed samples", () => {
  const series = bars(100, 101, 102, 103, 104);
  const bySymbol = new Map([[symbol, series]]);
  const row = sample({ h: 3 });
  assert.throws(() => evaluateCalibration([row, row], bySymbol));
  assert.throws(() => evaluateCalibration([row, sample({ t: 1, date: dates[1] })], bySymbol));
  for (const patch of [
    { symbol: "unknown" }, { date: dates[1] }, { t: -1 }, { up: false }, { raw: NaN }, { raw: -0.01 },
    { calibrated: 1.01 }, { calibrated: Infinity }, { selected: undefined }, { added: undefined },
  ]) assert.throws(() => evaluateCalibration([{ ...row, ...patch } as CalibrationSample], bySymbol));
  assert.throws(() => evaluateCalibration([row], new Map([[symbol, series.slice(0, 3)]])));
  for (const patch of [{ date: dates[0] }, { date: "2026-03-32" }, { close: 0 }, { close: NaN }, { volume: 0 }]) {
    const broken = series.map((b, i) => i === 1 ? { ...b, ...patch } : b);
    assert.throws(() => evaluateCalibration([row], new Map([[symbol, broken]])));
  }
});
