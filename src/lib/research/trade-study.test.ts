import assert from "node:assert/strict";
import { test } from "node:test";
import { tradeStudy, type TradeSignal } from "./trade-study.ts";

function signal(prices: (number | [number, number])[], patch: Partial<TradeSignal> = {}): TradeSignal {
  const bars = prices.map((price, i) => {
    const [open, close] = Array.isArray(price) ? price : [price, price];
    return {
      date: "2026-06-" + String(1 + i).padStart(2, "0"), open, close,
      high: Math.max(open, close), low: Math.min(open, close), volume: 100,
    };
  });
  return { bars, t: 0, h: 1, selected: true, symbol: "sh600519", ...patch };
}

function near(value: number | null, expected: number) {
  assert.ok(value !== null && Math.abs(value - expected) < 1e-12);
}

test("enter the next open and exit h stock sessions later, never on entry day", () => {
  for (const h of [1, 3, 5]) {
    const prices: (number | [number, number])[] = [110, 98, [100, 102], 103, 104, 105, 106, 107, 108];
    const row = signal(prices, { t: 1, h });
    const { all, selected, costBps } = tradeStudy([row]);
    assert.equal(costBps, 15);
    assert.deepEqual(all, selected);
    near(all.gross, (2 + h) / 100);
    near(all.net, (2 + h) / 100 - 0.0015);
    assert.equal(all.winRate, 1);
    assert.equal(all.trades, 1);
  }
});

test("limit-up proxy skips entry on the open, with separate mainland thresholds", () => {
  const skipped = ["sz000001", "sh603259"].map(symbol => signal([100, [109.9, 107], 108], { symbol }));
  const growth = ["sz300750", "sz301001", "sh688981"];
  const placed = growth.map(symbol => signal([100, [110, 108], 109], { symbol, selected: false }));
  const locked = growth.map(symbol => signal([100, [119.9, 114], 115], { symbol }));
  const { all, selected } = tradeStudy([...skipped, ...placed, ...locked]);
  assert.equal(all.skipped, 5);
  assert.equal(all.trades, 3);
  assert.equal(all.pending, 0);
  assert.equal(selected.signals, 5);
  assert.equal(selected.skipped, 5);
  assert.equal(selected.trades, 0);
  assert.equal(selected.net, null);
  assert.equal(selected.gross, null);
  assert.equal(selected.winRate, null);
});

test("consecutive limit-down closes delay exit, open positions and short history stay unscored", () => {
  const exits = signal([100, 100, 90, 81, 83]);
  const blocked = signal([100, 100, 90, 81]);
  const missing = signal([100, 100]);
  const noEntry = signal([100]);
  const { all } = tradeStudy([exits, blocked, missing, noEntry]);
  assert.equal(all.signals, 4);
  assert.equal(all.pending, 3);
  assert.equal(all.blocked, 1);
  assert.equal(all.delayed, 1);
  assert.equal(all.trades, 1);
  assert.equal(all.wins, 0);
  near(all.gross, -0.17);
  assert.equal(tradeStudy([signal([100, 100, 90], { symbol: "sh688981" })]).all.trades, 1);
  assert.equal(tradeStudy([signal([100, 100, 80], { symbol: "sz300750" })]).all.blocked, 1);
});

test("filter preserves overlapping signals and excludes HK, indices, funds and non-trade horizons", () => {
  const row = signal([100, 100, 101]);
  const rows = ["hk00700", "sh000300", "sz399006", "sh510300", "invalid"].map(symbol => ({ ...row, symbol }));
  const { all, selected } = tradeStudy([row, row, ...rows, { ...row, h: 0 }, signal([100, 100, 99], { selected: false })]);
  assert.equal(all.signals, 3);
  assert.equal(all.trades, 3);
  assert.equal(selected.trades, 2);
  assert.equal(all.wins, 2);
  near(all.gross, 0.01 / 3);
  near(all.net, 0.01 / 3 - 0.0015);
  near(all.winRate, 2 / 3);
  near(selected.gross, 0.01);
});

test("round-trip basis points count once, near break-even gross gains do not imply net wins", () => {
  const row = signal([100, 100, 100.1]);
  assert.equal(tradeStudy([row]).all.wins, 0);
  assert.equal(tradeStudy([row], 0).all.wins, 1);
  assert.equal(tradeStudy([row], 10).all.wins, 0);
  near(tradeStudy([row], 25).all.net, -0.0015);
  for (const n of [-1, NaN, Infinity]) assert.throws(() => tradeStudy([row], n), RangeError);
});
