import assert from "node:assert/strict";
import test from "node:test";
import { fitExits } from "./exit-model.ts";
import type { Bar } from "./types.ts";

const date = (i: number) => new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10);
const symbol = "sh600519";
const benchmark = "sh000300";
const missing = { probability: null, edge: null, n: 0, through: null };
const series = (n: number, open = 100, close = 100): Bar[] => Array.from({ length: n }, (_, i) => ({
  date: date(i), open, close, high: Math.max(open, close), low: Math.min(open, close), volume: 100,
}));
const data = (n: number, open = 101) => new Map([[benchmark, series(n)], [symbol, series(n, open)]]);

test("C4 exit targets are next open versus due close, including an entry-day forecast", () => {
  for (const h of [1, 3, 5] as const) {
    const bars = data(300);
    const fit = fitExits(bars, h);
    const first = 10 + h;
    assert.deepEqual(fit(symbol, date(first - 1), date(first - 1)), missing);
    assert.deepEqual(fit(symbol, date(first + 38), date(first + 38)), {
      n: 39, through: date(first + 38), probability: null, edge: null,
    });
    for (let age = 0; age < h; age++) {
      const f = fit(symbol, date(299), date(299 - age));
      assert.equal(f.n, 180);
      assert.equal(f.through, date(299));
      assert.ok(f.probability! > .5 && f.probability! <= 1);
      assert.ok(f.edge! > 0 && f.edge! <= .01);
    }
    const loss = fitExits(data(120, 99), h)(symbol, date(119), date(119));
    assert.ok(loss.probability! < .5 && loss.probability! >= 0);
    assert.ok(loss.edge! < 0 && loss.edge! >= -.01);
    const tie = fitExits(data(120, 100), h)(symbol, date(119), date(119));
    assert.equal(tie.edge, 0);
    assert.ok(tie.probability! < .5);
  }
});

test("C4 exit forecasts are identical for a prefix, full history and perturbed future", () => {
  const bars = data(140);
  bars.set("sz300001", series(140, 98));
  const cut = 102;
  const prefix = new Map([...bars].map(([s, rows]) => [s, rows.slice(0, cut + 1)]));
  const before = fitExits(prefix, 5), full = fitExits(bars, 5);
  for (const rows of bars.values()) for (const b of rows.slice(cut + 1)) {
    b.high = b.close = 130;
    b.open = b.low = 75;
    b.volume *= 100;
  }
  bars.set("sh600030", series(140, 120).slice(cut + 1));
  const changed = fitExits(bars, 5);
  for (let i = 60; i <= cut; i++) for (let age = 0; age < 5; age++) {
    const args = [symbol, date(i), date(i - age)] as const;
    const f = before(...args);
    assert.deepEqual(f, full(...args));
    assert.deepEqual(f, changed(...args));
    assert.equal(f.through, date(i));
    assert.equal(f.n, (i - 14) * 2);
  }
  assert.notDeepEqual(changed(symbol, date(139), date(139)), full(symbol, date(139), date(139)));
});

test("C4 remaining-term fits distinguish an intraday decline from a multi-session advance", () => {
  const bars = data(120);
  bars.get(symbol)!.forEach((b, i) => {
    b.close = b.low = 100 * (1.01 ** i);
    b.open = b.high = b.close * 1.01;
  });
  const fit = fitExits(bars, 3);
  // On this path the next open is higher than the next close but lower
  // than the close three sessions out, even for the same decision date.
  const fresh = fit(symbol, date(119), date(119));
  const last = fit(symbol, date(119), date(117));
  assert.ok(fresh.edge! < 0 && fresh.probability! < .5);
  assert.ok(last.edge! > 0 && last.probability! > .5);
});

test("C4 exit fit trains on all eligible stocks, excludes indices and weights each date equally", () => {
  const bars = data(90);
  const initial = fitExits(bars, 3)(symbol, date(89), date(88));
  bars.set("sh000688", series(90, 80));
  assert.deepEqual(fitExits(bars, 3)(symbol, date(89), date(88)), initial);
  bars.set("sh600036", series(90, 101).slice(30));
  const duplicate = fitExits(bars, 3)(symbol, date(89), date(88));
  assert.equal(duplicate.n, initial.n + 90 - 30 - 13);
  assert.equal(duplicate.edge, initial.edge);
  assert.equal(duplicate.probability, initial.probability);
  bars.set("sh600036", series(90, 96).slice(30));
  const varied = fitExits(bars, 3)(symbol, date(89), date(88));
  assert.ok(varied.edge! < initial.edge! && varied.probability! < initial.probability!);
});

test("C4 unresolved, suspended, expired and misaligned observations do not become exit labels", () => {
  const bars = data(100);
  bars.get(symbol)![99].volume = 0;
  bars.set("sz000001", series(100).slice(90));
  const fit = fitExits(bars, 5);
  assert.deepEqual(fit(symbol, date(99), date(95)), missing);
  assert.deepEqual(fit(symbol, date(98), date(93)), missing);
  assert.deepEqual(fit(symbol, date(98), date(99)), missing);
  assert.deepEqual(fit(symbol, date(101), date(98)), missing);
  assert.deepEqual(fit("sz000001", date(99), date(98)), missing);
  assert.deepEqual(fit("sz000002", date(98), date(98)), missing);
  assert.deepEqual(fit(benchmark, date(98), date(98)), missing);
  assert.equal(fit(symbol, date(98), date(97)).n, 84);
  assert.throws(() => fitExits(new Map(), 3), /日历/);
  bars.get(symbol)![32].date = date(31);
  assert.throws(() => fitExits(bars, 1), /乱序/);
});
