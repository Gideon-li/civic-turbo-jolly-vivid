import assert from "node:assert/strict";
import { test } from "node:test";
import { boostRows } from "./boost-features.ts";
import type { Point } from "./contest.ts";
import type { Bar } from "./types.ts";

const date = (i: number) => new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10);
const transport = ["sh600009", "sh600029", "sh601919"];
const symbols = [...transport, "sh600019"];
function sample() {
  const bars = new Map<string, Bar[]>();
  symbols.forEach((symbol, j) => bars.set(symbol, Array.from({length: 30}, (_, t) => {
    const close = 100 + (t < 20 ? 0 : [5, -2, 5, 0][j]);
    return { date: date(t), open: close, close, high: close, low: close, volume: 400 + t };
  })));
  const batches = [20, 21, 22, 23].map(t => symbols.map((symbol, j): Point => ({
    symbol, date: date(t), target: date(t+3), ref: date(t+3), t, regime: "震荡", board: "沪市主板",
    x: [1, .2, -.3, .1, 0, 0, .1, .2], baseline: .525, up: j === 2 ? null : j === 0,
  })));
  return { bars, batches };
}
const near = (value: string | number | null, expected: number) =>
  assert.ok(typeof value === "number" && Math.abs(value - expected) < 1e-10);

test("B1 preserves order, pending rows and finite predictors on flat sessions", () => {
  const { bars, batches } = sample();
  const rows = boostRows(batches, bars);
  assert.deepEqual(rows.map(r => r.slice(0, 3)), batches.flat().map(p =>
    [p.date, p.target, p.up === null ? null : Number(p.up)]));
  assert.deepEqual(rows[0].slice(3, 11), [...batches[0][0].x.slice(1), .525]);
  for (const row of rows) {
    assert.equal(row.length, 33);
    assert.ok(row.slice(3).every(Number.isFinite));
  }
});

test("B1 features ignore pending labels, future prices and future cross sections", () => {
  const { bars, batches } = sample();
  const all = boostRows(batches, bars);
  const prefix = batches.slice(0, 2).map(batch => batch.map(p => ({...p, up: null})));
  const short = new Map([...bars].map(([symbol, values]) => [symbol, values.slice(0, 22)]));
  const expected = boostRows(prefix, short);
  assert.deepEqual(all.slice(0, expected.length).map(r => r.slice(3)), expected.map(r => r.slice(3)));
  bars.get(symbols[0])![22].close *= 1.4;
  const changed = boostRows(batches, bars);
  assert.deepEqual(changed.slice(0, expected.length), all.slice(0, expected.length));
  assert.notDeepEqual(changed[expected.length], all[expected.length]);
});

test("B1 uses tied midranks and excludes the subject from industry strength", () => {
  const { bars, batches } = sample();
  const first = batches[0];
  const rows = boostRows([first], bars);
  // Change of +5% ties for the top two positions, the pending stock included.
  near(rows[0].at(-7)!, 2.5/3);
  near(rows[2].at(-7)!, 2.5/3);
  near(rows[1].at(-7)!, 0);
  near(rows[0].at(-5)!, .5);
  assert.equal(rows[0].at(-4), 1);
  near(rows[0].at(-3)!, .015);
  near(rows[0].at(-2)!, .015);
  near(rows[0].at(-1)!, .5);
  assert.deepEqual(rows[3].slice(-4), [0, 0, 0, 0]);
  assert.deepEqual(boostRows([[...first].reverse()], bars), [...rows].reverse());
});

test("B1 rejects misaligned sessions and incorrect stock histories", () => {
  const { bars, batches } = sample();
  assert.throws(() => boostRows([[batches[0][0], batches[1][1]]], bars), /横截面/);
  assert.throws(() => boostRows([[batches[0][0], batches[0][0]]], bars), /横截面/);
  bars.get(symbols[0])![20].volume = Number.NaN;
  assert.throws(() => boostRows(batches, bars), /特征无效/);
  bars.delete(symbols[0]);
  assert.throws(() => boostRows(batches, bars), /特征未对齐/);
});
