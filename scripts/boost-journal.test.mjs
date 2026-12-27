import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadBoostCalls, recordBoost } from "./boost-journal.mjs";

const dates = ["2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"];
const main = "sh600519", other = "sz300750";
const weights = [0.2, 0, 0, 0.4, 0.4];
const probs = [0.5, 0.43, 0.68, 0.44, 0.62, 0.524, 0.28];
const hits = [1, 0, 1, 0, 1, 1, 0];
const pending = { n: 0, hits: Array(7).fill(0) };
const period = (h, start = 0) => ({
  h, date: dates[start], ref: dates[start + h], weights,
  signals: [main, other].map(symbol => ({ symbol, probs, features: "must not be saved" })),
});
const periods = [1, 3, 5].map(h => period(h));
const afterClose = dates[0] + "T17:15";
const monday = dates[1] + "T17:15";
const quotes = (index = 0, sequence = dates.slice(0, index + 1)) =>
  Object.fromEntries(["sh000300", main, other].map(symbol => [symbol, {
    asOf: sequence.at(-1), source: "日线", stale: false,
    bars: sequence.map((date, i) => ({ date, close: 100 + i, volume: 35 })),
  }]));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "boost-journal-"));
  t.after(() => rmSync(root, { recursive: true }));
  const dir = join(root, "boost-journal");
  const run = (stamp, input = [], days = quotes()) =>
    recordBoost(root, input, days, new Date(stamp + ":00+08:00"));
  return { root, run, dir, calls: () => loadBoostCalls(root) };
}

test("B4 locks its first threshold, selected set and weights separately from B1, then settles once", t => {
  const { root, run } = fixture(t);
  const initial = {
    ...period(1), key: "range", threshold: .55,
    signals: [main, other].map((symbol, i) => ({
      symbol, probs: Array(7).fill(i ? .5 : .55), control: .53, selected: !i,
    })),
  };
  const save = (input, stamp = afterClose, data = quotes()) =>
    recordBoost(root, input, data, new Date(stamp + ":00+08:00"), "B4")[1];
  for (const damage of [
    p => p.threshold = .54, p => p.key = "invalid", p => p.signals[1].selected = true,
    p => p.signals[0].probs[0] = .4, p => delete p.signals[0].control,
  ]) {
    const bad = structuredClone(initial);
    damage(bad);
    assert.throws(() => save([bad]), /预测数据/);
  }
  run(afterClose, periods);
  const pending = save([initial]);
  assert.equal(pending.issued, 2);
  assert.equal(pending.selected, 1);
  assert.equal(pending.checked, 0);
  const revised = { ...initial, key: "bull", threshold: null,
    signals: initial.signals.map(s => ({ ...s, selected: false })) };
  assert.deepEqual(save([revised]), pending);
  const actual = save([], monday, quotes(1));
  assert.equal(actual.n, 2);
  assert.equal(actual.checked, 1);
  assert.equal(actual.rises, 1);
  const next = quotes(1);
  next[main].bars[1].close = 90;
  assert.deepEqual(save([], monday, next), actual);
  const id = dates[0] + "/" + main;
  assert.deepEqual(loadBoostCalls(root, "B4").get(1).get(id), { key: "range", threshold: .55,
    selected: true, probs: Array(7).fill(.55), control: .53, weights, target: dates[1], up: true });
  assert.deepEqual(loadBoostCalls(root).get(1).get(id), { probs, weights });
});

test("B1 retains the first call per stock and horizon, including paused candidates", t => {
  const { root, run, dir, calls } = fixture(t);
  assert.deepEqual([...calls().keys()], [1, 3, 5]);
  assert.equal(calls().get(1).size, 0);
  const first = run(afterClose, periods);
  assert.deepEqual(readdirSync(root), ["boost-journal"]);
  assert.equal(readdirSync(dir).length, 3);
  const file = join(dir, dates[0] + "-1.json");
  const saved = readFileSync(file, "utf8");
  assert.deepEqual(JSON.parse(saved).signals[0], { symbol: main, source: "日线", probs });
  for (const [h, map] of calls()) {
    assert.equal(map.size, 2);
    assert.deepEqual(map.get(dates[0] + "/" + main), { probs, weights });
    assert.deepEqual(first[h], { ...pending, issued: 2, dates: 0, bySymbol: { [main]: pending, [other]: pending } });
  }
  const revised = structuredClone(periods);
  revised[0].weights.reverse();
  revised[0].signals[0].probs.fill(0.3);
  assert.deepEqual(run(dates[1] + "T08:59", revised), first);
  assert.equal(readFileSync(file, "utf8"), saved);
  assert.deepEqual(calls().get(1).get(dates[0] + "/" + main), { probs, weights });
});

