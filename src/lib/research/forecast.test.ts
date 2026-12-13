import { test } from "node:test";
import assert from "node:assert/strict";
import { activeEvents, buildAdaptiveForecast, buildForecast, buildForecastPair, ADAPTIVE_FORECAST_VERSION } from "./forecast.ts";
import type { Bar } from "./types.ts";

/** Deterministic synthetic inputs verify mechanics; they are never shown as market performance. */
function fixture(n: number, flat = false): Bar[] {
  let price = 100;
  let seed = 731;
  const bars: Bar[] = [];
  const date = new Date("2022-01-03T00:00:00Z");
  for (let i = 0; i < n; i++) {
    while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() + 1);
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const open = price;
    price *= flat ? 1 : 1 + (seed / 4294967296 - 0.5) * 0.035 + Math.sin(i / 23) * 0.003;
    bars.push({ date: date.toISOString().slice(0, 10), open, close: price,
      high: Math.max(open, price) * 1.001, low: Math.min(open, price) * 0.999, volume: 1000 + i });
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return bars;
}

test("small or flat histories do not fabricate forecasts or accuracy", () => {
  for (const bars of [[], fixture(30), fixture(100), fixture(240, true)]) {
    const report = buildForecast(bars);
    assert.equal(report.status, "insufficient");
    for (const h of report.horizons) {
      assert.equal(h.expectedReturn, null);
      assert.equal(h.upProbability, null);
      assert.equal(h.metrics.directionAccuracy, null);
      assert.equal(h.metrics.sampleCount, 0);
    }
  }
});

test("640 valid sessions produce finite estimates with weights normalized and sufficient validation", () => {
  const report = buildForecast(fixture(640));
  assert.equal(report.status, "ready");
  for (const h of report.horizons) {
    assert.ok(h.metrics.sampleCount >= 60);
    assert.ok(h.trainingSamples >= 100 && h.trainingSamples <= 252);
    assert.ok(Math.abs(h.weights.reduce((sum, e) => sum + e.weight, 0) - 1) < 1e-12);
    assert.ok(h.weights.every((e) => e.weight > 0 && e.weight < 1));
    assert.ok(h.lowerReturn! <= h.upperReturn!);
    assert.ok(h.lowerReturn! > -1);
    assert.ok(h.upProbability! > 0 && h.upProbability! < 1);
    assert.ok(h.metrics.accuracyLow! <= h.metrics.directionAccuracy!);
    assert.ok(h.metrics.accuracyHigh! >= h.metrics.directionAccuracy!);
  }
  const inspect = (value: unknown): void => {
    if (typeof value === "number") assert.ok(Number.isFinite(value));
    else if (value && typeof value === "object") Object.values(value).forEach(inspect);
  };
  inspect(report);
});

test("each stored forecast exactly matches running the model on its origin prefix", () => {
  const bars = fixture(450);
  const full = buildForecast(bars);
  for (const h of full.horizons) {
    for (const point of [h.history[0], h.history[20], h.history.at(-1)!]) {
      const prefix = buildForecast(bars.slice(0, point.originIndex + 1)).horizons.find((r) => r.horizon === h.horizon)!;
      assert.equal(point.expectedReturn, prefix.expectedReturn);
      assert.equal(point.upProbability, prefix.upProbability);
      assert.equal(point.lowerReturn, prefix.lowerReturn);
      assert.equal(point.upperReturn, prefix.upperReturn);
      assert.deepEqual(point.weights, prefix.weights);
      assert.equal(point.trainingSamples, prefix.trainingSamples);
    }
  }
});

test("future suffix changes cannot rewrite past predictions or evaluation labels", () => {
  const bars = fixture(410);
  const cutoff = 320;
  const altered = bars.map((b, i) => i <= cutoff ? { ...b } : {
    ...b, open: b.open * 2, high: b.high * 2, low: b.low * 2, close: b.close * 2,
  });
  const original = buildForecast(bars);
  const changed = buildForecast(altered);
  for (let j = 0; j < original.horizons.length; j++) {
    const historical = (report: typeof original) => report.horizons[j].history.filter((p) => p.targetIndex <= cutoff);
    assert.deepEqual(historical(original), historical(changed));
  }
});

