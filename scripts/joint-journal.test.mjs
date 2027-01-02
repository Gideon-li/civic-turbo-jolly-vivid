import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadJoint, recordJoint } from "./joint-journal.mjs";

const date = "2026-12-18", next = "2026-12-21";
const clock = (day = date, time = "17:15") => new Date(day + "T" + time + ":00+08:00");
const a = "sh600009", b = "sh600029", held = "sh601006";
const quotes = () => Object.fromEntries(["sh000300", a, b, held].map(symbol => [symbol, {
  asOf: date, source: "daily", bars: [{ date, close: 100, volume: 50 }],
}]));

function period(h, leader = 0, choice = leader === null ? null : 3) {
  const ref = { 1: "2026-12-22", 3: "2026-12-24", 5: "2026-12-28" }[h];
  const order = { symbol: a, fraction: .15, stop: null, take: null, raw: .54, p: .51 };
  if (choice === 4) Object.assign(order, { stop: .03, take: .07 });
  return { h, date, ref, leader, market: .6, n: 175, through: date,
    stocks: [
      { symbol: a, relative: .68, edge: .012, marketUp: .7, marketDown: .3, up: .54 },
      { symbol: b, relative: .46, edge: -.014, marketUp: .5, marketDown: .2, up: .38 },
    ],
    decision: { h, date, ref, choice, reason: leader === null ? "空仓" : "开仓",
      orders: leader === null ? [] : [order], reviews: [] },
  };
}

function review() {
  const p = period(3, null);
  p.decision.reason = "持仓评估";
  p.decision.reviews.push({ symbol: held, issue: "2026-12-17", entry: date,
    probability: .55, edge: .002, n: 100, through: date, sell: true });
  return p;
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "joint-journal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "joint-journal");
  const save = (rows, days = quotes(), now = clock()) => recordJoint(root, rows, days, now);
  const file = h => join(dir, date + "-" + h + ".json");
  const load = h => loadJoint(root).get(h).get(date);
  return { root, dir, save, file, load };
}

test("C5 freezes every probability and the account action as one first issue, excluding outcomes", t => {
  const { root, dir, save, file, load } = fixture(t);
  assert.deepEqual([...loadJoint(root).keys()], [1, 3, 5]);
  const expected = [period(1), review(), period(5, null)];
  expected[0].blend = {raw:.7,base:.5,weights:[.5,.25,.25]};
  const rows = structuredClone(expected);
  rows[0].stocks[0].realized = .07;
  rows[0].decision.orders[0].net = .25;
  rows[1].decision.reviews[0].price = 101;
  rows[1].decision.future = 1;
  rows[2].actual = {};
  rows[2].recordedAt = "invalid";
  save(rows);
  save([period(1, 5, 4), period(3, 2, 1), period(5)], quotes(), clock(next, "08:59"));
  assert.equal(readdirSync(dir).length, 3);
  for (const p of expected) {
    const issued = { ...p, recordedAt: clock().toISOString() };
    assert.deepEqual(load(p.h), issued);
    assert.deepEqual(JSON.parse(readFileSync(file(p.h), "utf8")), issued);
  }
});

test("C5 rejects inconsistent benchmark probabilities and weights", t => {
  const {save} = fixture(t);
  for (const weights of [[.5,.25,.5],[.2,.4,.4],[-1,2,0]]) {
    assert.throws(()=>save([{...period(3),blend:{raw:.7,base:.5,weights}}]),/预测/);
  }
});

test("C5 never backfills, drops an unselected stale stock or publishes a stale review", t => {
  const { dir, save, load } = fixture(t);
  const rows = [period(1, 5, 4), review(), period(5, 2, 1)];
  for (const now of [clock(date, "17:14"), clock(next, "09:00")]) save(rows, quotes(), now);
  for (const symbol of ["sh000300", a, b, held]) {
    for (const damage of [
      q => q.stale = true, q => q.asOf = next, q => q.source = "",
      q => q.bars[0].date = next, q => q.bars[0].close = 0, q => q.bars[0].volume = 0,
    ]) {
      const days = quotes();
      damage(days[symbol]);
      save(symbol === held ? [review()] : rows, days);
    }
  }
  assert.deepEqual(readdirSync(dir), []);
  save(rows, quotes(), clock(next, "08:59"));
  for (const p of rows) assert.deepEqual(load(p.h).decision, p.decision);
});

test("C5 rejects incoherent mixtures, future labels and mismatched orders on capture and replay", t => {
  const { dir, save, load, file } = fixture(t);
  const changes = [
    p => p.market = .61, p => p.market = 1.1, p => p.through = next, p => p.through = "2026-11-31",
    p => p.n = 0, p => p.n = -1, p => p.n = .5, p => p.stocks = [],
    p => p.stocks[0].up = .5, p => p.stocks[0].relative = 1.1, p => p.stocks[0].edge = null,
    p => p.stocks[1].marketUp = -.1, p => p.stocks[1].symbol = a, p => p.stocks[1].symbol = "sh000300",
    p => p.decision.h = 5, p => p.decision.date = next, p => p.decision.ref = next,
    p => p.decision.orders[0].symbol = held, p => p.decision.orders[0].fraction = 1.1,
    p => p.decision.choice = 8, p => p.leader = 6, p => p.leader = null,
  ];
  for (const damage of changes) {
    const p = period(3);
    damage(p);
    assert.throws(() => save([period(1), p]), /计划异常/, damage.toString());
  }
  assert.throws(() => save([period(1), period(1)]), /周期重复/);
  assert.deepEqual(readdirSync(dir), []);
  save([period(3)]);
  const issued = load(3);
  for (const damage of [...changes, p => p.recordedAt = clock(next, "09:00").toISOString()]) {
    const p = structuredClone(issued);
    damage(p);
    writeFileSync(file(3), JSON.stringify(p));
    assert.throws(() => load(3), /记录异常/, damage.toString());
  }
});
