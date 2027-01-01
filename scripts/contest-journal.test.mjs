import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { journal, legacyJournal } from "./contest-journal.mjs";
import { chartVersion } from "./research-journal.mjs";

const symbols = Object.keys(JSON.parse(readFileSync(new URL("../src/lib/research/listings.json", import.meta.url), "utf8"))).sort();
const friday = "2026-12-18", monday = "2026-12-21";
const sessions = [friday, monday, "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"];
const local = stamp => new Date(stamp + ":00+08:00");
const candle = (date, close = 100) => ({ date, close, volume: 1000 });
const signals = symbols.map((symbol, i) => ({
  symbol, scores: [1 - i / symbols.length, i / symbols.length, 0.5, 0.49, 0.1, 0.01, 0.7],
}));
function feed(dates) {
  const days = {}, months = {};
  for (const symbol of ["sh000300", ...symbols]) {
    const bars = dates.map(date => candle(date));
    days[symbol] = { bars, asOf: dates.at(-1), source: "原始行情", stale: false };
    months[symbol] = bars;
  }
  return { days, months };
}
function start(t) {
  const root = mkdtempSync(join(tmpdir(), "contest-journal-"));
  t.after(() => rmSync(root, { recursive: true }));
  return (date, feed, results = []) => journal(root, {
    asOf: feed.days.sh000300.asOf, version: "A1", chartVersion, results,
  }, feed.days, feed.months, local(date));
}
const forecasts = [1, 3, 5].map(h => ({ h, date: friday, ref: sessions[h], signals }));

test("captures full cohorts from Shanghai 17:15 through weekend until Monday 09:00", t => {
  const first = start(t), feed1 = feed([friday]);
  assert.deepEqual(first("2026-12-18T17:14", feed1, forecasts), []);
  assert.deepEqual(first("2026-12-18T17:15", feed1, [{ ...forecasts[0], signals: signals.slice(1) }]), []);
  const rows = first("2026-12-19T10:00", feed1, forecasts);
  assert.deepEqual(rows.map(r => r.h), [1, 3, 5]);
  assert.equal(rows[0].recordedAt, "2026-12-19T02:00:00.000Z");
  assert.equal(rows[0].count, 120);
  assert.equal(rows[0].resolved, 0);
  for (const k of ["accuracy", "top10", "top20"]) assert.deepEqual(rows[0][k], Array(7).fill(null));
  assert.deepEqual(first("2026-12-21T08:59", feed1, forecasts), rows);
  assert.equal(start(t)("2026-12-18T17:15", feed1, forecasts).length, 3);
  assert.equal(start(t)("2026-12-21T08:59", feed1, forecasts).length, 3);
  assert.deepEqual(start(t)("2026-12-21T09:00", feed1, forecasts), []);
  assert.deepEqual(start(t)("2026-12-23T08:30", feed1, forecasts), []);
  assert.deepEqual(start(t)("2026-12-19T10:00", feed([friday, monday]), forecasts), []);
});

test("first probabilities and original source are immutable, outcome uses one new adjusted series", t => {
  const root = mkdtempSync(join(tmpdir(), "contest-journal-"));
  t.after(() => rmSync(root, { recursive: true }));
  const report = { version: "A1", chartVersion, asOf: friday, results: [forecasts[0]] };
  const first = feed([friday]);
  journal(root, report, first.days, {}, local("2026-12-18T17:20"));
  const dir = join(root, "internal-external-v1", "contest-layered-journal");
  const file = join(dir, friday + "-1.json");
  const original = readFileSync(file, "utf8");
  const replacement = signals.map(r => ({ ...r, scores: Array(7).fill(0.99) }));
  report.results = [{ ...forecasts[0], signals: replacement }];
  journal(root, report, first.days, {}, local("2026-12-19T11:00"));
  const { days } = feed([friday, monday]);
  for (const symbol of symbols) {
    days[symbol].bars = [candle(friday, 45), candle(monday, 50)];
    days[symbol].source = "更新行情";
  }
  assert.equal(journal(root, report, days, {}, local("2026-12-21T17:14"))[0].resolved, 0);
  const [row] = journal(root, report, days, {}, local("2026-12-21T17:15"));
  assert.equal(row.resolved, symbols.length);
  assert.equal(row.accuracy[2], 1);
  assert.equal(row.accuracy[3], 0);
  assert.equal(JSON.parse(original).signals[0].source, "原始行情");
  assert.equal(readFileSync(file, "utf8"), original);
  const outcome = JSON.parse(readFileSync(join(dir, friday + "-1.outcomes.json"), "utf8"))[symbols[0]];
  assert.equal(outcome.source, "更新行情");
  assert.equal(outcome.actualReturn, 50 / 45 - 1);
  days[symbols[0]].bars[1].close = 20;
  assert.deepEqual(journal(root, report, days, {}, local("2026-12-22T11:00")), [row]);
  writeFileSync(file, "{}");
  assert.throws(() => journal(root, report, days, {}, local("2026-12-22T11:00")), /存档/);
  assert.equal(readFileSync(file, "utf8"), "{}");
});

