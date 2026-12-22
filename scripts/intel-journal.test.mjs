import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadBoostCalls, recordBoost } from "./boost-journal.mjs";

const date = "2026-12-18", ref = "2026-12-21", symbol = "sh600519";
const issuance = new Date(date + "T17:30:00+08:00");
const settlement = new Date(ref + "T17:30:00+08:00");
const forecast = (p, weights) => ({ h: 1, date, ref, weights, signals: [{ symbol, probs: Array(7).fill(p) }] });
const b1 = forecast(.35, [.2, .2, .2, .2, .2]);
const b2 = forecast(.65, [.4, 0, 0, .3, .3]);
const quotes = end => Object.fromEntries([symbol, "sh000300"].map(ticker => [ticker, {
  asOf: end ? ref : date, source: "日线", stale: false,
  bars: [{ date, close: 100, volume: 20 }, ...(end ? [{ date: ref, close: end, volume: 20 }] : [])],
}]));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "intel-journal-"));
  t.after(() => rmSync(root, { recursive: true }));
  const file = dir => join(root, dir, date + "-1.json");
  const call = version => loadBoostCalls(root, version).get(1).get(date + "/" + symbol);
  return { root, file, call };
}

test("B2 first calls and results do not rewrite or settle B1 on the same ticker and day", t => {
  const { root, file, call } = fixture(t);
  recordBoost(root, [b1], quotes(), issuance);
  assert.equal(call("B2"), undefined);
  const original = readFileSync(file("boost-journal"), "utf8");
  const issued = recordBoost(root, [b2], quotes(), issuance, "B2");
  assert.equal(issued[1].issued, 1);
  const frozen = readFileSync(file("intel-journal"), "utf8");
  assert.equal(JSON.parse(frozen).version, "B2");
  recordBoost(root, [b1], quotes(), new Date(ref + "T08:59:00+08:00"), "B2");
  assert.equal(readFileSync(file("intel-journal"), "utf8"), frozen);
  assert.deepEqual(call("B2"), { probs: b2.signals[0].probs, weights: b2.weights });
  const scored = recordBoost(root, [], quotes(105), settlement, "B2");
  assert.deepEqual(scored[1].hits, Array(7).fill(1));
  assert.equal(call("B2").up, true);
  assert.equal(call("B2").target, ref);
  assert.equal(readFileSync(file("boost-journal"), "utf8"), original);
  assert.deepEqual(call(), { probs: b1.signals[0].probs, weights: b1.weights });
  assert.deepEqual(call(), call("B1"));
  assert.deepEqual(recordBoost(root, [], quotes(105), settlement)[1].hits, Array(7).fill(0));
  assert.deepEqual(recordBoost(root, [], quotes(90), settlement, "B2"), scored);
  assert.equal(call("B1").up, true);
});

test("a missed B2 issuance window cannot inherit B1 predictions or count a historical replay", t => {
  const { root, call } = fixture(t);
  recordBoost(root, [b1], quotes(), issuance);
  for (const stamp of [date + "T17:14", ref + "T09:00", ref + "T17:30"]) {
    const result = recordBoost(root, [b2], quotes(), new Date(stamp + ":00+08:00"), "B2");
    assert.equal(result[1].issued, 0);
  }
  assert.equal(recordBoost(root, [b2], quotes(95), settlement, "B2")[1].n, 0);
  assert.equal(call("B2"), undefined);
  assert.deepEqual(readdirSync(join(root, "intel-journal")), []);
  assert.equal(recordBoost(root, [], quotes(95), settlement)[1].n, 1);
});

test("unknown versions and misplaced batches are rejected before they can contaminate feedback", t => {
  const { root, file, call } = fixture(t);
  for (const invalid of [null, "", "B3", "../boost-journal", "toString"]) {
    assert.throws(() => recordBoost(root, [b2], quotes(), issuance, invalid), /版本/);
    assert.throws(() => loadBoostCalls(root, invalid), /版本/);
  }
  assert.deepEqual(readdirSync(root), []);
  recordBoost(root, [b1], quotes(), issuance);
  recordBoost(root, [], quotes(), issuance, "B2");
  copyFileSync(file("boost-journal"), file("intel-journal"));
  assert.throws(() => call("B2"), /首发/);
  assert.throws(() => recordBoost(root, [], quotes(95), settlement, "B2"), /首发/);
  assert.equal(call("B1").up, undefined);
});
