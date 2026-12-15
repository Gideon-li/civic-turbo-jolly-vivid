import assert from "node:assert/strict";
import { test } from "node:test";
import type { CalibrationSample } from "./calibration-report.ts";
import { precisionInterval } from "./calibration-uncertainty.ts";

function sample(t: number, patch: Partial<CalibrationSample> = {}): CalibrationSample {
  return {
    t, date: new Date(Date.UTC(2025, 0, 1 + t)).toISOString().slice(0, 10),
    symbol: "sh600000", h: 1, raw: 0.5, calibrated: 0.5,
    up: t % 3 === 0, added: false, selected: false, ...patch,
  };
}

const panel = (n: number) => Array.from({ length: n }, (_, i) => sample(i));

test("all stocks on a date stay together, pooled ratios use every call and include 50%", () => {
  // Every circular block contains 20 raw misses and one extra raw hit.
  // Calibrated calls include that hit plus the daily correctly predicted rises.
  const rows = panel(60).flatMap(({t}) => [
    sample(t, { up: false, calibrated: 0.49 }),
    sample(t, { symbol: "sh600001", raw: 0.49, up: true }),
    ...(t % 20 ? [] : [sample(t, { symbol: "sh600002", up: true })]),
  ]);
  assert.deepEqual(precisionInterval(rows), { low: 1 - 1/21, high: 1 - 1/21 });
  const duplicated = rows.flatMap(r => [r, { ...r, symbol: r.symbol.replace("sh", "sz") }]);
  assert.deepEqual(precisionInterval(duplicated), precisionInterval(rows));
});

test("paired draws cancel identical models and changing the order of stocks and dates has no effect", () => {
  const rows = panel(79);
  assert.deepEqual(precisionInterval(rows), { low: 0, high: 0 });
  const varied = rows.map(r => ({ ...r, calibrated: r.t % 4 === 0 ? 0.49 : 0.5 }));
  const interval = precisionInterval(varied);
  assert.ok(interval && interval.low < interval.high);
  assert.deepEqual(precisionInterval(varied.flatMap(r => [r, { ...r, symbol: "sh600002" }])), interval);
  const reversed = precisionInterval(varied.map(r => ({ ...r, raw: r.calibrated, calibrated: r.raw })));
  assert.ok(reversed);
  assert.ok(Math.abs(interval.low + reversed.high) < 1e-12);
  assert.ok(Math.abs(interval.high + reversed.low) < 1e-12);
  assert.deepEqual(precisionInterval([...varied].reverse()), interval);
  assert.deepEqual(precisionInterval(varied), interval);
});

test("truncate the last circular block to the exact number of dates", () => {
  const rows = panel(61).flatMap(r => [
    { ...r, up: false, calibrated: 0.49 },
    { ...r, symbol: "sh600001", up: r.t % 2 === 0, raw: 0.49 },
  ]);
  const interval = precisionInterval(rows);
  assert.ok(interval);
  // Every draw includes 61 calibrated calls and the raw hit rate is zero.
  for (const q of [interval.low, interval.high]) assert.ok(Math.abs(q * 61 - Math.round(q * 61)) < 1e-12);
});

test("require 60 dates and 20 distinct bullish dates for each model, including quiet dates in draws", () => {
  assert.equal(precisionInterval([]), null);
  assert.equal(precisionInterval(panel(59).flatMap(r => [r, { ...r, symbol: "sh600003" }])), null);
  const quiet = panel(60).map(r => ({ ...r, raw: r.t % 3 ? 0.49 : 0.5, calibrated: r.t % 3 ? 0.49 : 0.5 }));
  assert.deepEqual(precisionInterval(quiet), { low: 0, high: 0 });
  for (const key of ["raw", "calibrated"] as const) {
    assert.equal(precisionInterval(quiet.map(r => r.t ? r : { ...r, [key]: 0.49 })), null);
    // 20 adjacent bullish dates meet the day threshold, but over 5% of
    // resampled series miss this cluster. Undefined ratios must not become zero.
    const clustered = panel(240).map(r => ({ ...r, [key]: r.t < 20 ? 0.5 : 0.49 }));
    assert.equal(precisionInterval(clustered), null);
  }
});