test("legacy A1 review is read-only and never enters the current scorecard", t => {
  const root = mkdtempSync(join(tmpdir(), "contest-legacy-"));
  t.after(() => rmSync(root, { recursive: true }));
  const { days } = feed([friday]);
  const now = local("2026-12-18T17:20");
  const old = { version: "A1", asOf: friday, results: [forecasts[0]] };
  assert.deepEqual(legacyJournal(root), []);
  assert.throws(() => journal(root, old, days, {}, now), /版本/);
  const record = { version: "A1", ...forecasts[0], recordedAt: now.toISOString(),
    signals: signals.map(s => ({ ...s, source: "历史行情" })) };
  const dir = join(root, "journal");
  mkdirSync(dir);
  const file = join(dir, friday + "-1.json");
  const original = JSON.stringify(record);
  writeFileSync(file, original);
  const pilot = join(root, "contest-layered-journal");
  mkdirSync(pilot);
  writeFileSync(join(pilot, friday + "-1.json"), JSON.stringify({ ...record, chartVersion }));
  const [legacy] = legacyJournal(root);
  assert.equal(legacy.count, 120);
  assert.equal(legacy.resolved, 0);
  const report = { ...old, chartVersion };
  assert.deepEqual(journal(root, report, feed([friday, monday]).days, {}, local("2026-12-21T18:00")), []);
  assert.equal(journal(root, report, days, {}, now).length, 1);
  assert.deepEqual(legacyJournal(root), [legacy]);
  assert.equal(readFileSync(file, "utf8"), original);
  assert.deepEqual(readdirSync(dir), [friday + "-1.json"]);
  const outcome = { [symbols[0]]: { date: monday, actualReturn: .02, source: "结算行情",
    confirmedAt: local("2026-12-21T18:00").toISOString() } };
  writeFileSync(join(dir, friday + "-1.outcomes.json"), JSON.stringify(outcome));
  assert.equal(legacyJournal(root)[0].resolved, 1);
  assert.equal(journal(root, report, days, {}, now)[0].resolved, 0);
});

test("rank before excluding missing outcomes, with ties and separate rankings for each model", t => {
  const run = start(t);
  run("2026-12-18T17:16", feed([friday]), forecasts);
  const next = feed([friday, monday]);
  // The first one is unavailable. The next nine rise and the next ten are flat.
  next.days[symbols[0]].bars[1].volume = 0;
  for (const symbol of symbols.slice(1, 10)) next.days[symbol].bars[1].close = 105;
  const [one, three] = run("2026-12-21T18:00", next);
  assert.equal(one.resolved, 119);
  assert.equal(one.top10[0], 1);
  assert.equal(one.top10[1], 0);
  assert.equal(one.top10[2], 1);
  assert.equal(one.top20[2], 9 / 19);
  assert.equal(one.accuracy[2], 9 / 119);
  assert.equal(one.accuracy[3], 110 / 119);
  assert.equal(three.resolved, 0);
  next.days[symbols[0]].bars[1].volume = 120;
  next.days[symbols[1]].bars[1].close = 75;
  const [revised] = run("2026-12-21T18:01", next);
  assert.equal(revised.resolved, 120);
  assert.equal(revised.top10[2], 9 / 10);
});

test("settles on the actual h-th index session without replacing the reference day or skipping suspensions", t => {
  const run = start(t);
  run("2026-12-18T17:16", feed([friday]), forecasts);
  const shifted = feed([friday, ...sessions.slice(2)]);
  shifted.days[symbols[0]].bars.splice(1, 1);
  const [one, three, five] = run("2026-12-25T17:15", shifted);
  assert.equal(one.ref, monday);
  assert.equal(one.resolved, 119);
  assert.equal(three.resolved, 119);
  assert.equal(five.resolved, 0);
  const second = { ...forecasts[0], date: sessions[5], ref: "2026-12-28" };
  assert.equal(run("2026-12-25T17:16", shifted, [second])[0].date, sessions[5]);
});

test("month and year references require finished periods, never backfill, and settle on monthly endpoints", t => {
  const run = start(t);
  const date = "2026-12-31", first = feed([date]);
  const calls = ["month", "year"].map(h => ({ h, date, ref: "2027-01-01", signals: signals.slice(1) }));
  assert.deepEqual(run("2026-12-31T19:00", first, calls), []);
  assert.deepEqual(run("2027-01-01T09:00", first, calls), []);
  assert.deepEqual(run("2027-01-02T08:00", first, calls), []);
  assert.equal(run("2027-01-01T08:59", first, calls).length, 2);
  const jan = feed([date, "2027-01-29"]);
  jan.months[symbols[1]][1].date = "2027-01-28";
  assert.equal(run("2027-01-31T23:59", jan)[0].resolved, 0);
  const [month, year] = run("2027-02-01T00:00", jan);
  assert.equal(month.resolved, 118);
  assert.equal(year.resolved, 0);
  const dec = feed([date, "2027-12-31"]);
  assert.equal(run("2028-01-01T00:00", dec)[1].resolved, 119);
  const april = "2027-04-30";
  const weekend = [{ h: "month", date: april, ref: "2027-05-01", signals }];
  assert.equal(start(t)("2027-05-02T19:00", feed([april]), weekend).length, 1);
});

test("reject malformed predictions before they can become permanent", t => {
  const run = start(t);
  for (const scores of [[1], Array(7), Array(7).fill(NaN), Array(7).fill(1.01)]) {
    const calls = [{ ...forecasts[0], signals: [{ ...signals[0], scores }, ...signals.slice(1)] }];
    assert.throws(() => run("2026-12-18T17:15", feed([friday]), calls), /记录不完整/);
  }
  const duplicate = [{ ...forecasts[0], signals: [signals[1], ...signals.slice(1)] }];
  assert.throws(() => run("2026-12-18T17:15", feed([friday]), duplicate), /记录不完整/);
  assert.deepEqual(run("2026-12-18T17:15", feed([friday])), []);
});
