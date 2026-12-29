import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCross, recordCross } from "./cross-journal.mjs";

const dates = ["2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"];
const market = "sh000300";
const symbols = ["sh600009", "sh600011", "sh600019", "sh600025", "sh600028", "sh600029",
  "sh600030", "sh600031", "sh600036", "sh600048", "sh600104", "sh600150"];
const weights = [.25, .25, 0, 0, 0, .5];
const period = h => ({
  h, date: dates[0], ref: dates[h], weights,
  signals: symbols.map((symbol, i) => {
    // The tenth and eleventh displayed probabilities both round to 50%.
    const p = i === 10 ? .50000000001 : i === 9 ? .5 : .59 - i / 100;
    return { symbol, probs: [p, p, .2, .7, .3, p, p], selected: i < 9 || i === 10,
      original: i / 12, momentum: i - 6, features: "never persist" };
  }),
});
const initial = [1, 3, 5].map(period);
const clock = (i, time = "17:15") => new Date(dates[i] + "T" + time + ":00+08:00");
const quotes = (sequence = dates.slice(0, 1)) =>
  Object.fromEntries([market, ...symbols].map((symbol, k) => [symbol, {
    asOf: sequence.at(-1), source: "daily", stale: false,
    bars: sequence.map((date, i) => ({ date, close: 100 + (k - 1) * i, volume: 50 })),
  }]));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "cross-journal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "cross-journal");
  const save = (periods = initial, days = quotes(), now = clock(0)) => recordCross(root, periods, days, now);
  const file = (h, suffix = "") => join(dir, dates[0] + "-" + h + suffix + ".json");
  const call = (h, i) => loadCross(root).get(h).get(dates[0] + "/" + symbols[i]);
  return { root, dir, file, call, save };
}

test("C1 freezes the complete pool, unrounded order, both controls and first weights", t => {
  const { root, dir, file, call, save } = fixture(t);
  assert.deepEqual([...loadCross(root).keys()], [1, 3, 5]);
  save();
  assert.deepEqual(readdirSync(root), ["cross-journal"]);
  assert.equal(readdirSync(dir).length, 3);
  for (const h of [1, 3, 5]) {
    const raw = JSON.parse(readFileSync(file(h), "utf8"));
    assert.equal(raw.benchmark, market);
    assert.equal(raw.signals.length, 12);
    assert.equal(raw.signals[0].features, undefined);
    assert.equal(raw.signals.filter(s => s.selected).length, 10);
    assert.deepEqual(call(h, 9), { ref: dates[h], weights, original: 9 / 12, momentum: 3,
      probs: [.5, .5, .2, .7, .3, .5, .5], selected: false });
    assert.equal(call(h, 10).selected, true);
  }
  const archived = readFileSync(file(1), "utf8");
  const revised = period(1);
  revised.weights = [1, 0, 0, 0, 0, 0];
  revised.signals[0].original = .98;
  revised.signals[0].momentum = -.7;
  revised.signals[0].probs[0] = revised.signals[0].probs[6] = .61;
  save([revised]);
  assert.equal(readFileSync(file(1), "utf8"), archived);
});

test("C1 breaks ties by ticker but selects nobody when all scores are identical", t => {
  const { save, call } = fixture(t);
  const exact = period(1), flat = period(3);
  exact.signals[10].probs = exact.signals[9].probs;
  exact.signals[9].selected = true;
  exact.signals[10].selected = false;
  exact.signals.reverse();
  for (const s of flat.signals) {
    s.probs = Array(7).fill(.6);
    s.selected = false;
  }
  save([exact, flat]);
  assert.equal(call(1, 9).selected, true);
  assert.equal(call(1, 10).selected, false);
  assert.equal(call(3, 0).selected, false);
});

test("C1 never backfills after the next weekday opens or promotes stale members", t => {
  const { dir, save } = fixture(t);
  assert.throws(() => save(initial, quotes(), new Date(NaN)), /时钟/);
  save(initial, quotes(), clock(0, "17:14"));
  save(initial, quotes(), clock(1, "09:00"));
  save(initial, quotes(), clock(1, "10:40"));
  for (const sym of [market, symbols[0], symbols[11]]) {
    const stale = quotes();
    stale[sym].stale = true;
    save(initial, stale);
    const empty = quotes();
    empty[sym].bars[0].volume = 0;
    save(initial, empty);
  }
  assert.deepEqual(readdirSync(dir), []);
  save(initial, quotes(), clock(1, "08:59"));
  assert.equal(readdirSync(dir).length, 3);
});