test("validation uses matured labels, 100 initial training outcomes, and non-overlapping horizons", () => {
  const bars = fixture(440);
  for (const h of buildForecast(bars).horizons) {
    h.history.forEach((point, i) => {
      assert.equal(point.targetIndex - point.originIndex, h.horizon);
      assert.ok(point.trainedThroughIndex <= point.originIndex);
      assert.ok(point.trainingSamples >= 100);
      assert.ok(point.targetIndex < bars.length);
      if (i) assert.ok(h.history[i - 1].targetIndex <= point.originIndex);
      assert.equal(point.actualReturn, bars[point.targetIndex].close / bars[point.originIndex].close - 1);
    });
    const n = h.history.length;
    const hits = h.history.filter((p) => (p.upProbability >= 0.5) === (p.actualReturn > 0)).length;
    const up = h.history.filter((p) => p.actualReturn > 0).length;
    const baseline = h.history.filter((p) => p.majorityUp === (p.actualReturn > 0)).length;
    assert.equal(h.metrics.directionAccuracy, hits / n);
    assert.equal(h.metrics.alwaysUpAccuracy, up / n);
    assert.equal(h.metrics.majorityBaselineAccuracy, baseline / n);
    const brier = h.history.reduce((sum, p) => sum + (p.upProbability - Number(p.actualReturn > 0)) ** 2, 0) / n;
    const coverage = h.history.filter((p) => p.actualReturn >= p.lowerReturn && p.actualReturn <= p.upperReturn).length / n;
    assert.equal(h.metrics.brierScore, brier);
    assert.equal(h.metrics.intervalCoverage, coverage);
    assert.equal(h.metrics.startDate, h.history[0].originDate);
    assert.equal(h.metrics.endDate, h.history[n - 1].targetDate);
  }
});

test("bad input fails closed instead of silently treating corrupt data as observations", () => {
  const good = fixture(220);
  for (const bad of [
    good.map((b, i) => i === 50 ? { ...b, close: NaN } : b),
    good.map((b, i) => i === 50 ? { ...b, date: good[49].date } : b),
    good.map((b, i) => i === 50 ? { ...b, date: "2022-02-31" } : b),
    good.map((b, i) => i === 50 ? { ...b, high: b.low / 2 } : b),
    good.map((b, i) => i === 50 ? { ...b, volume: -1 } : b),
  ]) {
    const report = buildForecast(bad);
    assert.equal(report.status, "insufficient");
    assert.equal(report.asOf, null);
    assert.ok(report.horizons.every((h) => h.metrics.sampleCount === 0 && h.expectedReturn === null));
  }
});

test("adaptive forecasts compare the same validation dates without modifying returns or weights", () => {
  const bars = fixture(500);
  const { baseline, adaptive } = buildForecastPair(bars);
  assert.deepEqual(baseline, buildForecast(bars));
  assert.equal(adaptive.version, ADAPTIVE_FORECAST_VERSION);
  assert.notEqual(adaptive.version, baseline.version);
  for (const [j, h] of adaptive.horizons.entries()) {
    const original = baseline.horizons[j];
    assert.equal(h.history.length, original.history.length);
    assert.deepEqual(h.weights, original.weights);
    assert.equal(h.expectedReturn, original.expectedReturn);
    assert.equal(h.lowerReturn, original.lowerReturn);
    assert.equal(h.upperReturn, original.upperReturn);
    assert.ok([0, 0.25, 0.5].includes(h.directionMix!));
    assert.ok(h.upProbability! > 0 && h.upProbability! < 1);
    for (const [i, point] of h.history.entries()) {
      assert.deepEqual({ ...point, upProbability: original.history[i].upProbability }, original.history[i]);
      if (i < 20) assert.equal(point.upProbability, original.history[i].upProbability);
    }
    const brier = h.history.reduce((sum, p) => sum + (p.upProbability - Number(p.actualReturn > 0)) ** 2, 0);
    assert.equal(h.metrics.brierScore, brier / h.history.length);
    assert.equal(h.metrics.directionAccuracy, h.history.filter((p) => (p.upProbability >= 0.5) === (p.actualReturn > 0)).length / h.history.length);
  }
});

