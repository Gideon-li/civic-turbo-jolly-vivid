import assert from "node:assert/strict";
import test from "node:test";
import { fitJoint, jointTargets } from "./joint-fit.ts";
import type { PickRow } from "./cross-metrics.ts";
import type { Bar } from "./types.ts";

const benchmark = "sh000300", a = "sh600519", b = "sz300001";
const date = (i: number) => new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10);
function series(n: number, open = 100, close = 100): Bar[] {
  return Array.from({ length: n }, (_, i) => ({
    date: date(i), open, close, high: Math.max(open, close), low: Math.min(open, close), volume: 100,
  }));
}
function pick(i: number, symbol = a, p = .5): PickRow {
  return {
    date: date(i), symbol, target: date(i + 1), excess: null, momentum: 0, original: .5,
    probs: [.5, .5, .5, .5, .5, .5, p],
  };
}
const groups = (n: number) => Array.from({ length: n }, (_, i) => [pick(i, a, .55), pick(i, b, .45)]);
const data = (n: number) => new Map([[benchmark, series(n, 100, 101)], [a, series(n, 100, 102)], [b, series(n, 100, 99)]]);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, String(a) + " vs " + b);

test("C5 matures at entry + h, uses the next open, and counts signal dates instead of symbols", () => {
  for (const h of [1, 3, 5] as const) {
    const bars = data(240), days = groups(240);
    const due = 1 + h;
    // Overnight gaps hide both the direction and size of the trade from a close-to-close label.
    bars.get(benchmark)![1].open = 102;
    bars.get(a)![1].open = 101.9;
    const target = jointTargets(bars, h);
    const truth = target(date(0), a)!;
    assert.equal(truth.due, date(due));
    near(truth.index, 101 / 102 - 1);
    near(truth.gross, 102 / 101.9 - 1);
    near(truth.net, 102 / (101.9 * 1.0015) - 1);
    assert.ok(truth.gross > 0 && truth.net < 0);
    assert.equal(target(date(240 - due), a), null);
    const result = fitJoint(days, bars, h);
    assert.equal(result.length, days.length);
    for (const [i, day] of result.entries()) {
      assert.equal(day.date, date(i));
      assert.equal(day.n, Math.max(0, Math.min(180, i - h)));
      assert.equal(day.through, i < due ? null : date(i));
      assert.deepEqual(day.stocks.map(s => s.symbol), [a, b]);
      for (const s of day.stocks) {
        assert.equal(s.up, day.market * s.marketUp + (1 - day.market) * s.marketDown);
        for (const p of [s.relative, s.up, s.marketUp, s.marketDown, day.market]) assert.ok(p > 0 && p < 1);
        assert.ok(Number.isFinite(s.edge));
      }
    }
    const first = result[due];
    assert.equal(result[due - 1].market, .5);
    assert.equal(result[due - 1].stocks[0].edge, 0);
    assert.ok(first.market < .5);
    const stock = first.stocks[0];
    assert.ok(stock.relative > .5 && stock.marketDown < .5 && stock.edge < 0);
    assert.equal(stock.marketUp, .5);
  }
});

test("C5 historical forecasts survive truncation, future revisions and replacement of all C1 outcome fields", () => {
  const n = 245, cut = 210;
  const days = groups(n), bars = data(n);
  for (const s of bars.values()) for (const [i, r] of s.entries()) {
    r.close += 3 * Math.sin(i * .7);
    r.open += 2 * Math.cos(i * .2);
  }
  const prefix = new Map([...bars].map(([k, rows]) => [k, rows.slice(0, cut)]));
  const changed = new Map([...bars].map(([k, rows]) =>
    [k, rows.map((r, i) => i < cut ? r : { ...r, open: 110, close: 98 })]));
  const changedDays = days.map((rows, i) => rows.map(r => ({
    ...r, target: date(i + 1000), excess: i % 2 ? 100 : -100,
    probs: i < cut ? r.probs : Array<number>(7).fill(.8),
  })));
  for (const h of [1, 3, 5] as const) {
    const full = fitJoint(days, bars, h);
    const revised = fitJoint(changedDays, changed, h);
    assert.deepEqual(full.slice(0, cut), fitJoint(days.slice(0, cut), prefix, h));
    assert.deepEqual(full.slice(0, cut), revised.slice(0, cut));
    assert.notDeepEqual(full.at(-1), revised.at(-1));
  }
});

