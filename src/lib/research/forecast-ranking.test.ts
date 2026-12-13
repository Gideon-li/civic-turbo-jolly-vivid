import { test } from "node:test";
import assert from "node:assert/strict";
import { buildForecast } from "./forecast.ts";
import type { ForecastHorizon, ForecastReport, ValidationPoint } from "./forecast.ts";
import type { Bar } from "./types.ts";
import { parseForecastRankingRequest, RANKING_SAMPLE_COUNT, selectForecastRanking, summarizeForecast } from "./forecast-ranking.ts";
import type { ForecastRankingResult, ForecastRankingSuccess } from "./forecast-ranking.ts";

const source = { asOf: "2026-10-09", source: "test input only", fetchedAt: "2026-10-10T00:00:00Z", stale: false, warnings: [] };
const dateAt = (index: number) => new Date(Date.UTC(2023, 0, 1 + index)).toISOString().slice(0, 10);

function history(horizon: ForecastHorizon, count: number): ValidationPoint[] {
  const actual = [0.02, -0.02, 0, 0.02, -0.02, 0.02];
  const probability = [0.8, 0.2, 0.4, 0.2, 0.7, 0.6];
  return Array.from({ length: count }, (_, i) => ({
    originDate: dateAt(i * horizon), targetDate: dateAt((i + 1) * horizon),
    originIndex: i * horizon, targetIndex: (i + 1) * horizon,
    trainedThroughIndex: i * horizon, trainingSamples: 100,
    expectedReturn: 0.005, actualReturn: actual[i % actual.length],
    lowerReturn: -0.01, upperReturn: 0.01, upProbability: probability[i % probability.length],
    majorityUp: i % 2 === 0, weights: [],
  }));
}

function report(count = 80): ForecastReport {
  return {
    version: "test", asOf: source.asOf, status: "ready", observations: 640, warnings: [],
    horizons: ([1, 3, 5] as const).map((horizon) => ({
      horizon, label: String(horizon), status: "ready", asOf: source.asOf,
      basePrice: 100, expectedReturn: 0.012, lowerReturn: -0.04, upperReturn: 0.06,
      upProbability: 0.58, weights: [], trainingSamples: 252, history: history(horizon, count),
      // Deliberately incorrect full-history metrics prove they are not copied to ranking.
      metrics: { sampleCount: 999, startDate: null, endDate: null, directionAccuracy: 0.99,
        alwaysUpAccuracy: 0.99, majorityBaselineAccuracy: 0.99, brierScore: 0,
        intervalCoverage: 1, meanAbsoluteError: 0, accuracyLow: 0.99, accuracyHigh: 1 },
    })),
  };
}

function entry(symbol = "sh600001", count = 80): ForecastRankingSuccess {
  return summarizeForecast(symbol, report(count), source);
}

test("ranking recomputes every metric on the same last 60 non-overlapping points", () => {
  const input = report(80);
  const summary = summarizeForecast("sh600001", input, source);
  for (let i = 0; i < summary.horizons.length; i++) {
    const h = summary.horizons[i];
    const points = input.horizons[i].history.slice(-RANKING_SAMPLE_COUNT);
    points.forEach((point, j) => { if (j) assert.ok(points[j - 1].targetIndex <= point.originIndex); });
    const accuracy = points.filter((p) => (p.upProbability >= 0.5) === (p.actualReturn > 0)).length / 60;
    const baseline = points.filter((p) => p.majorityUp === (p.actualReturn > 0)).length / 60;
    assert.equal(h.metrics.sampleCount, 60);
    assert.equal(h.metrics.directionAccuracy, accuracy);
    assert.equal(h.metrics.alwaysUpAccuracy, points.filter((p) => p.actualReturn > 0).length / 60);
    assert.equal(h.metrics.majorityBaselineAccuracy, baseline);
    assert.equal(h.metrics.accuracyLift, (Math.round(accuracy * 60) - Math.round(baseline * 60)) / 60);
    assert.equal(h.metrics.brierScore, points.reduce((s, p) => s + (p.upProbability - Number(p.actualReturn > 0)) ** 2, 0) / 60);
    assert.equal(h.metrics.meanAbsoluteError, points.reduce((s, p) => s + Math.abs(p.actualReturn - p.expectedReturn), 0) / 60);
    assert.equal(h.metrics.intervalCoverage, points.filter((p) => p.actualReturn >= p.lowerReturn && p.actualReturn <= p.upperReturn).length / 60);
    assert.equal(h.metrics.startDate, points[0].originDate);
    assert.equal(h.metrics.endDate, points.at(-1)!.targetDate);
    assert.ok(Math.abs(h.metrics.accuracyLow! - 0.540568664521196) < 1e-12);
    assert.ok(Math.abs(h.metrics.accuracyHigh! - 0.772707384764773) < 1e-12);
    assert.equal(h.expectedReturn, input.horizons[i].expectedReturn);
    assert.equal(h.upProbability, input.horizons[i].upProbability);
    assert.ok(!("history" in h));
  }
  assert.ok(!("observations" in summary));
});

