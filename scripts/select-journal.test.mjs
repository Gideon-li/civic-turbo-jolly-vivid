import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { screen, selectLive } from "../src/lib/research/select-race.ts";
import { loadSelect, recordSelect } from "./select-journal.mjs";

const dates = ["2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"];
const market = "sh000300";
// Three sectors with three members each. The third sector has no dispersion.
const symbols = ["sh600009", "sh600029", "sh601006", "sh688008", "sh688012", "sh688099",
  "sh601288", "sh601398", "sh601939"];
const scores = [.65, .60, .35, .55, .45, .41, .49, .49, .49];
const clock = (i, time = "17:15") => new Date(dates[i] + "T" + time + ":00+08:00");
const quotes = (sequence = dates.slice(0, 1)) =>
  Object.fromEntries([market, ...symbols].map((symbol, k) => [symbol, {
    asOf: sequence.at(-1), source: "daily", stale: false,
    bars: sequence.map((date, i) => ({ date, close: 100 + (k - 2) * i, volume: 50 })),
  }]));

function period(h, threshold = .54, weights = [.25, .25, 0, 0, 0, .5]) {
  const date = dates[0], ref = dates[h];
  const rows = symbols.map((symbol, i) => {
    const p = scores[i];
    return { symbol, date, target: ref, excess: null, original: .52, momentum: i - 3,
      probs: [p - .02, p + .02, .1, .52, .49, p, .45 + i * .03] };
  });
  return { date, ref, h, key: "rotation", weights, threshold, signals: screen(rows, weights, threshold) };
}
const initial = () => [period(1), period(3, .56), period(5, null)];
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "select-journal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "select-journal");
  const save = (periods = initial(), days = quotes(), now = clock(0)) => recordSelect(root, periods, days, now);
  const file = (h, suffix = "") => join(dir, dates[0] + "-" + h + suffix + ".json");
  const call = h => loadSelect(root).get(h).get(dates[0]);
  return { root, dir, file, call, save };
}

test("C2 freezes the original regime, gate, weights and full screened pool, including abstentions", t => {
  const { root, dir, file, call, save } = fixture(t);
  assert.deepEqual([...loadSelect(root).keys()], [1, 3, 5]);
  save();
  assert.equal(readdirSync(dir).length, 3);
  for (const original of initial()) {
    const issued = call(original.h);
    assert.deepEqual(issued, { ...original, recordedAt: clock(0).toISOString() });
    const raw = JSON.parse(readFileSync(file(original.h), "utf8"));
    assert.equal(raw.benchmark, market);
    assert.ok(raw.signals.every(s => s.source === "daily" && !("excess" in s)));
  }
  const picks = h => call(h).signals.filter(s => s.selected).map(s => s.symbol);
  assert.deepEqual(picks(1), [symbols[0], symbols[3]]);
  assert.deepEqual(picks(3), [symbols[0]]);
  assert.deepEqual(picks(5), []);
  assert.equal(call(1).signals[1].reason, "同行已有入选");
  assert.equal(call(1).signals[6].neutralRank, null);
  const before = [1, 3, 5].map(h => readFileSync(file(h), "utf8"));
  const revised = [1, 3, 5].map(h => ({ ...period(h, .50, [1, 0, 0, 0, 0, 0]), key: "bull" }));
  save(revised, quotes(), clock(0, "18:00"));
  assert.deepEqual([1, 3, 5].map(h => readFileSync(file(h), "utf8")), before);
});

test("C2 rejects early or late issuance and skips the whole pool for stale controls or benchmark", t => {
  const { dir, save } = fixture(t);
  assert.throws(() => save(initial(), quotes(), new Date(NaN)), /时钟/);
  save(initial(), quotes(), clock(0, "17:14"));
  save(initial(), quotes(), clock(1, "09:00"));
  save(initial(), quotes(dates.slice(0, 2)), clock(1));
  for (const symbol of [market, symbols[0], symbols[1], symbols[6]]) {
    for (const damage of [
      q => q.stale = true, q => q.asOf = dates[1], q => q.source = "",
      q => q.bars[0].volume = 0, q => q.bars[0].date = dates[1],
    ]) {
      const days = quotes();
      damage(days[symbol]);
      save(initial(), days);
    }
  }
  assert.deepEqual(readdirSync(dir), []);
  save(initial(), quotes(), clock(1, "08:59"));
  assert.equal(readdirSync(dir).length, 3);
});

test("C2 settles by horizon at the close and retains the controls even on an abstention", t => {
  const { root, save, call } = fixture(t);
  save();
  save([], quotes(dates), clock(1, "17:14"));
  assert.equal(call(1).target, undefined);
  assert.ok(call(1).signals.every(s => s.excess === null));
  for (const h of [1, 3, 5]) {
    save([], quotes(dates), clock(h));
    assert.equal(call(h).target, dates[h]);
    for (const [i, row] of call(h).signals.entries())
      assert.equal(row.excess, (100 + (i - 1) * h) / 100 - (100 - 2 * h) / 100);
    if (h < 5) assert.equal(call(h + 2).target, undefined);
  }
  const calls = loadSelect(root);
  const empty = selectLive(calls.get(5), dates[5]);
  assert.equal(empty.dates, 1);
  assert.equal(empty.issued, 0);
  assert.equal(empty.settled.models[0].rate, null);
  assert.equal(empty.settled.shadow[0].n, 2);
  assert.deepEqual(empty.bySymbol, {});
  assert.equal(selectLive(calls.get(1), dates[0]).settled.models[0].rate, null);
  assert.equal(selectLive(calls.get(1), dates[1]).settled.models[0].rate, 1);
});