test("B1 refuses retrospective, future, stale and missing-volume inputs", t => {
  const { run, dir } = fixture(t);
  for (const stamp of ["2026-12-18T17:14", "2026-12-21T09:00", "2026-12-17T17:30"]) run(stamp, periods);
  run(afterClose, periods, quotes(1));
  const stale = quotes();
  stale.sh000300.stale = true;
  run(afterClose, periods, stale);
  stale.sh000300.stale = false;
  stale[main].stale = true;
  stale[other].bars[0].volume = 0;
  run(afterClose, periods, stale);
  assert.deepEqual(readdirSync(dir), []);
  stale[main].stale = false;
  const summary = run(dates[1] + "T08:59", periods, stale);
  assert.equal(summary[1].issued, 1);
  assert.deepEqual(summary[1].bySymbol, { [main]: pending });
});

test("B1 uses aligned prices, counts flat as non-up, and keeps outcomes across revisions", t => {
  const { run, dir, calls } = fixture(t);
  const initial = run(afterClose, periods);
  const next = quotes(1);
  next[main].bars[0].close = 50;
  next[main].bars[1].close = 55;
  next[other].bars[1].close = 100;
  assert.deepEqual(run("2026-12-21T17:14", [], next), initial);
  const summary = run(monday, [], next);
  assert.deepEqual(summary[1], {
    issued: 2, dates: 1, n: 2, hits: Array(7).fill(1),
    bySymbol: { [main]: { n: 1, hits }, [other]: { n: 1, hits: hits.map(x => 1 - x) } },
  });
  assert.deepEqual(summary[3], initial[3]);
  assert.deepEqual(summary[5], initial[5]);
  const file = join(dir, dates[0] + "-1.outcomes.json");
  const raw = readFileSync(file, "utf8");
  assert.equal(JSON.parse(raw)[main].price.actualReturn, 55 / 50 - 1);
  next[main].bars[1].close = 10;
  assert.deepEqual(run(monday, [], next), summary);
  assert.equal(readFileSync(file, "utf8"), raw);
  const map = calls().get(1);
  assert.deepEqual(map.get(dates[0] + "/" + main), { probs, weights, up: true, target: dates[1] });
  assert.deepEqual(map.get(dates[0] + "/" + other), { probs, weights, up: false, target: dates[1] });
  assert.deepEqual(calls().get(3).get(dates[0] + "/" + main), { probs, weights });
  const updated = run(monday, [period(1, 1)], quotes(1));
  assert.equal(updated[1].issued, 4);
  assert.equal(updated[1].dates, 1);
  const later = run(dates[5] + "T17:30", [], quotes(5));
  assert.equal(later[1].dates, 2);
  assert.equal(later[1].n, 4);
  assert.equal(later[3].n, 2);
  assert.equal(later[5].n, 2);
  assert.deepEqual(later[1].bySymbol[main], { n: 2, hits: hits.map(x => 2 * x) });
});

test("B1 settlement follows actual index sessions and skips suspended or stale stocks", t => {
  const { run, calls } = fixture(t);
  run(afterClose, periods);
  const shifted = quotes(0, [dates[0], ...dates.slice(2)]);
  shifted[main].bars.splice(2, 1);
  shifted[other].stale = true;
  const summary = run(dates[5] + "T17:30", [], shifted);
  assert.equal(summary[1].n, 1);
  assert.equal(summary[3].n, 0);
  assert.equal(summary[5].n, 0);
  assert.equal(calls().get(1).get(dates[0] + "/" + main).target, dates[2]);
  shifted[other].stale = false;
  const revised = run(dates[5] + "T17:31", [], shifted);
  assert.equal(revised[1].n, 2);
  assert.equal(revised[3].n, 1);
  assert.equal(revised[5].n, 0);
});

test("B1 rejects malformed probabilities, weights, duplicate stocks and corrupted archives", t => {
  const { run, dir, root, calls } = fixture(t);
  assert.throws(() => recordBoost(root, [], {}, new Date(NaN)), /时钟/);
  for (const damage of [
    p => p.weights.pop(), p => p.weights.fill(0), p => p.weights.fill(Infinity),
    p => p.signals[0].probs.pop(), p => p.signals[0].probs.fill(NaN),
    p => p.signals[0].probs.fill(1.1), p => p.signals.push(p.signals[0]),
  ]) {
    const broken = structuredClone(periods);
    damage(broken[2]);
    assert.throws(() => run(afterClose, broken), /预测数据/);
  }
  assert.throws(() => run(afterClose, [period(1), period(1)]), /周期重复/);
  assert.deepEqual(readdirSync(dir), []);
  run(afterClose, periods);
  const outcome = join(dir, dates[0] + "-1.outcomes.json");
  writeFileSync(outcome, JSON.stringify({ [main]: { price: { actualReturn: 1 } } }));
  assert.throws(calls, /结算/);
  const file = join(dir, dates[0] + "-1.json");
  writeFileSync(file, "{}");
  assert.throws(calls, /首发/);
  assert.throws(() => run(afterClose, periods), /首发/);
  assert.equal(readFileSync(file, "utf8"), "{}");
});