test("C1 settles only when both daily paths are complete, including intermediate sessions", t => {
  const { save, file, call } = fixture(t);
  save();
  const data = quotes(dates);
  save([], data, clock(1, "17:14"));
  assert.equal(call(1, 0).excess, undefined);
  data[market].bars[2].volume = 0;
  save([], data, clock(5));
  assert.equal(call(1, 0).target, dates[1]);
  assert.equal(call(3, 0).target, undefined);
  assert.equal(call(5, 0).target, undefined);
  data[market].bars[2].volume = 100;
  data[symbols[0]].bars[2].volume = 0;
  data[symbols[1]].bars.splice(1, 1);
  data[symbols[2]].stale = true;
  save([], data, clock(5));
  for (const h of [3, 5]) {
    for (const i of [0, 1, 2]) assert.equal(call(h, i).excess, undefined);
    assert.equal(call(h, 3).target, dates[h]);
    assert.equal(call(h, 3).excess, (100 + 3 * h) / 100 - (100 - h) / 100);
  }
  const updated = quotes(dates);
  updated[market].bars[3].close = 120;
  updated[symbols[0]].bars[3].close = 99;
  updated[symbols[1]].bars[3].close = 97;
  updated[symbols[2]].bars[3].close = 96;
  updated[symbols[3]].bars[3].close = 105;
  save([], updated, clock(5));
  // The index return was already frozen at -3%. A fall of 1% beats it.
  assert.equal(call(3, 0).excess, .99 - .97);
  assert.equal(call(3, 1).excess, 0);
  assert.equal(call(3, 2).excess, .96 - .97);
  assert.equal(call(3, 3).excess, 1.09 - .97);
  const raw = readFileSync(file(3, ".outcomes"), "utf8");
  save([], quotes(dates), clock(5));
  assert.equal(readFileSync(file(3, ".outcomes"), "utf8"), raw);
});

test("C1 uses actual benchmark sessions and refuses to combine conflicting targets", t => {
  const { save, call } = fixture(t);
  save();
  const shifted = quotes([dates[0], ...dates.slice(2)]);
  shifted[symbols[0]].stale = true;
  save([], shifted, clock(5));
  assert.equal(call(1, 1).ref, dates[1]);
  assert.equal(call(1, 1).target, dates[2]);
  assert.equal(call(1, 0).target, undefined);
  save([], quotes(dates), clock(5));
  assert.equal(call(1, 0).excess, undefined);
  shifted[symbols[0]].stale = false;
  save([], shifted, clock(5));
  assert.equal(call(1, 0).target, dates[2]);
});

test("C1 refuses corrupt calls, inconsistent rankings and unmatched archived outcomes", t => {
  const { root, dir, file, save } = fixture(t);
  for (const damage of [
    p => p.weights.pop(), p => p.weights.fill(0), p => p.weights.fill(Infinity),
    p => p.signals[0].probs.pop(), p => p.signals[2].probs[0] = .1, p => p.signals[0].probs[3] = NaN,
    p => p.signals[0].original = 1.2, p => p.signals[0].momentum = Infinity,
    p => p.signals[10].selected = false, p => p.signals[0].symbol = market,
    p => p.signals.push(p.signals[0]),
  ]) {
    const broken = structuredClone(initial);
    damage(broken[1]);
    assert.throws(() => save(broken), /预测数据/);
  }
  assert.throws(() => save([period(1), period(1)]), /周期重复/);
  assert.deepEqual(readdirSync(dir), []);
  const outcome = file(3, ".outcomes");
  writeFileSync(outcome, "{}");
  assert.throws(() => loadCross(root), /缺少首发/);
  rmSync(outcome);
  save();
  save([], quotes(dates), clock(5));
  const archive = JSON.parse(readFileSync(outcome, "utf8"));
  archive[symbols[1]].price.date = dates[4];
  writeFileSync(outcome, JSON.stringify(archive));
  assert.throws(() => loadCross(root), /结算/);
  delete archive[market];
  writeFileSync(outcome, JSON.stringify(archive));
  assert.throws(() => loadCross(root), /结算/);
  writeFileSync(file(3), "{}");
  assert.throws(() => loadCross(root), /首发/);
});
