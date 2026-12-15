import assert from "node:assert/strict";
import { test } from "node:test";
import { buildForecast, type ValidationPoint } from "./forecast.ts";
import { calibrate, calibratedProbability, observations, selectedSignal, type Observation } from "./probability-calibration.ts";

// Synthetic dates and outcomes for causality tests only. A 3-session label
// issued at index 39 becomes observable at 42 and eligible for fitting at 43.
const date = (t: number) => new Date(Date.UTC(2025, 0, 1 + t)).toISOString().slice(0, 10);

function panel(days: number, width = 25): Observation[] {
  return Array.from({ length: days * width }, (_, i) => {
    const t = Math.floor(i / width), stock = i % width;
    return {
      t, symbol: "sh" + (600000 + stock), date: date(t), h: 3, target: date(t + 3), added: false,
      raw: stock % 2 ? 0.4 : 0.6, up: (t + stock) % 10 < (stock % 2 ? 4 : 6),
    };
  });
}

test("extract only the requested horizon, checking the issue-time training boundary and target alignment", () => {
  const report = buildForecast([]);
  const point: ValidationPoint = {
    originDate: date(7), targetDate: date(10), originIndex: 7, targetIndex: 10, trainedThroughIndex: 7,
    trainingSamples: 0, upProbability: 0.55, actualReturn: 0, expectedReturn: 0, lowerReturn: -0.1, upperReturn: 0.1,
    majorityUp: true, weights: [],
  };
  const series = report.horizons.find(row => row.horizon === 3)!;
  series.history = [point];
  assert.deepEqual(observations("sh600519", true, report, 3), [{
    t: 7, symbol: "sh600519", h: 3, added: true, date: date(7), target: date(10), raw: 0.55, up: false,
  }]);
  assert.deepEqual(observations("sh600519", true, report, 5), []);
  for (const patch of [{ trainedThroughIndex: 8 }, { targetIndex: 9 }, { actualReturn: NaN }]) {
    series.history = [{ ...point, ...patch }];
    assert.throws(() => observations("sh600519", true, report, 3));
  }
});

test("require 40 distinct settlement dates and 1000 prior labels, with no substitute for unavailable fits", () => {
  for (const rows of [[], panel(39, 30), panel(40).slice(1)]) {
    assert.deepEqual(calibrate(rows, date(50)), { history: [], fit: null });
  }
  const rows = panel(40);
  assert.deepEqual(calibrate(rows, date(42)), { history: [], fit: null });
  const { history, fit } = calibrate(rows, date(43));
  assert.ok(fit);
  assert.deepEqual([fit.samples, fit.dates, fit.through], [1000, 40, date(42)]);
  assert.deepEqual(history, []);
});

test("same-day labels can be reviewed but never train the current fit, pending labels have no effect", () => {
  const rows = panel(54);
  const asOf = date(49);
  const result = calibrate(rows, asOf);
  assert.ok(result.fit);
  assert.deepEqual([result.fit.samples, result.fit.dates, result.fit.through], [46 * 25, 46, date(48)]);
  assert.equal(result.history.length, 4 * 25);
  assert.equal(result.history[0].date, date(43));
  assert.equal(result.history.at(-1)?.date, date(46));
  assert.deepEqual(calibrate(rows.filter(r => r.target <= asOf), asOf), result);
  assert.deepEqual(calibrate(rows, asOf, false), { fit: result.fit, history: [] });
  const revised = rows.map(r => r.target >= asOf ? { ...r, up: !r.up } : r);
  const rerun = calibrate(revised, asOf);
  assert.deepEqual(result.fit, rerun.fit);
  assert.notEqual(result.history.at(-1)?.up, rerun.history.at(-1)?.up);
  assert.deepEqual(result.history.map(r => r.calibrated), rerun.history.map(r => r.calibrated));
});

test("all historical probabilities match the live fit on strictly earlier settlements, even with unsorted inputs", () => {
  const rows = panel(53);
  const { history } = calibrate(rows, date(55));
  const reversed = calibrate([...rows].reverse(), date(55));
  for (const t of [43, 47, 52]) {
    const prior = rows.filter(r => r.target < date(t));
    const { fit } = calibrate(prior, date(t), false);
    assert.ok(fit);
    assert.equal(fit.through, date(t - 1));
    const batch = history.filter(r => r.t === t);
    assert.equal(batch.length, 25);
    for (const row of batch) {
      const p = calibratedProbability(row.raw, fit);
      assert.equal(row.calibrated, p);
      assert.equal(row.selected, selectedSignal(row.raw, p));
      const other = reversed.history.find(r => r.date === row.date && r.symbol === row.symbol)!;
      assert.ok(Math.abs(other.calibrated - p) < 1e-12);
    }
  }
});

test("extension stocks receive forecasts but their dates, probabilities and outcomes never affect the fitted curve", () => {
  const base = panel(52), asOf = date(54);
  const extra = panel(52).map(r => ({ ...r, symbol: "sz00" + r.symbol.slice(-4), added: true, raw: 0.95, up: false }));
  assert.deepEqual(calibrate(extra, asOf), { history: [], fit: null });
  const original = calibrate(base, asOf);
  const extended = calibrate([...base, ...extra], asOf);
  assert.deepEqual(extended.fit, original.fit);
  assert.deepEqual(extended.history.filter(r => !r.added), original.history);
  assert.equal(extended.history.filter(r => r.added).length, original.history.length);
  const changed = calibrate([...base, ...extra.map(r => ({ ...r, up: true, raw: 0.05 }))], asOf);
  assert.deepEqual(changed.fit, original.fit);
  assert.deepEqual(changed.history.filter(r => !r.added), original.history);
});

test("nonnegative slope keeps probabilities finite and monotone even with inverted or one-sided labels", () => {
  const base = panel(45);
  for (const rows of [base, base.map(r => ({ ...r, up: r.raw < 0.5 })), base.map(r => ({ ...r, up: true }))]) {
    const { fit } = calibrate(rows, date(48), false);
    assert.ok(fit && fit.slope >= 0 && Number.isFinite(fit.slope) && Number.isFinite(fit.intercept));
    const points = [0, 0.01, 0.3, 0.5, 0.99, 1].map(raw => calibratedProbability(raw, fit));
    assert.ok(points.every((p, i) => Number.isFinite(p) && p > 0 && p < 1 && (!i || p >= points[i - 1])));
    for (const raw of [NaN, -0.01, 1.01]) assert.throws(() => calibratedProbability(raw, fit));
  }
});

test("reject mixed horizons, duplicates and impossible chronology, require both inclusive signal floors", () => {
  const [a, b] = panel(1);
  assert.throws(() => calibrate([a, a], date(5)));
  assert.throws(() => calibrate([a, { ...b, h: 5, target: date(5) }], date(6)));
  for (const target of [a.date, date(-1)]) assert.throws(() => calibrate([{ ...a, target }], date(5)));
  assert.equal(selectedSignal(0.55, 0.52), true);
  assert.equal(selectedSignal(0.54999, 0.99), false);
  assert.equal(selectedSignal(0.99, 0.51999), false);
  assert.equal(selectedSignal(0.99, NaN), false);
});
