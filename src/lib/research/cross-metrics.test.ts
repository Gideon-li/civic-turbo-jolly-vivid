import assert from "node:assert/strict";
import test from "node:test";
import { crossMetrics, orderedPicks, ranks, type PickRow } from "./cross-metrics.ts";

const date = (i: number) => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10);
const near = (actual: number | null, expected: number) =>
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-12, actual + " vs " + expected);
function session(i = 0, size = 20): PickRow[] {
  return Array.from({ length: size }, (_, j) => {
    const p = (j + 1) / (size + 1);
    return {
      symbol: "sh" + (600000 + j), date: date(i), target: date(i + 3),
      probs: [p, 1 - p, .5, p, p, p, p], original: 1 - p, momentum: j / 10 - .2,
      excess: (j + .5 - size / 2) / 100,
    };
  });
}

test("C1 ascending midranks preserve original positions and repeated values", () => {
  const values = [6, 2, 6, 10, -3, 6];
  assert.deepEqual(ranks(values), [4, 2, 4, 6, 1, 4]);
  assert.deepEqual(values, [6, 2, 6, 10, -3, 6]);
  assert.deepEqual(ranks([6, 2, 6]), [2.5, 1, 2.5]);
  assert.deepEqual(ranks([]), []);
  assert.deepEqual(ranks([0, -0, 0]), [2, 2, 2]);
  assert.throws(() => ranks([NaN]));
  assert.throws(() => ranks([1, Infinity]));
});

test("C1 rates and squared errors use strict outperformance, with 50% as the probability threshold", () => {
  const day = session(0, 3);
  day[1].probs[0] = .5;
  const { models, n, dates, baseRate, baseMean } = crossMetrics([day]);
  assert.equal(n, 3);
  assert.equal(dates, 1);
  assert.equal(baseRate, 1 / 3);
  assert.equal(baseMean, 0);
  assert.equal(models[0].accuracy, 2 / 3);
  near(models[0].brier, (.25 ** 2 + .5 ** 2 + .25 ** 2) / 3);
  assert.equal(models[0].topRate, null);
  assert.equal(models[0].topTies, 0);
  for (const i of [7, 8]) {
    assert.equal(models[i].accuracy, null);
    assert.equal(models[i].brier, null);
  }
  near(models[7].ic, -1);
  near(models[8].ic, 1);
});

test("C1 top ten membership is frozen before checking returns, with no replacements", () => {
  const day = session();
  day[19].excess = null;
  day[9].probs[0] = day[10].probs[0]; // A boundary tie selects the smaller symbol.
  day.reverse();
  const ranked = orderedPicks(day, 0);
  assert.equal(ranked.length, 20);
  assert.equal(ranked[9].symbol, "sh600009");
  assert.equal(ranked[10].symbol, "sh600010");
  assert.equal(day[9].symbol, "sh600010");
  const result = crossMetrics([day]);
  const m = result.models[0];
  assert.equal(m.topDates, 1);
  assert.equal(m.topN, 9);
  assert.equal(m.topHits, 8);
  near(m.topRate, 8 / 9);
  near(m.topMean, (.4 - .005) / 9);
  assert.equal(result.models[6].topN, 9);
  assert.equal(result.models[6].topRate, 1);
  assert.equal(result.models[7].topN, 10);
  assert.equal(result.models[7].topRate, 0);
  assert.equal(result.pairs.find(p => p.i === 0 && p.j === 6)?.overlap, .9);
});

test("C1 IC re-ranks observed stocks only, pair correlations use all scores, and dates are equally weighted", () => {
  const day = session(0, 4);
  day[1].excess = null;
  day[0].probs[0] = day[2].probs[0];
  // Observed midranks [1.5,1.5,3] vs [1,2,3]. The pair comparison instead
  // uses the full ranks [2.5,1,2.5,4] vs [1,2,3,4].
  const single = crossMetrics([day]);
  near(single.models[0].ic, Math.sqrt(.75));
  near(single.pairs.find(p => p.i === 0 && p.j === 6)!.corr, 3 / Math.sqrt(22.5));
  const second = session(1, 20);
  for (const row of second) row.excess = -row.excess!;
  const flat = session(2);
  for (const row of flat) row.excess = .05;
  const result = crossMetrics([day, second, flat]);
  assert.equal(result.models[0].icDays, 2);
  near(result.models[0].ic, (Math.sqrt(.75) - 1) / 2);
  near(result.models[6].ic, 0);
  near(result.pairs.find(p => p.i === 0 && p.j === 6)!.corr, (3 / Math.sqrt(22.5) + 2) / 3);
  assert.equal(result.models[2].icDays, 0);
  assert.equal(result.models[2].topDates, 0);
  assert.equal(result.models[2].topTies, 2);
  assert.equal(result.models[2].topRate, null);
  assert.deepEqual(orderedPicks(day, 0), []);
  assert.deepEqual(orderedPicks(second, 2), []);
  assert.ok(result.pairs.filter(p => p.i === 2 || p.j === 2).every(p => p.corr === null && p.overlap === null));
});

