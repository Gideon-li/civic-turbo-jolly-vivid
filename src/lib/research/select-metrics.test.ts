import assert from "node:assert/strict";
import test from "node:test";
import { pairedInterval } from "./contest-metrics.ts";
import { poolMetrics, poolOrders, type PoolDay } from "./select-metrics.ts";

const date = (i: number) => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10);
const near = (actual: number | null, expected: number) =>
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-12, actual + " vs " + expected);

function session(i = 0): PoolDay {
  return {
    date: date(i), target: date(i + 3), key: "bull",
    rows: ["a", "b", "c", "d", "e", "f"].map((symbol, j) => ({
      symbol, industry: j < 3 ? "机械" : "金融", selected: j === 0 || j === 2,
      excess: [.02, .01, -.03, .03, null, .01][j],
      baseRank: [4, 6, 5, 2, 1, 3][j], regimeRank: [4, 1, 2, 3, 6, 5][j],
      neutralRank: [2, 1, 3, 5, 4, null][j],
    })),
  };
}

test("C2 freezes all four equal-sized orders before looking at returns, even with suspensions", () => {
  const day = session();
  day.rows.reverse();
  const before = structuredClone(day);
  const orders = [["a", "c"], ["e", "d"], ["b", "c"], ["b", "a"]];
  assert.deepEqual(poolOrders(day), orders);
  const report = poolMetrics([day]);
  assert.deepEqual(day, before);
  assert.equal(report.dates, 1);
  assert.equal(report.issued, 6);
  assert.equal(report.active, 1);
  assert.equal(report.coverage, 2 / 6);
  assert.equal(report.paired, 1);
  assert.equal(report.interval, null);
  const [selected, base, regime, neutral] = report.models;
  assert.deepEqual(report.models.map(m => m.picks), [2, 2, 2, 2]);
  assert.deepEqual(report.models.map(m => m.n), [2, 1, 2, 2]);
  assert.deepEqual(report.models.map(m => m.hits), [1, 1, 1, 2]);
  assert.equal(selected.rate, .5);
  near(selected.mean, -.005);
  assert.equal(base.rate, 1);
  near(base.mean, .03);
  near(regime.mean, -.01);
  near(neutral.mean, .015);
  day.rows.forEach(r => { r.excess = null; });
  assert.deepEqual(poolOrders(day), orders);
  const unresolved = poolMetrics([day]);
  assert.equal(unresolved.active, 1);
  assert.equal(unresolved.paired, 0);
  for (const model of unresolved.models) {
    assert.equal(model.picks, 2);
    assert.equal(model.n, 0);
    assert.equal(model.rate, null);
    assert.equal(model.mean, null);
  }
});

test("C2 compares with at least two other settled peers and measures differences excluding self", () => {
  const day = session();
  const [selected, base] = poolMetrics([day]).models;
  assert.equal(selected.industries, 1);
  assert.equal(selected.peerN, 2);
  assert.equal(selected.peerRate, .5);
  near(selected.peerMean, (.03 - .045) / 2);
  assert.equal(base.peerN, 0);
  assert.equal(base.peerMean, null);
  assert.equal(base.peerRate, null);
  day.rows[4].excess = .02;
  // A value equal to the average of two other peers must not be a win.
  const updated = poolMetrics([day]).models[1];
  assert.equal(updated.peerN, 2);
  assert.equal(updated.peerRate, .5);
  near(updated.peerMean, .0075);
  day.rows.forEach(r => { r.excess = 0; });
  for (const m of poolMetrics([day]).models) {
    assert.equal(m.rate, 0);
    assert.equal(m.peerRate, 0);
    assert.equal(m.peerMean, 0);
  }
});

test("C2 empty history leaves rates unknown, idle dates count towards coverage and no picks are invented", () => {
  const empty = poolMetrics([]);
  assert.equal(empty.coverage, null);
  assert.equal(empty.dates, 0);
  assert.equal(empty.models.length, 4);
  assert.equal(empty.models[0].mean, null);
  const idle = session();
  idle.rows.forEach(r => { r.selected = false; });
  assert.deepEqual(poolOrders(idle), [[], [], [], []]);
  const flat = poolMetrics([idle]);
  assert.equal(flat.active, 0);
  assert.equal(flat.coverage, 0);
  assert.equal(flat.models[0].rate, null);
  const today = session(1);
  today.rows[4].selected = true;
  const both = poolMetrics([idle, today]);
  assert.equal(both.active, 1);
  assert.equal(both.dates, 2);
  assert.equal(both.issued, 12);
  assert.equal(both.coverage, 3 / 12);
  assert.equal(both.models[0].industries, 2);
  assert.equal(both.models[0].n, 2);
  assert.equal(both.models[0].picks, 3);
});

test("C2 controls skip a date without enough eligible ranks and break ties deterministically", () => {
  const day = session();
  day.rows.forEach(r => {
    r.baseRank = null;
    r.regimeRank = 1;
    r.neutralRank = r.symbol === "a" ? 1 : null;
  });
  day.rows.reverse();
  assert.deepEqual(poolOrders(day), [["a", "c"], [], ["a", "b"], []]);
  const result = poolMetrics([day]);
  assert.equal(result.paired, 0);
  assert.equal(result.models[1].rate, null);
  assert.equal(result.models[3].rate, null);
});

test("C2 resamples common settled dates without compressing idle and one-sided periods", () => {
  const days = Array.from({ length: 84 }, (_, i) => session(i));
  const after = [], before = [];
  for (const [i, d] of days.entries()) {
    if (i % 3 === 0) d.rows.forEach(r => { r.selected = false; });
    if (i % 3 === 1) d.rows[3].excess = null;
    if (i >= 48) d.rows[2].excess = .02;
    const matched = i % 3 === 2;
    after.push({ n: matched ? 2 : 0, hits: matched ? i >= 48 ? 2 : 1 : 0 });
    before.push({ n: matched ? 1 : 0, hits: matched ? 1 : 0 });
  }
  const result = poolMetrics(days);
  assert.equal(result.active, 56);
  assert.equal(result.paired, 28);
  assert.notEqual(result.interval, null);
  assert.deepEqual(result.interval, pairedInterval(after, before));
  days.slice(55).forEach(d => { d.rows[3].excess = null; });
  assert.equal(poolMetrics(days).interval, null);
});

test("C2 rejects duplicate symbols, invalid values, oversized baskets and date misalignment", () => {
  const day = session();
  assert.throws(() => poolMetrics([day, day]), /日期/);
  assert.throws(() => poolMetrics([day, { ...session(1), target: day.target }]), /日期/);
  assert.throws(() => poolOrders({ ...day, rows: [...day.rows, day.rows[0]] }), /排名/);
  for (const rank of [-2, 0, .5, NaN, Infinity]) {
    const bad = session();
    bad.rows[4].neutralRank = rank;
    assert.throws(() => poolOrders(bad), /排名/);
  }
  day.rows[4].excess = NaN;
  assert.throws(() => poolMetrics([day]), /超额/);
  day.rows.forEach(r => { r.selected = true; });
  assert.throws(() => poolOrders(day), /五只/);
});