test("bullish precision counts only bullish forecasts, includes 50%, treats flat as a miss and sorts absent samples last", () => {
  function withBullish(symbol: string, outcomes: number[]) {
    const input = report(61);
    for (const h of input.horizons) h.history.forEach((p, i) => {
      // First observation falls outside the ranking window.
      p.upProbability = i === 0 ? 0.9 : i <= outcomes.length ? 0.5 : 0.49;
      p.actualReturn = i === 0 ? 0.03 : outcomes[i - 1] ?? -0.01;
    });
    return summarizeForecast(symbol, input, source);
  }
  const missing = withBullish("sh600001", []);
  const zero = withBullish("sh600002", [0, -0.01]);
  const mixed = withBullish("sh600003", [0, 0.01, -0.01]);
  const { ranked, excluded } = selectForecastRanking([missing, zero, mixed], 3, "precision");
  assert.deepEqual(excluded, []);
  assert.deepEqual(ranked.map((r) => r.entry.symbol), [mixed.symbol, zero.symbol, missing.symbol]);
  assert.deepEqual(ranked.map(({ forecast: { metrics: m } }) =>
    [m.bullishHits, m.bullishCount, m.bullishPrecision]), [[1, 3, 1 / 3], [0, 2, 0], [0, 0, null]]);
  assert.equal(entry("sh600004", 0).horizons[0].metrics.bullishPrecision, null);
});

test("outcomes outside the comparison window cannot change ranking metrics", () => {
  const original = report(100);
  const modified = structuredClone(original);
  for (const horizon of modified.horizons) {
    for (const point of horizon.history.slice(0, 40)) {
      point.upProbability = 0.999;
      point.actualReturn = -0.95;
      point.majorityUp = false;
    }
  }
  assert.deepEqual(summarizeForecast("sh600001", original, source), summarizeForecast("sh600001", modified, source));
});

test("missing and short histories remain null or insufficient and are never ranked as zero", () => {
  const noHistory = entry("sh600001", 0);
  const shortHistory = entry("sh600002", 59);
  const unready = entry("sh600003");
  unready.horizons[0].status = "insufficient";
  const nonfinite = entry("sh600004");
  nonfinite.horizons[0].metrics.directionAccuracy = NaN;
  assert.equal(noHistory.horizons[0].metrics.directionAccuracy, null);
  assert.equal(noHistory.horizons[0].metrics.accuracyLow, null);
  assert.equal(noHistory.horizons[0].metrics.accuracyLift, null);
  assert.equal(shortHistory.horizons[0].metrics.sampleCount, 59);
  const selection = selectForecastRanking([noHistory, shortHistory, unready, nonfinite, entry("sh600005", 60)], 1);
  assert.deepEqual(selection.ranked.map((r) => r.entry.symbol), ["sh600005"]);
  assert.deepEqual(selection.excluded.map((r) => r.reason), ["insufficient", "insufficient", "insufficient", "insufficient"]);
});

test("failed, stale and different-date results cannot occupy a rank", () => {
  const stale = entry("sh600001");
  stale.stale = true;
  stale.asOf = "2026-10-10";
  const old = entry("sh600002");
  old.asOf = "2026-10-08";
  old.horizons.forEach((h) => { h.asOf = old.asOf; });
  const failed: ForecastRankingResult = { ok: false, symbol: "sh600003", error: "unavailable" };
  const mismatch = entry("sh600004");
  mismatch.horizons[0].asOf = "2026-10-08";
  const selection = selectForecastRanking([stale, old, failed, mismatch, entry("sh600005")], 1);
  assert.equal(selection.asOf, source.asOf);
  assert.deepEqual(selection.ranked.map((r) => r.entry.symbol), ["sh600005"]);
  assert.deepEqual(selection.excluded.map((r) => r.reason), ["stale", "different-date", "failed", "different-date"]);
  assert.equal(selectForecastRanking([stale, failed], 1).asOf, null);
  assert.equal(selectForecastRanking([stale, failed], 1).ranked.length, 0);
});

test("comparison date is resolved across the full joined result set, regardless of batch order", () => {
  const older = entry("sh600001");
  const newer = entry("sh600002");
  newer.asOf = "2026-10-10";
  newer.horizons.forEach((h) => { h.asOf = newer.asOf; });
  for (const results of [[older, newer], [newer, older]]) {
    const selection = selectForecastRanking(results, 5);
    assert.equal(selection.asOf, "2026-10-10");
    assert.deepEqual(selection.ranked.map((r) => r.entry.symbol), ["sh600002"]);
  }
});