test("C2 waits for complete paths and only fills gaps without revising confirmed returns", t => {
  const { save, call, file } = fixture(t);
  save();
  const days = quotes(dates);
  days[market].stale = true;
  save([], days, clock(5));
  assert.equal(call(1).target, undefined);
  days[market].stale = false;
  days[market].bars[2].volume = 0;
  save([], days, clock(5));
  assert.equal(call(1).target, dates[1]);
  assert.equal(call(3).target, undefined);
  days[market].bars[2].volume = 50;
  days[symbols[0]].bars[2].volume = 0;
  days[symbols[1]].bars.splice(1, 1);
  days[symbols[2]].stale = true;
  save([], days, clock(5));
  const rows = call(3).signals;
  assert.ok(rows.slice(0, 3).every(row => row.excess === null));
  assert.equal(rows[3].excess, 1.06 - .94);
  const revised = quotes(dates);
  revised[market].bars[3].close = 120;
  revised[symbols[0]].bars[3].close = 93;
  revised[symbols[1]].bars[3].close = 94;
  revised[symbols[3]].bars[3].close = 108;
  save([], revised, clock(5));
  assert.deepEqual(call(3).signals.slice(0, 4).map(r => r.excess), [.93 - .94, 0, 1.03 - .94, 1.06 - .94]);
  const before = readFileSync(file(3, ".outcomes"), "utf8");
  save([], quotes(dates), clock(5));
  assert.equal(readFileSync(file(3, ".outcomes"), "utf8"), before);
});

test("C2 uses the observed index sessions and never mixes two settlement calendars", t => {
  const { save, call } = fixture(t);
  save();
  const shifted = quotes([dates[0], ...dates.slice(2)]);
  shifted[symbols[0]].stale = true;
  save([], shifted, clock(5));
  assert.equal(call(1).ref, dates[1]);
  assert.equal(call(1).target, dates[2]);
  assert.equal(call(1).signals[0].excess, null);
  save([], quotes(dates), clock(5));
  assert.equal(call(1).signals[0].excess, null);
  shifted[symbols[0]].stale = false;
  save([], shifted, clock(5));
  assert.equal(call(1).signals[0].excess, .99 - .98);
});

test("C2 refuses invalid inputs and contradictory screening decisions before writing any calls", t => {
  const { dir, save } = fixture(t);
  for (const damage of [
    p => p.key = "unknown", p => p.threshold = .53, p => p.weights.pop(), p => p.weights.fill(0),
    p => p.signals[0].probs[0] = NaN, p => p.signals[0].probs.pop(), p => p.signals[0].p = .8,
    p => p.signals[0].base = 1.1, p => p.signals[0].symbol = market, p => p.signals.push(p.signals[0]),
    p => p.signals[0].votes++, p => p.signals[0].edge = .04, p => p.signals[0].peerMean = .1,
    p => p.signals[0].peerRank = 2, p => p.signals[0].neutralRank = null,
    p => p.signals[1].regimeRank = null, p => p.signals[1].baseRank = null,
    p => p.signals[0].selected = false, p => p.signals[1].selected = true,
  ]) {
    const periods = initial();
    damage(periods[1]);
    assert.throws(() => save(periods), /预测数据/, damage.toString());
  }
  assert.throws(() => save([period(1), period(1)]), /周期重复/);
  assert.deepEqual(readdirSync(dir), []);
});

test("C2 refuses orphan outcomes, mismatched dates, missing benchmark or tampered selections", t => {
  const { root, file, save } = fixture(t);
  const outcome = file(3, ".outcomes");
  save([]);
  writeFileSync(outcome, "{}");
  assert.throws(() => loadSelect(root), /缺少首发/);
  rmSync(outcome);
  save();
  save([], quotes(dates), clock(5));
  const stored = JSON.parse(readFileSync(outcome, "utf8"));
  stored[symbols[0]].price.date = dates[4];
  writeFileSync(outcome, JSON.stringify(stored));
  assert.throws(() => loadSelect(root), /结算/);
  stored[symbols[0]].price.date = dates[3];
  delete stored[market];
  writeFileSync(outcome, JSON.stringify(stored));
  assert.throws(() => loadSelect(root), /结算/);
  rmSync(outcome);
  const batch = JSON.parse(readFileSync(file(3), "utf8"));
  batch.signals[0].selected = false;
  writeFileSync(file(3), JSON.stringify(batch));
  assert.throws(() => loadSelect(root), /首发/);
});