test("C5 conditional profitability and C1 relative strength are learned separately", () => {
  const n = 160, bars = data(n);
  for (const [i, row] of bars.get(benchmark)!.entries()) {
    row.open = i % 2 ? 100 : 102;
    bars.get(a)![i].open = i % 2 ? 100 : 102.5;
    bars.get(b)![i].open = 101;
  }
  // Flat close series mean only C1 can distinguish stock A from B.
  const result = fitJoint(groups(n).slice(20), bars, 3).at(-1)!;
  const [leader, laggard] = result.stocks;
  near(result.market, .5);
  assert.ok(leader.relative > .5 && laggard.relative < .5);
  assert.ok(leader.marketUp > .5 && leader.marketDown < .5);
  assert.ok(leader.marketUp > laggard.marketUp);
  assert.ok(leader.up > laggard.up && leader.edge > laggard.edge);
});

test("C5 learns directional context, independently of the size of a same-day basket", () => {
  const n = 175, bars = data(n), days = groups(n);
  for (const [i, row] of bars.get(benchmark)!.entries()) {
    // Alternating closes create a predictable two-session event at h=1.
    row.close = i % 2 ? 101 : 99;
  }
  const original = fitJoint(days, bars, 1);
  assert.ok(original.at(-1)!.market < .5);
  assert.ok(original.at(-2)!.market > .5);
  const extra = ["sh601398", "sh600030"];
  bars.set(extra[0], bars.get(a)!);
  bars.set(extra[1], bars.get(b)!);
  const widened = days.map((group, i) => i % 2 ? group : [...group,
    ...group.map((r, j) => ({ ...r, symbol: extra[j] }))]);
  for (const [i, d] of fitJoint(widened, bars, 1).entries()) {
    near(d.market, original[i].market);
    near(d.stocks[0].up, original[i].stocks[0].up);
    near(d.stocks[1].relative, original[i].stocks[1].relative);
    near(d.stocks[1].edge, original[i].stocks[1].edge);
  }
});

test("C5 skips suspended labels, preserves the issued basket and expires observations across date gaps", () => {
  const bars = data(240);
  bars.get(a)!.splice(2, 1);
  bars.get(b)![3].volume = 0;
  const target = jointTargets(bars, 3);
  assert.equal(target(date(0), a), null);
  assert.equal(target(date(0), b), null);
  const result = fitJoint([0, 4, 10, 239].map(i => [pick(i, a), pick(i, b)]), bars, 3);
  assert.equal(result[1].n, 1);
  assert.equal(result[1].stocks.length, 2);
  assert.ok(result[1].market > .5);
  assert.equal(result[1].stocks[0].up, .5);
  assert.equal(result[2].through, date(8));
  assert.equal(result[3].through, null);
  assert.equal(result[3].n, 0);
  near(result[3].market, .5);
});

test("C5 rejects ambiguous clocks, duplicate symbols and invalid C1 scores", () => {
  const bars = data(10);
  assert.throws(() => fitJoint([[pick(2)], [pick(1)]], bars, 1), /日期/);
  assert.throws(() => fitJoint([[pick(9)], [pick(10)]], bars, 1), /日期/);
  assert.throws(() => fitJoint([[pick(2), pick(2)]], bars, 1), /个股/);
  assert.throws(() => fitJoint([[pick(2), pick(3, b)]], bars, 1), /个股/);
  assert.throws(() => fitJoint([[pick(2, a, NaN)]], bars, 1), /概率/);
  bars.get(a)!.reverse();
  assert.throws(() => fitJoint([[pick(2)]], bars, 1), /乱序/);
  assert.throws(() => fitJoint([[pick(2)]], new Map(), 1), /日历/);
});

test("C5 benchmark weights use only errors of matured predictions and penalize weaker forecasts", () => {
  const n=240, h=3, bars=data(n);
  const days=fitJoint(groups(n),bars,h);
  const last=days.at(-1)!;
  const known=days.slice(n-180-h-1,n-h-1);
  assert.equal(known.length,180);
  const {weights,raw,base}=last.blend!;
  near(base,190/200);
  near(weights.reduce((sum,w)=>sum+w,0),1);
  assert.ok(weights[2]<weights[0]);
  near(last.market,raw*weights[0]+base*weights[1]+.5*weights[2]);
  const diff=known.reduce((loss,d)=>loss+(d.blend!.raw-1)**2-(d.blend!.base-1)**2,0);
  near(weights[0]/weights[1],Math.exp(-2*diff/Math.sqrt(h)));
});