test("sorting uses the requested historical metric, has deterministic ties, and leaves inputs intact", () => {
  const lower = entry("sh600003");
  const higher = entry("sh600002");
  const tied = entry("sh600001");
  for (const h of lower.horizons) { h.metrics.directionAccuracy = 0.5; h.metrics.accuracyLow = 0.3; h.metrics.accuracyLift = 0.2; }
  for (const stock of [higher, tied]) for (const h of stock.horizons) {
    h.metrics.directionAccuracy = 0.8; h.metrics.accuracyLow = 0.6; h.metrics.accuracyLift = -0.1;
  }
  const input = [lower, higher, tied];
  for (const mode of ["conservative", "accuracy"] as const) {
    assert.deepEqual(selectForecastRanking(input, 1, mode).ranked.map((r) => r.entry.symbol), ["sh600001", "sh600002", "sh600003"]);
  }
  assert.deepEqual(selectForecastRanking(input, 1, "lift").ranked.map((r) => r.entry.symbol), ["sh600003", "sh600001", "sh600002"]);
  assert.deepEqual(input.map((r) => r.symbol), ["sh600003", "sh600002", "sh600001"]);
});

test("default ranking orders the selected horizon by upward probability, with stable ties", () => {
  const a = entry("sh600001"), b = entry("sh600002"), c = entry("sh600003");
  const probabilities = [[0.4, 0.8, 0.6], [0.7, 0.2, 0.6], [0.7, 0.5, 0.3]];
  [a, b, c].forEach((stock, i) => stock.horizons.forEach((h, j) => { h.upProbability = probabilities[i][j]; }));
  const input = [c, a, b];
  assert.deepEqual(selectForecastRanking(input, 1).ranked.map((r) => r.entry.symbol), [b.symbol, c.symbol, a.symbol]);
  assert.deepEqual(selectForecastRanking(input, 3).ranked.map((r) => r.entry.symbol), [a.symbol, c.symbol, b.symbol]);
  assert.deepEqual(selectForecastRanking(input, 5, "probability").ranked.map((r) => r.entry.symbol), [a.symbol, b.symbol, c.symbol]);
  c.horizons[0].metrics.directionAccuracy = 0.9;
  assert.deepEqual(selectForecastRanking(input, 1).ranked.map((r) => r.entry.symbol), [c.symbol, b.symbol, a.symbol]);
  a.horizons[0].upProbability = null;
  assert.deepEqual(selectForecastRanking(input, 1).excluded.map((r) => r.entry.symbol), [a.symbol]);
  assert.deepEqual(input.map((r) => r.symbol), [c.symbol, a.symbol, b.symbol]);
});

test("equal hit-count advantages tie before direction accuracy breaks the tie", () => {
  function withHits(symbol: string, correct: number, baselineCorrect: number) {
    const input = report(60);
    for (const horizon of input.horizons) horizon.history.forEach((point, index) => {
      point.actualReturn = 0.01;
      point.upProbability = index < correct ? 0.8 : 0.2;
      point.majorityUp = index < baselineCorrect;
    });
    return summarizeForecast(symbol, input, source);
  }
  const lower = withHits("sh600001", 23, 22);
  const higher = withHits("sh600002", 34, 33);
  assert.equal(lower.horizons[0].metrics.accuracyLift, higher.horizons[0].metrics.accuracyLift);
  assert.deepEqual(selectForecastRanking([lower, higher], 5, "lift").ranked.map((r) => r.entry.symbol), ["sh600002", "sh600001"]);
});

test("actual model reports have enough independent validation points for all three horizons", () => {
  const bars: Bar[] = [];
  let price = 100;
  for (let i = 0; i < 640; i++) {
    const open = price;
    price *= 1 + Math.sin(i / 4) * 0.01 + Math.cos(i / 13) * 0.003;
    bars.push({ date: dateAt(i), open, close: price, high: Math.max(open, price) * 1.001, low: Math.min(open, price) * 0.999, volume: 1000 });
  }
  const modelReport = buildForecast(bars);
  const summary = summarizeForecast("sh600001", modelReport, { ...source, asOf: bars.at(-1)!.date });
  for (const horizon of [1, 3, 5] as const) {
    const selection = selectForecastRanking([summary], horizon);
    assert.equal(selection.ranked.length, 1);
    const forecast = selection.ranked[0].forecast;
    const points = modelReport.horizons.find((h) => h.horizon === horizon)!.history.slice(-60);
    assert.equal(forecast.metrics.sampleCount, 60);
    assert.equal(forecast.metrics.startDate, points[0].originDate);
    assert.equal(forecast.metrics.endDate, points.at(-1)!.targetDate);
    assert.equal(forecast.metrics.directionAccuracy, points.filter((p) => (p.upProbability >= 0.5) === (p.actualReturn > 0)).length / 60);
  }
});

test("batch validation accepts only one to six unique explicitly allowed symbols", () => {
  const allowed = Array.from({ length: 7 }, (_, i) => `sh60000${i}`);
  assert.deepEqual(parseForecastRankingRequest({ symbols: allowed.slice(0, 6) }, allowed), { symbols: allowed.slice(0, 6) });
  for (const input of [null, {}, { symbols: "sh600000" }, { symbols: [] }, { symbols: allowed },
    { symbols: [allowed[0], allowed[0]] }, { symbols: ["sh999999"] }, { symbols: [null] }, { symbols: ["../../secret"] }]) {
    assert.throws(() => parseForecastRankingRequest(input, allowed));
  }
});
