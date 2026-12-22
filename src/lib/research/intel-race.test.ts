import assert from "node:assert/strict";
import test from "node:test";
import { competitionWeights, race, type Horizon } from "./boost.ts";
import type { Point } from "./contest.ts";

const day = (i: number) => new Date(Date.UTC(2025, 0, 6 + i + 2 * Math.floor(i / 5))).toISOString().slice(0, 10);
const key = (p: Point) => p.date + "/" + p.symbol;
const near = (got: number | null | undefined, want: number) =>
  assert.ok(got != null && Math.abs(got - want) < 1e-12, String(got) + " expected " + want);
const mix = (p: number[], w: number[]) => w.reduce((v, x, i) => v + x * p[i], 0);

// Every worker sees exactly the same calendar, symbols, missing row positions
// and refit dates. Distinct variant values make a column swap observable.
function fixture(h: Horizon = 3, n = 4) {
  const first = 119 + h, last = first + n - 1 + h;
  const batches = Array.from({ length: last + 1 }, (_, t) =>
    ["sh600519", "sz000858"].map((symbol, i): Point => ({
      t, symbol, date: day(t), target: day(t + h), ref: day(t + h), regime: "震荡",
      board: i ? "深市主板" : "沪市主板", baseline: .46, x: [1, 0, .1, .2, .1, 0, .3, .2],
      up: t + h > last ? null : Boolean(i),
    })));
  const folds: Parameters<typeof race>[1]["folds"] = [];
  for (let t = first; t <= last; t = Math.min(last, t + 20)) {
    const dates = t - h + 1;
    folds.push({ from: day(t), to: day(t === last ? last : Math.min(t + 19, last - 1)),
      through: day(t), dates, n: dates * 2 });
    if (t === last) break;
  }
  const scores = batches.flatMap((batch, t) => batch.map((_, i) => t < first ? null :
    i ? [.3, .6, .9] : [.8, .3, .1]));
  const variants = [.15, .24, .32, .56, .68].map(v => ({
    h, folds: structuredClone(folds),
    scores: scores.map((row, i) => row ? v + (i % 2) * .08 + (i % 9) * .001 : null),
  }));
  const tree = { h, scores, folds }, baseline = new Map<string, number>();
  const b1 = race(batches, tree, new Map(), undefined, undefined, baseline);
  return { first, last, batches, variants, tree, b1, intel: { variants, baseline } };
}

test("B2 keeps factor order, compares with the same B1 calls and separately measures the equal-tree control", () => {
  for (const h of [1, 3, 5] as const) {
    const { batches, tree, first, last, variants, b1, intel } = fixture(h, 63);
    batches[first][1].up = null;
    const r = race(batches, tree, new Map(), undefined, intel);
    assert.equal(b1.all.matched, null);
    assert.equal(r.all.n, 125);
    assert.equal(r.all.matched?.n, 125);
    assert.equal(r.recent.matched?.n, 120);
    near(r.all.matched?.accuracy, 1);
    near(r.all.matched?.brier, .16);
    near(r.recent.matched?.brier, .16);
    // Every control direction is correct and each factor always predicts
    // one direction, giving -50 percentage points on the balanced window.
    for (const interval of r.recent.matched!.intervals) {
      near(interval?.low, -.5);
      near(interval?.high, -.5);
    }
    r.signals.forEach((s, i) => {
      assert.deepEqual(s.probs.slice(0, 5), variants.map(v => v.scores[2 * last + i]));
      near(s.probs[5], mix(s.probs, r.weights));
      near(s.probs[6], b1.signals[i].probs[5]);
      near(s.control, i ? .6 : .4);
      assert.equal("control" in b1.signals[i], false);
    });
    assert.deepEqual(r, race(batches, tree, new Map(), undefined, structuredClone(intel)));
  }
});

test("B2 feedback waits for the three-day close and never uses pending labels", () => {
  const { first, batches, tree, variants, intel } = fixture();
  const r = race(batches, tree, new Map(), undefined, intel);
  const errors: number[][] = [];
  let loss = 0;
  for (let t = first; t < first + 4; t++) {
    const w = t === first + 3 ? competitionWeights([errors[0]]) : [.2, .2, .2, .2, .2];
    const p0 = variants.map(v => v.scores[2 * t]!);
    const p1 = variants.map(v => v.scores[2 * t + 1]!);
    loss += mix(p0, w) ** 2 + (1 - mix(p1, w)) ** 2;
    errors.push(p0.map((p, i) => (p ** 2 + (1 - p1[i]) ** 2) / 2));
  }
  near(r.all.models[5].brier, loss / 8);
  assert.deepEqual(r.weights, competitionWeights(errors));
  for (const row of batches.slice(-3).flat()) row.up = true;
  assert.deepEqual(r, race(batches, tree, new Map(), undefined, intel));
});

test("B2 first calls override rebuilt scores and missing settlements stay out of all comparisons", () => {
  const { first, last, batches, tree, intel } = fixture(3, 1);
  const weights = [0, 0, 0, 1, 0], probs = [.6, .2, .7, .75, .1, .75, .2];
  const issued = { weights, probs, control: .85 };
  const calls = new Map<string, typeof issued & { target?: string; up?: boolean }>([
    [key(batches[first][0]), { ...issued, target: day(last), up: true }],
    [key(batches[first][1]), issued],
    [key(batches[last][1]), issued],
  ]);
  const r = race(batches, tree, new Map(), calls, intel);
  assert.equal(r.feedback, 1);
  assert.equal(r.all.n, 1);
  assert.equal(r.all.matched?.n, 1);
  near(r.all.matched?.brier, (1 - issued.control) ** 2);
  assert.equal(r.all.matched?.accuracy, 1);
  assert.equal(r.signals[1].control, issued.control);
  near(r.signals[0].control, .4);
  assert.equal(r.all.models[5].accuracy, 1);
  assert.equal(r.all.models[6].accuracy, 0);
  assert.deepEqual(r.weights, weights);
  assert.deepEqual(r.signals[1].probs, probs);
  assert.equal(r.signals[0].probs[5], r.signals[0].probs[3]);
});

test("B2 rejects shifted periods, unequal folds, missing baselines and malformed worker outputs", () => {
  const { batches, tree, first, intel } = fixture();
  const invalid = (mutate: (input: typeof intel) => void) => {
    const input = structuredClone(intel);
    mutate(input);
    assert.throws(() => race(batches, tree, new Map(), undefined, input));
  };
  invalid(v => v.variants.pop());
  invalid(v => { v.variants[2].h = 1; });
  invalid(v => { v.variants[2].folds[0].through = day(first + 1); });
  invalid(v => { v.variants[1].folds[0].n--; });
  invalid(v => v.variants[3].scores.pop());
  invalid(v => { v.variants[1].scores[first * 2 - 1] = .2; });
  invalid(v => v.baseline.delete(key(batches[first][0])));
  for (const value of [null, NaN, -.01, 1.01]) invalid(v => { v.variants[0].scores[first * 2] = value; });
});
