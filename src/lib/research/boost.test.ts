import assert from "node:assert/strict";
import { test } from "node:test";
import { competitionWeights, race, type Horizon } from "./boost.ts";
import { compete, type Point } from "./contest.ts";

const date = (t: number) =>
  new Date(Date.UTC(2024, 0, 1 + t + 2 * Math.floor(t / 5))).toISOString().slice(0, 10);
const close = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-12, a + " vs " + b);
const equal = [.2, .2, .2, .2, .2];
const losses = (probs: number[], up: boolean) => probs.slice(0, 5).map(p => (p - Number(up)) ** 2);
const blend = (probs: number[], weights: number[]) => weights.reduce((s, v, i) => s + v * probs[i], 0);

// The 120th outcome comes from t=119 and is first observable at t=119+h.
function fixture(h: Horizon, sessions: number, size: number) {
  const first = 119 + h;
  const last = first + sessions - 1 + h;
  const batches = Array.from({length:last+1}, (_, t) =>
    Array.from({length:size}, (_, j): Point => ({
      date: date(t), target: date(t+h), ref: date(t+h), t, symbol: "s"+j,
      board: "创业板", regime: "震荡", baseline: .55, x: [1, .4, .3, 0, -.3, .2, 0, .1],
      up: t+h > last ? null : (t + j) % 2 === 0,
    })));
  const scores = batches.flatMap((batch, t) =>
    batch.map((_, j) => t < first ? null : [.4 + j * .01, .65, .3 + t * .001]));
  const folds = [];
  for (let t = first; t <= last; t += 20) {
    const dates = t + 1 - h;
    folds.push({from:date(t), to:date(Math.min(last-1, t+19)), through:date(t), dates, n:dates*size});
    if (t + 20 >= last) break;
  }
  const dates = last + 1 - h;
  folds.push({from:date(last), to:date(last), through:date(last), dates, n:dates*size});
  return { first, last, batches, tree: {h, scores, folds} };
}

test("B1 joins all seven predictions by position and compares the same mature dates", () => {
  for (const h of [1, 3, 5] as const) {
    const { first, last, batches, tree } = fixture(h, 63, 4);
    batches[first][2].up = null;
    const r = race(batches, tree, new Map());
    assert.equal(r.all.from, date(first));
    assert.equal(r.all.to, date(last-h));
    assert.equal(r.all.dates, 63);
    assert.equal(r.all.n, 63*4-1);
    assert.equal(r.recent.from, date(first+3));
    assert.equal(r.recent.n, 60*4);
    assert.equal(r.all.models.length, 7);
    assert.ok(r.all.directionInterval);
    assert.equal(r.feedback, 0);
    const technical = compete(batches, h, null).latest;
    assert.equal(r.signals.length, 4);
    r.signals.forEach(({symbol, probs, n}, j) => {
      const {scores} = technical[j];
      assert.equal(symbol, "s"+j);
      assert.equal(n, j === 2 ? 62 : 63);
      assert.deepEqual(probs.slice(0, 5), [scores[1], scores[2], ...tree.scores[last*4+j]!]);
      close(probs[5], blend(probs, r.weights));
      close(probs[6], scores[3]);
    });
  }
});

test("B1 three-day feedback changes the blend first on the target close", () => {
  const { first, last, batches, tree } = fixture(3, 4, 1);
  const probs = [.2, .25, .95, .35, .3, .41, .5];
  const calls = new Map([[date(first)+"/s0", { probs, weights:equal, target:date(first+3), up:true }]]);
  const r = race(batches, tree, new Map(), calls);
  const {history} = compete(batches, 3, null);
  const errors = [losses(probs, true)];
  let brier = (1-probs[5]) ** 2;
  for (let t = first+1; t <= first+3; t++) {
    const {scores, up} = history.find(row => row.t === t)!;
    const raw = [scores[1], scores[2], ...tree.scores[t]!];
    // The two overlapping issues after the first call still use equal weights.
    const w = t === first+3 ? competitionWeights([errors[0]]) : equal;
    brier += (Number(up) - blend(raw, w)) ** 2;
    errors.push(losses(raw, up!));
  }
  close(r.all.models[5].brier, brier/4);
  assert.deepEqual(r.weights, competitionWeights(errors));
  assert.equal(r.feedback, 1);
  // Even if a caller passes future labels, they must not affect the last issue.
  for (const batch of batches.slice(last-2)) batch[0].up = true;
  assert.deepEqual(race(batches, tree, new Map(), calls), r);
});