test("adaptive classifier is causal in both stock and market data, with missing benchmark dates", () => {
  const bars = fixture(550);
  const market = fixture(600).filter((_, i) => i % 13 !== 0);
  const full = buildAdaptiveForecast(bars, market);
  const cutoff = 410;
  const future = (b: Bar) => b.date <= bars[cutoff].date ? b : {
    ...b, close: b.close * 2, open: b.open * 2, high: b.high * 2, low: b.low * 2, volume: b.volume * 10,
  };
  const modified = buildAdaptiveForecast(bars.map(future), market.map(future));
  for (const [j, h] of full.horizons.entries()) {
    const unchanged = (points: typeof h.history) => points.filter((p) => p.targetIndex <= cutoff);
    assert.deepEqual(unchanged(h.history), unchanged(modified.horizons[j].history));
    for (const point of [h.history[21], h.history.at(-1)!]) {
      const prefix = buildAdaptiveForecast(bars.slice(0, point.originIndex + 1), market.filter((m) => m.date <= point.originDate));
      assert.equal(point.upProbability, prefix.horizons[j].upProbability);
    }
  }
  const unavailable = market.map((bar) => ({ ...bar, close: NaN }));
  assert.deepEqual(buildAdaptiveForecast(bars, unavailable), buildAdaptiveForecast(bars));
});

test("aligned benchmark features can learn a delayed signal, without treating index order as the stock calendar", () => {
  const bars = fixture(510);
  const market = fixture(510);
  // Test-only construction: each synthetic stock move follows yesterday's benchmark sign.
  let price = 100;
  for (let i = 0; i < bars.length; i++) {
    const open = price;
    price *= i > 1 && market[i - 1].close > market[i - 2].close ? 1.01 : 0.99;
    Object.assign(bars[i], { open, close: price, high: Math.max(price, open), low: Math.min(price, open) });
  }
  const aligned = buildAdaptiveForecast(bars, market).horizons[0];
  const noIndex = buildAdaptiveForecast(bars).horizons[0];
  assert.ok(aligned.history.some((p, i) => p.upProbability !== noIndex.history[i].upProbability));
  assert.ok(aligned.metrics.brierScore! < noIndex.metrics.brierScore!);
  assert.deepEqual(aligned, buildAdaptiveForecast(bars, [...market].reverse()).horizons[0]);
});

test("adaptive direction cannot generate predictions from an insufficient or invalid series", () => {
  const invalid = fixture(400);
  invalid[90].close = NaN;
  for (const bars of [[], fixture(30), fixture(90), fixture(350, true), invalid]) {
    const report = buildAdaptiveForecast(bars, fixture(400));
    assert.equal(report.status, "insufficient");
    assert.ok(report.horizons.every((h) => h.upProbability === null && h.metrics.sampleCount === 0));
  }
});

test("event availability uses eligible calendar dates across weekends and month boundaries", () => {
  const saturday = { date: "2026-02-28", title: "first eligible on Saturday" };
  const monday = { date: "2026-03-02", title: "available on Monday" };
  const invalid = { date: "2026-02-30", title: "invalid" };
  const events = [saturday, monday, invalid];
  assert.deepEqual(activeEvents(events, "2026-02-27"), []);
  assert.deepEqual(activeEvents(events, "2026-03-02"), [saturday, monday]);
  assert.deepEqual(activeEvents(events, "2026-03-03"), [monday]);
});

test("event influence is learned only after labels mature and future releases never revise forecasts", () => {
  const bars = fixture(420);
  const events = bars.filter((_, i) => i % 6 === 0).map(({ date }, i) => ({
    date, kind: (["risk", "support", "other"] as const)[i % 3],
  }));
  const withEvents = buildAdaptiveForecast(bars, [], events);
  const noEvents = buildAdaptiveForecast(bars);
  const more = buildAdaptiveForecast(bars, [], [...events, ...events, { date: "2099-01-01", kind: "risk" }]);
  assert.deepEqual(more, withEvents);
  assert.ok(withEvents.horizons.some((h, j) => h.history.some((p, i) => p.upProbability !== noEvents.horizons[j].history[i].upProbability)));
  for (const [j, h] of withEvents.horizons.entries()) {
    const point = h.history[32];
    const prefix = bars.slice(0, point.originIndex + 1);
    const first = [{ date: prefix[prefix.length - h.horizon].date, kind: "risk" }] as const;
    const beforeMaturity = buildAdaptiveForecast(prefix, [], first);
    assert.equal(beforeMaturity.horizons[j].upProbability, noEvents.horizons[j].history[32].upProbability);
    const pastOnly = buildAdaptiveForecast(prefix, [], events.filter((e) => e.date <= point.originDate));
    assert.equal(point.upProbability, pastOnly.horizons[j].upProbability);
  }
});
