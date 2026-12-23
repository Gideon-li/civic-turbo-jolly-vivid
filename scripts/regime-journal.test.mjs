import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadRegimeCalls, recordRegime, regimeSymbolStats } from "./regime-journal.mjs";

const dates = ["2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"];
const [date, next] = dates;
const main = "sh600519", other = "sz300750";
const afterClose = date + "T17:15";
const period = h => ({
  h, date, ref: dates[h], support: 42,
  state: { key: "policy", trend: "偏强", month: .03, breadth: .6, policies: 8,
    policyThreshold: 5, rotation: .4, leaders: ["银行", "医药"] },
  weights: [.25, .25, .25, .25, 0, 0, 0, 0, 0, 0], pooledWeights: Array(10).fill(.1),
  signals: [
    { symbol: main, probs: [...Array(8).fill(.65), .3, .3, .65, .58, .35], selected: true, detail: "ignore" },
    { symbol: other, probs: [...Array(4).fill(.35), ...Array(6).fill(.7), .35, .56, .65], selected: false },
  ],
});
const periods = () => [1, 3, 5].map(period);
const quotes = (sequence = [date]) => Object.fromEntries(["sh000300", main, other].map(symbol => [symbol, {
  source: "日线", stale: false, asOf: sequence.at(-1),
  bars: sequence.map((d, i) => ({ date: d, close: symbol === other ? 100 : 100 + i, volume: 20 })),
}]));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "regime-journal-"));
  t.after(() => rmSync(root, { recursive: true }));
  const dir = join(root, "regime-journal");
  const run = (stamp, input = [], days = quotes()) =>
    recordRegime(root, input, days, new Date(stamp + ":00+08:00"));
  const call = (h = 1, symbol = main) => loadRegimeCalls(root).get(h).get(date + "/" + symbol);
  return { root, dir, run, call, file: join(dir, date + "-1.json") };
}

test("B3 preserves first classification, probabilities and confidence decisions across retraining", t => {
  const { root, run, call, file } = fixture(t);
  assert.equal(call(), undefined);
  const initial = run(afterClose, periods());
  assert.deepEqual(readdirSync(root), ["regime-journal"]);
  const raw = readFileSync(file, "utf8");
  const { weights, pooledWeights, state, support, signals } = period(1);
  assert.deepEqual(JSON.parse(raw).signals[0], { symbol: main, source: "日线", probs: signals[0].probs, selected: true });
  const revised = periods();
  for (const row of revised) {
    row.state.key = "range";
    row.state.leaders.reverse();
    row.support = 0;
    row.weights.reverse();
    row.pooledWeights = row.weights;
    row.signals[0].selected = false;
    row.signals[0].probs.fill(.1);
  }
  assert.deepEqual(run(next + "T08:59", revised), initial);
  assert.equal(readFileSync(file, "utf8"), raw);
  for (const h of [1, 3, 5]) {
    assert.deepEqual(initial[h], { issued: 2, n: 0, dates: 0, hits: 0, selected: 1, checked: 0, rises: 0 });
    assert.deepEqual(call(h), { probs: signals[0].probs, selected: true, weights, pooledWeights, state, support });
    assert.equal(call(h, other).selected, false);
  }
});

test("B3 never backfills a missed call or counts stale prices as fresh signals", t => {
  const { dir, run, call } = fixture(t);
  for (const stamp of [date + "T17:14", next + "T09:00", next + "T17:15"]) run(stamp, periods());
  run(afterClose, periods(), quotes([date, next]));
  const days = quotes();
  days.sh000300.stale = true;
  run(afterClose, periods(), days);
  days.sh000300.stale = false;
  days[main].stale = true;
  days[other].bars[0].volume = 0;
  run(afterClose, periods(), days);
  assert.deepEqual(readdirSync(dir), []);
  days[other].bars[0].volume = 10;
  const summary = run(afterClose, periods(), days);
  assert.equal(summary[1].issued, 1);
  assert.equal(summary[1].selected, 0);
  assert.equal(call(), undefined);
  assert.equal(run(next + "T08:59", periods())[1].issued, 1);
});