test("C1 empty and entirely unverified histories distinguish unavailable results from zero", () => {
  const empty = crossMetrics([[]]);
  assert.deepEqual(empty, crossMetrics([]));
  assert.equal(empty.models.length, 9);
  assert.equal(empty.pairs.length, 36);
  assert.equal(empty.dates, 0);
  assert.equal(empty.n, 0);
  assert.equal(empty.baseMean, null);
  assert.equal(empty.baseRate, null);
  assert.ok(empty.pairs.every(p => p.corr === null && p.overlap === null));
  for (const m of empty.models) assert.deepEqual(m, {
    topN: 0, topHits: 0, topDates: 0, topTies: 0, icDays: 0, pairedDates: 0,
    topMean: null, topRate: null, accuracy: null, brier: null, ic: null, interval: null,
  });
  const noResults = crossMetrics([session().map(row => ({ ...row, excess: null }))]);
  assert.equal(noResults.dates, 1);
  assert.equal(noResults.n, 0);
  assert.equal(noResults.models[6].topDates, 1);
  assert.equal(noResults.models[6].topN, 0);
  assert.equal(noResults.models[6].topRate, null);
  assert.equal(noResults.models[6].ic, null);
  const pair = noResults.pairs.find(p => p.i === 6 && p.j === 7)!;
  assert.equal(pair.overlap, 0);
  near(pair.corr, -1);
});

test("C1 paired intervals compare top ten against B1 only on dates observable in both baskets", () => {
  const days = Array.from({ length: 60 }, (_, i) => session(i));
  for (const [i, rows] of days.entries()) {
    if (i % 3 === 0) for (const row of rows) row.original = .4;
    if (i % 3 === 1) for (const row of rows.slice(10)) row.excess = null;
  }
  const result = crossMetrics(days);
  assert.equal(result.models[6].topDates, 60);
  assert.equal(result.models[6].topN, 400);
  assert.equal(result.models[7].topDates, 40);
  assert.equal(result.models[7].topTies, 20);
  assert.equal(result.models[6].pairedDates, 20);
  assert.deepEqual(result.models[6].interval, { low: 1, high: 1 });
  assert.equal(result.models[7].interval, null);
  assert.equal(crossMetrics(days.slice(0, 59)).models[6].interval, null);
  for (const row of days.at(-1)!) row.original = .4;
  assert.equal(crossMetrics(days).models[6].interval, null);
});

test("C1 rejects duplicate or misaligned rows, invalid probabilities, non-finite scores and invalid model IDs", () => {
  const day = session();
  assert.throws(() => crossMetrics([day, day]));
  assert.throws(() => crossMetrics([session(1), session(0)]));
  assert.throws(() => crossMetrics([[day[0], day[0]]]));
  assert.throws(() => crossMetrics([[day[0], session(1)[1]]]));
  assert.throws(() => crossMetrics([[{ ...day[0], target: date(0) }]]));
  assert.throws(() => crossMetrics([[day[0], { ...day[1], target: date(4) }]]));
  for (const fields of [
    { symbol: "" }, { probs: [.7] }, { probs: Array(7).fill(1.2) }, { probs: new Array<number>(7) },
    { probs: Array(7).fill(NaN) }, { original: Infinity }, { momentum: NaN }, { excess: Infinity },
  ]) assert.throws(() => crossMetrics([[{ ...day[0], ...fields }]]));
  for (const i of [-1, .1, 9]) assert.throws(() => orderedPicks(day, i));
  day[0].momentum = Infinity;
  assert.throws(() => orderedPicks(day, 8));
});
