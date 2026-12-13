import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readArchive, updateArchive } from "./forecast-archive.server.ts";
import { calibration, reconcile, scoreEntries, type ForecastEntry } from "./forecast-log.ts";
import type { Bar } from "./types.ts";

const symbol = "sh600519";
const confirmation = new Date("2026-10-22T19:00:00+08:00");
test("calibration groups the original probability, including exact boundaries, with empty groups left unscored", () => {
  const bins = calibration([1, 0.6, 0.55, 0.5, 0.45, 0.44999, 0, NaN, -0.1, 1.1]
    .map((probability, i) => ({ probability, up: i % 2 === 0 })));
  assert.deepEqual(bins.map(b => b.total), [2, 1, 1, 1, 2]);
  assert.deepEqual(bins.map(b => b.rises), [1, 1, 0, 1, 1]);
  assert.equal(bins[0].mean, 0.8);
  assert.ok(calibration([]).every(b => b.total === 0 && b.mean === null));
});

function signal(changes: Partial<ForecastEntry> = {}): ForecastEntry {
  return {
    symbol, horizon: 3, version: "v1", source: "original series",
    asOf: "2026-10-09", recordedAt: "2026-10-10T12:28:32+08:00",
    upProbability: 0.75, expectedReturn: 0.01, basePrice: 100, ...changes,
  };
}