test("B3 separates selected and settled denominators, freezes actual labels and treats flat as non-up", t => {
  const { run, call } = fixture(t);
  const initial = run(afterClose, periods());
  const days = quotes(dates);
  assert.deepEqual(run(next + "T17:14", [], days), initial);
  days[main].stale = true;
  const partial = run(next + "T17:15", [], days);
  assert.deepEqual(partial[1], { issued: 2, n: 1, hits: 1, dates: 1, selected: 1, checked: 0, rises: 0 });
  assert.equal(call().up, undefined);
  assert.equal(call(1, other).up, false);
  days[main].stale = false;
  const settled = run(next + "T17:16", [], days);
  assert.deepEqual(settled[1], { issued: 2, n: 2, hits: 2, dates: 1, selected: 1, checked: 1, rises: 1 });
  assert.equal(call().up, true);
  assert.equal(call().target, next);
  assert.deepEqual(settled[3], initial[3]);
  assert.deepEqual(settled[5], initial[5]);
  days[main].bars[1].close = 50;
  days[main].bars[3].close = 95;
  days[other].bars[3].close = 110;
  const final = run(dates[5] + "T17:15", [], days);
  assert.deepEqual(final[1], settled[1]);
  assert.deepEqual(final[3], { issued: 2, n: 2, hits: 0, dates: 1, selected: 1, checked: 1, rises: 0 });
  assert.deepEqual(final[5], settled[1]);
});

test("B3 uses actual market sessions, with no substitutions during suspensions", t => {
  const { run, call } = fixture(t);
  run(afterClose, periods());
  const shifted = quotes([date, ...dates.slice(2)]);
  shifted[main].bars.splice(2, 1);
  const final = run(dates[5] + "T17:30", [], shifted);
  assert.equal(call().target, dates[2]);
  assert.equal(final[3].n, 1);
  assert.equal(final[3].checked, 0);
  assert.equal(call(3).up, undefined);
  assert.equal(final[5].n, 0);
});

test("B3 individual totals span archived dates without counting pending labels as misses", t => {
  const { root, run } = fixture(t);
  const stats = () => regimeSymbolStats(loadRegimeCalls(root));
  assert.deepEqual(stats(), { 1: {}, 3: {}, 5: {} });
  run(afterClose, periods());
  const second = { ...period(1), date: next, ref: dates[2] };
  run(next + "T17:20", [second], quotes([date, next]));
  const partial = stats();
  assert.deepEqual(partial[1][main], { n: 1, hits: 1, selected: 2, checked: 1, rises: 1 });
  assert.deepEqual(partial[1][other], { n: 1, hits: 1, selected: 0, checked: 0, rises: 0 });
  assert.deepEqual(partial[3][main], { n: 0, hits: 0, selected: 1, checked: 0, rises: 0 });
  const days = quotes(dates);
  days[main].bars[2].close = 90;
  const totals = run(dates[5] + "T17:15", [], days);
  const final = stats();
  assert.deepEqual(final[1][main], { n: 2, hits: 1, selected: 2, checked: 2, rises: 1 });
  for (const h of [1, 3, 5]) {
    for (const field of ["n", "hits", "selected", "checked", "rises"]) {
      assert.equal(final[h][main][field] + final[h][other][field], totals[h][field]);
    }
  }
});

test("B3 rejects corrupted archives and malformed batches before accepting any horizon", t => {
  const { root, run, dir, file, call } = fixture(t);
  assert.throws(() => recordRegime(root, [], {}, new Date(NaN)), /时钟/);
  for (const damage of [
    p => p.state.key = "unknown", p => p.state.trend = "unknown", p => p.state.month = NaN,
    p => p.state.breadth = -.2, p => p.state.policies = 1.1, p => p.state.policyThreshold = Infinity,
    p => p.state.rotation = 1.1, p => p.state.leaders.push("银行"), p => p.support = -1,
    p => p.weights.pop(), p => p.pooledWeights.fill(0), p => p.weights.fill(Infinity),
    p => p.signals[0].probs.pop(), p => p.signals[0].probs.fill(NaN),
    p => p.signals[0].probs[10] = .62, p => p.signals[0].selected = false, p => p.support = 0,
    p => p.signals[0].selected = 1, p => p.signals.push(p.signals[0]),
  ]) {
    const broken = periods();
    damage(broken[2]);
    assert.throws(() => run(afterClose, broken), /预测数据/);
  }
  assert.throws(() => run(afterClose, [period(1), period(1)]), /周期重复/);
  assert.deepEqual(readdirSync(dir), []);
  run(afterClose, periods());
  writeFileSync(join(dir, date + "-1.outcomes.json"), JSON.stringify({ [main]: { price: { actualReturn: 1 } } }));
  assert.throws(call, /结算/);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), version: "B2" }));
  assert.throws(call, /首发/);
  assert.throws(() => run(afterClose, periods()), /首发/);
});
