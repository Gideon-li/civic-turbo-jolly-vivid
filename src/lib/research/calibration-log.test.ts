import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { readCalibrated, saveCalibrated, type CalibrationEntry } from "./calibration-log.server.ts";
import { readArchive } from "./forecast-archive.server.ts";
import { scoreEntries } from "./forecast-log.ts";
import type { Bar } from "./types.ts";

const symbol = "sh600519";
const dates = ["2026-10-09", "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-19"];
const bars: Bar[] = dates.map((date, i) => ({
  date, open: 100, close: 100 + i, low: 100, high: 100 + i, volume: i === 2 ? 0 : 100,
}));
const clock = (i: number, time = "17:15:00") => new Date(dates[i] + "T" + time + "+08:00");
const now = clock(6);

function entry(patch: Partial<CalibrationEntry> = {}): CalibrationEntry {
  return {
    symbol, asOf: dates[0], horizon: 1, recordedAt: clock(0).toISOString(), version: "v1", source: "issue",
    baseline: 0.47, upProbability: 0.56, selected: true, added: false, expectedReturn: null, ...patch,
  };
}

function isolatedArchive(t: TestContext) {
  const cwd = process.cwd();
  const { LOCAL_SERVER_TOKEN, NITRO_HOST } = process.env;
  const root = mkdtempSync(join(tmpdir(), "calibration-"));
  const local = join(root, ".local"), dir = join(local, "calibrated");
  t.after(() => {
    process.chdir(cwd);
    for (const [key, value] of Object.entries({ LOCAL_SERVER_TOKEN, NITRO_HOST })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    if (existsSync(dir)) {
      for (const name of readdirSync(dir)) rmSync(join(dir, name));
      rmdirSync(dir);
    }
    if (existsSync(local)) rmdirSync(local);
    rmdirSync(root);
  });
  process.chdir(root);
  process.env.NITRO_HOST = "127.0.0.1";
  process.env.LOCAL_SERVER_TOKEN = "test-only";
  return join(dir, symbol + ".json");
}

test("only a managed local process reads or writes, isolated from the regular journal and other symbols", t => {
  const file = isolatedArchive(t);
  delete process.env.LOCAL_SERVER_TOKEN;
  saveCalibrated(symbol, [entry()], bars, "ignored", now);
  assert.equal(existsSync(file), false);
  process.env.LOCAL_SERVER_TOKEN = "test-only";
  const added = entry({ symbol: "sh600009", added: true });
  for (const row of [entry(), added]) saveCalibrated(row.symbol, [row], bars, "issue", clock(0));
  assert.deepEqual(readCalibrated(), [entry(), added]);
  assert.deepEqual(readArchive(), []);
  process.env.NITRO_HOST = "0.0.0.0";
  assert.deepEqual(readCalibrated(), []);
  saveCalibrated(symbol, [], bars, "ignored", now);
  process.env.NITRO_HOST = "127.0.0.1";
  assert.deepEqual(readCalibrated(), [entry(), added]);
  saveCalibrated(symbol, [], bars, "settle", now);
  const rows = readCalibrated();
  assert.equal(rows[0].outcome?.date, dates[1]);
  assert.deepEqual(rows[1], added);
});

test("settle 1/3/5 positive-volume sessions at 17:15 Shanghai time, using the same adjusted series", t => {
  isolatedArchive(t);
  const rows = ([1, 3, 5] as const).map(horizon => entry({ horizon, basePrice: 200 }));
  saveCalibrated(symbol, rows, bars, "issue", clock(0));
  assert.deepEqual(readCalibrated(), rows);
  for (const [index, day] of [1, 4, 6].entries()) {
    saveCalibrated(symbol, [], bars, "intraday", clock(day, "17:14:59"));
    assert.equal(readCalibrated().filter(r => r.outcome).length, index);
    saveCalibrated(symbol, [], bars, "close", clock(day));
    assert.deepEqual(readCalibrated()[index], {
      ...rows[index],
      outcome: { date: dates[day], actualReturn: bars[day].close / 100 - 1, source: "close",
        late: false, confirmedAt: clock(day).toISOString() },
    });
  }
});

test("freeze first prediction and settlement, flag late versions at the first session's 09:00 cutoff", t => {
  const file = isolatedArchive(t);
  const first = entry({ horizon: 3, recordedAt: clock(1, "08:59:59").toISOString() });
  const late = { ...first, recordedAt: clock(1, "09:00:00").toISOString(), version: "v2" };
  const overwrite = { ...first, baseline: 0.96, upProbability: 0.12, selected: false };
  saveCalibrated(symbol, [first, overwrite, late], bars, "issue", clock(1, "09:00:00"));
  saveCalibrated(symbol, [overwrite], bars.slice(1), "missing origin", now);
  assert.deepEqual(readCalibrated(), [first, late]);
  saveCalibrated(symbol, [], bars, "close", now);
  const content = readFileSync(file, "utf8"), rows = readCalibrated();
  assert.deepEqual(rows.map(r => r.outcome?.late), [false, true]);
  assert.equal(scoreEntries(rows).count, 1);
  assert.equal(scoreEntries(rows).accuracy, 1);
  assert.equal(scoreEntries(rows, "baseline").accuracy, 0);
  saveCalibrated(symbol, [overwrite], bars.map(b => ({ ...b, close: 100 })), "revision", now);
  assert.equal(readFileSync(file, "utf8"), content);
});

test("invalid additions and damaged daily series cannot change a pending prediction", t => {
  const file = isolatedArchive(t);
  saveCalibrated(symbol, [entry()], bars, "issue", clock(0));
  const content = readFileSync(file, "utf8");
  const outcome = { date: dates[1], actualReturn: 0.01, source: "fake", late: false, confirmedAt: now.toISOString() };
  for (const patch of [
    { symbol: "sh600009" }, { added: true }, { version: " " }, { source: "" }, { baseline: NaN },
    { upProbability: 1.1 }, { expectedReturn: Infinity }, { outcome }, { asOf: "2026-09-31" },
    { recordedAt: "2026-10-09T18:00:00" }, { recordedAt: "2026-10-09T17:14:59+08:00" },
    { recordedAt: "2026-10-19T17:15:01+08:00" }, { asOf: "2026-02-27", recordedAt: "2026-02-29T18:15:00Z" },
  ]) assert.throws(() => saveCalibrated(symbol, [entry(patch)], bars, "close", now));
  for (const unknown of ["hk00700", "../sh600519", "sh000300"]) {
    assert.throws(() => saveCalibrated(unknown, [], bars, "close", now));
  }
  for (const patch of [{ date: dates[0] }, { date: "unknown" }, { close: 0 }, { close: NaN }, { volume: -1 }]) {
    const broken = bars.map((b, i) => i === 1 ? { ...b, ...patch } : b);
    assert.throws(() => saveCalibrated(symbol, [], broken, "close", now));
  }
  assert.throws(() => saveCalibrated(symbol, [], bars, "", now));
  assert.throws(() => saveCalibrated(symbol, [], bars, "close", new Date(NaN)));
  assert.equal(readFileSync(file, "utf8"), content);
});

test("preserve malformed files, duplicate keys and invalid confirmations byte for byte", t => {
  const file = isolatedArchive(t);
  saveCalibrated(symbol, [entry()], bars, "close", now);
  const outcome = readCalibrated()[0].outcome!;
  const broken = [
    "{", "{}", "[null]", JSON.stringify([entry(), entry({ selected: false })]),
    JSON.stringify([entry({ baseline: -0.1 })]), JSON.stringify([entry({ symbol: "sh600009" })]),
    ...[{ date: dates[0] }, { confirmedAt: clock(1, "17:14:59").toISOString() }, { late: undefined }, { actualReturn: NaN }]
      .map(patch => JSON.stringify([{ ...entry(), outcome: { ...outcome, ...patch } }])),
  ];
  for (const contents of broken) {
    writeFileSync(file, contents);
    assert.throws(() => readCalibrated());
    assert.throws(() => saveCalibrated(symbol, [entry()], bars, "close", now));
    assert.equal(readFileSync(file, "utf8"), contents);
  }
});
