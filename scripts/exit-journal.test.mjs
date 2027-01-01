import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadExit, recordExit } from "./exit-journal.mjs";
import { publish } from "./profit-journal.mjs";

const date = "2026-12-18", next = "2026-12-21";
const clock = (day = date, time = "17:15") => new Date(day + "T" + time + ":00+08:00");
const stocks = ["sh600009", "sh600029", "sh601006", "sh688008", "sh688012", "sh688099"];
const quotes = () => Object.fromEntries(["sh000300", ...stocks].map(symbol => [symbol, {
  asOf: date, source: "daily", bars: [{ date, close: 100, volume: 50 }],
}]));
const order = (symbol = stocks[0]) => ({ symbol, fraction: .15, stop: .04, take: .07, raw: .56, p: .51 });
const review = (symbol = stocks[1]) => ({ symbol, issue: "2026-12-17", entry: date,
  probability: .55, edge: .002, n: 120, through: date, sell: true });
const decision = (h, choice = 0) => ({
  h, date, ref: { 1: "2026-12-22", 3: "2026-12-24", 5: "2026-12-28" }[h],
  choice, reason: choice === null ? "空仓" : "入选", reviews: [],
  orders: choice === null ? [] : [[1, 3].includes(choice % 5) ? { ...order(), stop: null, take: null } : order()],
});
const sell = () => ({ ...decision(3, null), reason: "持仓评估", reviews: [review()] });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "exit-journal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "exit-journal");
  const save = (rows, days = quotes(), now = clock()) =>
    recordExit(root, rows.map(decision => ({ decision })), days, now);
  const file = h => join(dir, date + "-" + h + ".json");
  const load = h => loadExit(root).get(h).get(date);
  return { root, dir, file, save, load };
}

test("C4 locks buy, review and cash decisions once without future outcomes or publication debris", t => {
  const { root, dir, save, load, file } = fixture(t);
  assert.deepEqual([...loadExit(root).keys()], [1, 3, 5]);
  const expected = [decision(1, 8), sell(), decision(5, null)];
  const input = structuredClone(expected);
  input[0].orders[0].net = .18;
  input[1].reviews[0].fill = 101;
  input[2].recordedAt = "invalid";
  save(input);
  save([decision(1, null), decision(3), decision(5)], quotes(), clock(date, "20:00"));
  // Simulate a second process reaching publication after the initial exists check.
  publish(file(3), { replacement: true });
  assert.equal(readdirSync(dir).length, 3);
  for (const d of expected) {
    const saved = { ...d, recordedAt: clock().toISOString() };
    assert.deepEqual(load(d.h), saved);
    assert.deepEqual(JSON.parse(readFileSync(file(d.h), "utf8")), saved);
  }
});

test("C4 captures holds for unresolved forecasts and reviews from an earlier strategy", t => {
  const { save, load } = fixture(t);
  const d = sell();
  d.choice = 6;
  d.reviews.push({ ...review(stocks[2]), sell: false, probability: null, edge: null },
    { ...review(stocks[3]), sell: false, probability: null, edge: null, n: 0, through: null },
    { ...review(stocks[4]), sell: false, edge: -.001 });
  save([d]);
  assert.deepEqual(load(3).reviews, d.reviews);
});

test("C4 requires a fresh index and every traded or reviewed close inside the first-issue window", t => {
  const { save, dir, load } = fixture(t);
  const buy = decision(1, 9), hold = sell();
  hold.reviews.push({ ...review(stocks[2]), sell: false });
  for (const now of [clock(date, "17:14"), clock(next, "09:00")]) save([buy, hold], quotes(), now);
  for (const [symbol, d] of [["sh000300", decision(5, null)], [stocks[0], buy], [stocks[2], hold]]) {
    for (const damage of [
      q => q.stale = true, q => q.source = "", q => q.asOf = next,
      q => q.bars[0].volume = 0, q => q.bars[0].close = NaN, q => q.bars[0].date = next,
    ]) {
      const days = quotes();
      damage(days[symbol]);
      save([d], days);
    }
  }
  assert.deepEqual(readdirSync(dir), []);
  save([buy, hold], quotes(), clock(next, "08:59"));
  assert.equal(load(1).recordedAt, clock(next, "08:59").toISOString());
  assert.equal(load(3).reviews.length, 2);
});

test("C4 validates model choice, barriers, symbol uniqueness and budget before publishing any horizon", t => {
  const { save, dir } = fixture(t);
  for (const damage of [
    d => d.choice = null, d => d.choice = 10, d => d.choice = -1, d => d.choice = 2.5,
    d => d.choice = 1, d => d.choice = 8, d => d.reason = null,
    d => d.orders[0].raw = NaN, d => d.orders[0].p = 1.2,
    d => d.orders[0].take = -.03, d => d.orders[0].stop = null, d => d.orders[0].stop = 1,
    d => d.orders[0].symbol = "sh000300", d => d.orders[0].fraction = 0,
    d => d.orders.push(order()), d => d.orders.push({ ...order(stocks[2]), fraction: .9 }),
    d => d.orders = stocks.map(order), d => d.reviews = [review()],
  ]) {
    const d = decision(3, 2);
    damage(d);
    assert.throws(() => save([decision(1), d]), /计划异常/, damage.toString());
  }
  assert.throws(() => save([decision(1), decision(1)]), /周期重复/);
  assert.deepEqual(readdirSync(dir), []);
});

test("C4 refuses invalid, future and weak sell forecasts both at capture and replay", t => {
  const { save, root, file } = fixture(t);
  const mutations = [
    r => r.entry = next, r => r.issue = r.entry, r => r.entry = "2026-11-31",
    r => r.probability = .5499, r => r.edge = .001999, r => r.through = next,
    r => r.n = -1, r => r.through = null, r => r.probability = null, r => r.edge = Infinity,
    r => r.sell = 1, r => r.symbol = "sh000300", r => { r.probability = r.edge = null; },
  ];
  for (const damage of mutations) {
    const d = sell();
    damage(d.reviews[0]);
    assert.throws(() => save([d]), /计划异常/, damage.toString());
  }
  const d = sell();
  d.reviews.push(review());
  assert.throws(() => save([d]), /计划异常/);
  save([sell()]);
  const original = JSON.parse(readFileSync(file(3), "utf8"));
  for (const damage of [
    ...mutations.map(change => d => change(d.reviews[0])),
    d => d.h = 5, d => d.recordedAt = clock(next, "09:00").toISOString(),
  ]) {
    const altered = structuredClone(original);
    damage(altered);
    writeFileSync(file(3), JSON.stringify(altered));
    assert.throws(() => loadExit(root), /记录异常/);
  }
});