// The valid-session series need not be continuous in calendar time.
const bars: Bar[] = [80, 80, 81, 84, 83, 76].map((close, i) => ({
  date: ["2026-10-09", "2026-10-12", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-19"][i],
  open: close, close, high: close, low: close, volume: 100,
}));

test("first signal wins on repeated capture but another model, session or horizon has its own record", () => {
  const initial = signal();
  const replacement = signal({ upProbability: 0.1, recordedAt: "2026-10-11T07:00:00Z" });
  const other = [signal({ version: "v2" }), signal({ horizon: 5 }),
    signal({ asOf: "2026-10-12", recordedAt: "2026-10-12T12:00:00Z" })];
  const first = reconcile([], [initial, replacement], [], "", confirmation);
  assert.deepEqual(first, [initial]);
  assert.deepEqual(reconcile(first, [replacement, ...other], [], "", confirmation), [initial, ...other]);
});

test("settlement needs the exact origin and enough stock sessions, then uses two closes from one adjusted series", () => {
  const initial = signal();
  for (const partial of [bars.slice(1), bars.slice(0, 3), bars.map((b, i) => i === 3 ? { ...b, close: 0 } : b)]) {
    assert.deepEqual(reconcile([initial], [], partial, "revised", confirmation), [initial]);
  }
  const settled = reconcile([initial, signal({ horizon: 5 })], [], bars, "revised", confirmation);
  assert.equal(initial.outcome, undefined);
  assert.equal(settled[0].basePrice, 100);
  assert.deepEqual(settled[0].outcome, {
    date: "2026-10-15", actualReturn: 84 / 80 - 1, late: false,
    source: "revised", confirmedAt: confirmation.toISOString(),
  });
  assert.equal(settled[1].outcome?.date, "2026-10-19");
  assert.equal(settled[1].outcome?.actualReturn, 76 / 80 - 1);
  const snapshot = structuredClone(settled);
  const revision = bars.map((b, i) => i === 3 ? { ...b, close: 70 } : b);
  assert.deepEqual(reconcile(settled, [signal({ upProbability: 0.2 })], revision, "revision 2",
    new Date("2026-10-23T19:00:00+08:00")), snapshot);
});

test("late cutoff is the first subsequent session at 09:00 Beijing, not the horizon target", () => {
  const rows = reconcile([], [
    signal({ version: "early", recordedAt: "2026-10-12T00:59:59.999Z" }),
    signal({ version: "boundary", recordedAt: "2026-10-12T09:00:00+08:00" }),
    signal({ version: "late", recordedAt: "2026-10-14T08:00:00+08:00" }),
  ], bars, "fixture", confirmation);
  assert.deepEqual(rows.map((row) => row.outcome?.late), [false, true, true]);
  assert.equal(scoreEntries([...rows, signal({ version: "pending" })]).count, 1);
});

test("paired scores use only available predictions, exclude late and pending rows and treat flat closes as non-up", () => {
  const scored = reconcile([], [
    signal({ horizon: 1, upProbability: 0.5, baseline: 0.25 }), // flat, new model incorrectly bullish
    signal({ horizon: 3, baseline: 0.25, withEvents: 0.5 }), // positive
    signal({ horizon: 5, upProbability: 0.25, legacy: true }), // negative, no comparator
    signal({ horizon: 5, version: "late", recordedAt: "2026-10-14T08:00:00Z", baseline: 0.9, withEvents: 0.2 }),
  ], bars, "fixture", confirmation);
  const rows = [...scored, signal({ version: "pending", baseline: 0.5, withEvents: 0.8 })];
  assert.deepEqual(scoreEntries(rows), {
    count: 3, hits: 2, bullish: 2, bullishHits: 1, rises: 1,
    accuracy: 2 / 3, precision: 0.5, brier: (0.25 + 0.0625 + 0.0625) / 3,
  });
  const matched = rows.filter((r) => r.baseline !== undefined);
  assert.equal(scoreEntries(matched).count, 2);
  const baseline = scoreEntries(rows, "baseline");
  assert.equal(baseline.count, 2);
  assert.equal(baseline.precision, null);
  assert.equal(baseline.accuracy, 0.5);
  assert.equal(baseline.brier, 0.3125);
  assert.equal(scoreEntries(rows, "withEvents").count, 1);
  assert.equal(scoreEntries(rows, "withEvents").accuracy, 1);
  const empty = scoreEntries([rows.at(-1)!]);
  assert.equal(empty.accuracy, null);
  assert.equal(empty.brier, null);
});

test("managed archive merges legacy rows once, survives reloads, and preserves unreadable originals", (t) => {
  const original = process.cwd();
  const folder = mkdtempSync(join(tmpdir(), "forecast-log-test-"));
  const local = join(folder, ".local");
  const files = join(local, "forecasts");
  const legacy = join(local, "forecast-legacy.json");
  const stored = join(files, symbol + ".json");
  const { LOCAL_SERVER_TOKEN, NITRO_HOST } = process.env;
  t.after(() => {
    process.chdir(original);
    for (const [key, value] of Object.entries({ LOCAL_SERVER_TOKEN, NITRO_HOST })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(stored, { force: true });
    rmSync(legacy, { force: true });
    rmdirSync(files);
    rmdirSync(local);
    rmdirSync(folder);
  });
  process.chdir(folder);
  mkdirSync(files, { recursive: true });
  process.env.NITRO_HOST = "127.0.0.1";
  delete process.env.LOCAL_SERVER_TOKEN;
  assert.equal(updateArchive(symbol, [signal()], bars, "fixture"), false);
  process.env.LOCAL_SERVER_TOKEN = "local-test-only";
  writeFileSync(legacy, JSON.stringify([signal(), signal({ symbol: "sz000001" })]));
  updateArchive(symbol, [signal({ version: "v2" })], bars.slice(0, 2), "fixture", confirmation);
  assert.deepEqual(readArchive(), [signal({ legacy: true }), signal({ version: "v2" })]);
  updateArchive(symbol, [], bars, "fixture", confirmation);
  const settled = readArchive();
  assert.equal(settled.length, 2);
  assert.ok(settled.every((r) => r.outcome?.date === "2026-10-15"));
  updateArchive(symbol, [signal({ version: "v2", upProbability: 0.2 })], bars, "changed");
  assert.deepEqual(readArchive(), settled);
  process.env.NITRO_HOST = "0.0.0.0";
  assert.deepEqual(readArchive(), []);
  process.env.NITRO_HOST = "127.0.0.1";
  writeFileSync(stored, "invalid JSON");
  assert.throws(() => updateArchive(symbol, [signal()], bars, "fixture"));
  assert.equal(readFileSync(stored, "utf8"), "invalid JSON");
});