test("B1 uses original probabilities and settlement, skipping absent or misaligned outcomes", () => {
  const { first, last, batches, tree } = fixture(3, 1, 4);
  const weights = [0, 0, 1, 0, 0];
  const probs = [.5, .48, .15, .52, .1, .15, .6];
  const call = { probs, weights };
  const calls = new Map<string, typeof call & {up?: boolean; target?: string}>([
    [date(first)+"/s0", call],
    [date(first)+"/s1", {...call, target:date(last-1), up:true}],
    [date(first)+"/s2", {...call, target:date(last), up:false}],
  ]);
  assert.equal(batches[first][2].up, true);
  batches[first][3].up = null;
  const r = race(batches, tree, new Map(), calls);
  assert.equal(r.feedback, 1);
  assert.equal(r.all.n, 1);
  assert.deepEqual(r.signals.map(s => s.n), [0, 0, 1, 0]);
  assert.deepEqual(r.signals[2].hits, [0, 1, 1, 0, 1, 1, 0]);
  assert.deepEqual(r.weights, competitionWeights([losses(probs, false)]));
  close(r.all.models[5].brier, .15 ** 2);
  calls.set(date(last)+"/s0", call);
  const replay = race(batches, tree, new Map(), calls);
  assert.deepEqual(replay.weights, weights);
  assert.deepEqual(replay.signals[0].probs, probs);
  assert.equal(replay.signals[1].probs[5], replay.signals[1].probs[2]);
  assert.deepEqual(replay.all, r.all);
});

test("B1 rejects invalid probabilities, mismatched folds and future training cutoffs", () => {
  const { batches, tree, first } = fixture(3, 3, 1);
  const run = () => race(batches, tree, new Map());
  const fold = tree.folds[0];
  fold.through = "";
  assert.throws(run, /日期/);
  fold.through = date(first+1);
  assert.throws(run, /日期/);
  fold.through = fold.from;
  fold.n = NaN;
  assert.throws(run, /日期/);
  fold.n = 120;
  fold.dates = 119;
  assert.throws(run, /日期/);
  fold.dates = 120;
  fold.to = tree.folds[1].from;
  assert.throws(run, /日期/);
  fold.to = batches.at(-2)![0].date;
  tree.scores.push(null);
  assert.throws(run, /行数/);
  tree.scores.pop();
  for (const bad of [null, [], [.2, .3], [.2, 1.01, .4], [NaN, .4, .6]]) {
    tree.scores[first] = bad;
    assert.throws(run, /概率/);
  }
  tree.scores[first] = [.3, .4, .5];
  tree.scores[first-1] = [.3, .4, .5];
  assert.throws(run, /概率/);
});

test("B1 averages errors by settled day even with uneven coverage", () => {
  const { first, batches, tree } = fixture(1, 3, 4);
  const up = [.5, .51, .52, .53, .54, .52, .5];
  const down = [.49, .48, .47, .46, .45, .47, .45];
  const calls = new Map();
  for (let t = first; t < first + 3; t++) {
    for (const row of batches[t]) {
      row.up = null;
      if (t === first || (t === first+2 && row.symbol === "s0")) {
        calls.set(row.date+"/"+row.symbol, {
          probs: t === first ? up : down, weights: equal, target: row.target, up: t === first,
        });
      }
    }
  }
  const r = race(batches, tree, new Map(), calls);
  assert.equal(r.feedback, 5);
  assert.equal(r.all.n, 5);
  assert.deepEqual(r.weights, competitionWeights([losses(up, true), losses(down, false)]));
});

test("B1 pauses after 40 settled dates and restores a recovered model within the 60-date window", () => {
  assert.deepEqual(competitionWeights([]), equal);
  const loss = [.25, .252, .254, .25, .26];
  const history = Array.from({length:39}, () => loss);
  assert.ok(competitionWeights(history).every(w => w > 0));
  history.push(loss);
  const w = competitionWeights(history);
  assert.ok(w[0] > w[1] && w[1] > 0);
  assert.equal(w[0], w[3]);
  assert.equal(w[2], 0);
  assert.equal(w[4], 0);
  close(w.reduce((a, b) => a+b), 1);
  const improved = Array.from({length:60}, () => [.25, .252, .249, .25, .26]);
  const next = competitionWeights([...history, ...improved]);
  assert.deepEqual(next, competitionWeights(improved));
  assert.ok(next[2] > next[0]);
  assert.equal(next[4], 0);
});
