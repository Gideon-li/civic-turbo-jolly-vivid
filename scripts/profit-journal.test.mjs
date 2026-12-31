import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfit, recordProfit } from "./profit-journal.mjs";

const date = "2026-12-18";
const refs = { 1: "2026-12-21", 3: "2026-12-23", 5: "2026-12-25" };
const clock = (day = date, time = "17:15") => new Date(day + "T" + time + ":00+08:00");
const stocks = ["sh600009", "sh600029", "sh601006", "sh688008", "sh688012", "sh688099"];
const quotes = () => Object.fromEntries(["sh000300", ...stocks].map(symbol => [symbol, {
  asOf: date, source: "daily", bars: [{ date, close: 100, volume: 50 }],
}]));

function pick(i) {
  return { symbol: stocks[i], p: .45 + i / 20, fraction: .2, stop: .03, take: .06,
    probability: .54, expected: -.001, downside: .02, n: 88, days: 19 };
}

function period(h, winner = 0) {
  const candidates = [[pick(0), pick(1)], [pick(2)], [], [pick(4)], [pick(5)], [pick(0)],
    [{ ...pick(3), stop: null, take: null, probability: null, expected: null, downside: null, n: 0, days: 0 }]];
  const orders = winner === null ? [] : [{ ...candidates[winner].at(-1), fraction: .12 }];
  return { h, date, ref: refs[h], key: "range", winner, reason: winner === null ? "空仓" : "", candidates, orders };
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "profit-journal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "profit-journal");
  const save = (periods, days = quotes(), now = clock()) => recordProfit(root, periods, days, now);
  const file = h => join(dir, date + "-" + h + ".json");
  const load = h => loadProfit(root).get(h).get(date);
  return { root, dir, file, save, load };
}

test("C3 freezes all seven candidates, scaled orders and cash days without leaking outcomes", t => {
  const { root, dir, save, load, file } = fixture(t);
  assert.deepEqual([...loadProfit(root).keys()], [1, 3, 5]);
  const expected = [period(1), period(3, 6), period(5, null)];
  const input = structuredClone(expected);
  input[0].orders[0].net = .22;
  input[0].candidates[0][0].exit = refs[3];
  input[1].recordedAt = "invalid";
  input[2].stats = { realized: .02 };
  save(input);
  assert.equal(readdirSync(dir).length, 3);
  for (const p of expected) {
    const saved = { ...p, recordedAt: clock().toISOString() };
    assert.deepEqual(load(p.h), saved);
    assert.deepEqual(JSON.parse(readFileSync(file(p.h), "utf8")), saved);
  }
  const before = expected.map(p => readFileSync(file(p.h), "utf8"));
  save([period(1, null), period(3, 5), period(5, 1)], quotes(), clock(date, "19:30"));
  assert.deepEqual(expected.map(p => readFileSync(file(p.h), "utf8")), before);
});

test("C3 respects the close window, skips stale controls and never backfills after Monday opens", t => {
  const { save, dir, load } = fixture(t);
  const p = [period(1, null)];
  assert.throws(() => save(p, quotes(), new Date(NaN)), /时钟/);
  save(p, quotes(), clock(date, "17:14"));
  save(p, quotes(), clock(refs[1], "09:00"));
  save([{ ...period(3), ref: date }, period(2), { ...period(5), date: refs[1] }]);
  for (const symbol of ["sh000300", stocks[1], stocks[3]]) {
    for (const damage of [
      q => q.stale = true, q => q.source = " ", q => q.asOf = refs[1],
      q => q.bars[0].volume = 0, q => q.bars[0].close = NaN, q => q.bars[0].date = refs[1],
    ]) {
      const days = quotes();
      damage(days[symbol]);
      save(p, days);
    }
  }
  assert.deepEqual(readdirSync(dir), []);
  const empty = { ...period(1, null), candidates: Array.from({ length: 7 }, () => []) };
  save([empty], { sh000300: quotes().sh000300 }, clock(refs[1], "08:59"));
  assert.deepEqual(load(1).orders, []);
  assert.equal(load(1).recordedAt, clock(refs[1], "08:59").toISOString());
});

test("C3 rejects invalid model plans and orders inconsistent with their winner before any write", t => {
  const { save, dir } = fixture(t);
  for (const damage of [
    p => p.winner = null, p => p.winner = 7, p => p.winner = 1, p => p.winner = -1,
    p => p.key = "unknown", p => p.reason = null, p => p.candidates.pop(), p => delete p.candidates[3],
    p => p.candidates[1] = stocks.map((_, i) => ({ ...pick(i), fraction: .1 })),
    p => p.candidates[0][0].fraction = .85, p => p.candidates[0].push(pick(1)),
    p => p.orders.push({ ...p.orders[0] }), p => p.orders[0].fraction = .21,
    p => p.orders[0].expected = 0, p => p.orders[0].take = .07, p => p.orders[0].p = .52,
    p => p.orders[0].n = 99, p => p.orders[0].symbol = stocks[2],
    p => p.candidates[1][0].symbol = "sh000300", p => p.candidates[1][0].fraction = 0,
    p => p.candidates[1][0].stop = null, p => p.candidates[1][0].take = -.03,
    p => p.candidates[1][0].p = NaN, p => p.candidates[1][0].probability = 1.2,
    p => p.candidates[1][0].expected = Infinity, p => p.candidates[1][0].downside = NaN,
    p => p.candidates[1][0].n = 2, p => p.candidates[1][0].days = -1,
  ]) {
    const p = period(3);
    damage(p);
    assert.throws(() => save([period(1), p]), /计划异常/, damage.toString());
  }
  assert.throws(() => save([period(1), period(1)]), /周期重复/);
  assert.deepEqual(readdirSync(dir), []);
});

test("C3 refuses malformed archived decisions, misnamed files and invalid issuance times", t => {
  const { root, save, file } = fixture(t);
  save([period(3)]);
  const original = JSON.parse(readFileSync(file(3), "utf8"));
  for (const damage of [
    p => p.h = 5, p => p.recordedAt = clock(refs[1], "09:00").toISOString(),
    p => p.orders[0].probability = .2, p => p.candidates[0].pop(),
  ]) {
    const value = structuredClone(original);
    damage(value);
    writeFileSync(file(3), JSON.stringify(value));
    assert.throws(() => loadProfit(root), /记录异常/);
  }
});
