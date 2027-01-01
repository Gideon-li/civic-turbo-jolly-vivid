import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chartVersion, fixedMinutes, recordResearch, researchCalls } from "./research-journal.mjs";

const dates = ["2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"];
const main = "sh600519", other = "sz300750";
const models = [0.5, 0.2, 0.7, 0.8, 0.3, 0.55, 0.72].map((p, i) => ({ p, weight: i === 0 ? 1 : 0 }));
const period = h => ({ h, date: dates[0], ref: dates[h], models });
const slots = ["巳时", "午时", "未时"].map(name => ({ name, p: 0.6 }));
const panels = {
  [main]: { periods: [1, 3, 5].map(period), slots },
  [other]: { periods: [period(1)], slots: slots.map((s, i) => i === 0 ? { ...s, p: null } : s) },
};
const local = stamp => new Date(stamp + ":00+08:00");
const hit = { n: 1, hits: 1 }, miss = { n: 1, hits: 0 }, unknown = { n: 0, hits: 0 };

function quotes(sequence = dates.slice(0, 1)) {
  const days = {}, months = {};
  for (const s of [main, other, "sh000300"]) {
    const bars = sequence.map((date, i) => ({ date, close: 100 + i, volume: 50 }));
    days[s] = { bars, stale: false, asOf: sequence.at(-1), source: "原日线" };
    months[s] = bars;
  }
  return { days, months };
}

function minutes(date = dates[1]) {
  const series = {};
  for (const s of [main, other, "sh000300"]) {
    const prices = Array(49).fill(100);
    prices[18] = 103;
    prices[24] = 101;
    prices[48] = 102;
    series[s] = { source: "五分钟行情", days: [{ date, prices, afternoonOpen: 104 }] };
  }
  return { series, asOf: date };
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "research-journal-"));
  t.after(() => rmSync(root, { recursive: true }));
  const dir = join(root, "internal-external-v1", "research-layered-journal");
  const run = (stamp, input, feed = quotes(), data = null) =>
    recordResearch(root, input, feed.days, feed.months, data, local(stamp));
  return { run, dir, root };
}

test("layered R1 replays only the original signed estimates in the current namespace before cutoff", t => {
  const { run, dir, root } = fixture(t);
  const day = dates[0], key = day + "/" + main;
  const input = structuredClone(panels);
  input[main].periods[0].amplitude = { estimate: -.005 };
  const before = "2026-12-18T17:15";
  run(before, input);
  const file = join(dir, day + "-1.json");
  const issued = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(issued.chartVersion, "layered-v1");
  assert.equal(issued.signals[0].estimate, -.005);
  for (const folder of ["research-journal", "research-layered-journal"]) {
    const old = join(root, folder);
    mkdirSync(old);
    const pilot = { ...issued, chartVersion: folder === "research-journal" ? undefined : chartVersion,
      date: "2026-12-17", recordedAt: local("2026-12-17T17:15").toISOString() };
    writeFileSync(join(old, "2026-12-17-1.json"), JSON.stringify(pilot));
  }
  input[main].periods[0].amplitude.estimate = .05;
  run(before, input);
  assert.equal(researchCalls(root, day).get(1).size, 0);
  assert.equal(researchCalls(null, dates[1]).get(1).size, 0);
  const calls = researchCalls(root, dates[1]).get(1);
  assert.equal(calls.size, 2);
  assert.deepEqual(calls.get(key), { ref: dates[1], models, estimate: -.005 });
  assert.equal(calls.get(day + "/" + other).estimate, null);
  writeFileSync(file, JSON.stringify({ ...issued, chartVersion: undefined }));
  assert.throws(() => researchCalls(root, dates[1]), /首发/);
});

test("public replay keeps only minutes through the exact benchmark cutoff", () => {
  const later = minutes(), prior = minutes(dates[0]);
  for (const [symbol, item] of Object.entries(later.series)) item.days.unshift(prior.series[symbol].days[0]);
  const fixed = fixedMinutes(later, dates[0]);
  assert.deepEqual(fixed, prior);
  assert.equal(later.series[main].days.length, 2);
  assert.equal(fixedMinutes(later, dates[2]), null);
  assert.equal(fixedMinutes(later, "2026-12-17"), null);
  assert.equal(fixedMinutes(null, dates[0]), null);
  later.series.sh000300.days[0].prices.pop();
  assert.equal(fixedMinutes(later, dates[0]), null);
});

test("only the initial before-open forecasts count, even when a model has weight zero", t => {
  const { run, dir } = fixture(t);
  const file = join(dir, dates[0] + "-1.json");
  run("2026-12-18T17:14", panels);
  assert.deepEqual(readdirSync(dir), []);
  const first = run("2026-12-19T15:30", panels);
  assert.deepEqual(first[main][1], Array(7).fill(unknown));
  assert.deepEqual(first[other].slots, Array(3).fill(unknown));
  assert.equal(readdirSync(dir).length, 3);
  const initial = readFileSync(file, "utf8");
  const issued = JSON.parse(initial);
  assert.equal(issued.recordedAt, "2026-12-19T07:30:00.000Z");
  assert.equal(issued.signals[0].models[3].weight, 0);
  assert.deepEqual(issued.signals[0].slots, slots);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, dates[0] + "-3.json"))).signals[0].slots, []);
  const revised = { [main]: { periods: [{ ...period(1), models: models.map(m => ({ ...m, p: 0.01 })) }], slots: [] } };
  run("2026-12-21T08:59", revised);
  const next = quotes(dates.slice(0, 2));
  next.days[main].bars[0].close = 50;
  next.days[main].bars[1].close = 55;
  next.days[main].source = "新复权";
  next.days[other].bars[1].close = 100;
  assert.deepEqual(run("2026-12-21T17:14", {}, next), first);
  const results = run("2026-12-21T17:15", {}, next);
  assert.deepEqual(results[main][1], [hit, miss, hit, hit, miss, hit, hit]);
  assert.deepEqual(results[other][1], [miss, hit, miss, miss, hit, miss, miss]);
  assert.deepEqual(results[main][3], Array(7).fill(unknown));
  const settled = JSON.parse(readFileSync(join(dir, dates[0] + "-1.outcomes.json")))[main];
  assert.equal(settled.price.source, "新复权");
  assert.equal(settled.price.actualReturn, 55 / 50 - 1);
  assert.equal(readFileSync(file, "utf8"), initial);
  next.days[main].bars[1].close = 25;
  assert.deepEqual(run("2026-12-21T18:00", {}, next), results);
});

test("reject retrospective, future, stale and malformed forecasts", t => {
  const { run, dir } = fixture(t);
  const before = "2026-12-19T09:45";
  run("2026-12-21T09:00", panels);
  run("2026-12-17T18:30", panels);
  run(before, panels, quotes(dates));
  const stale = quotes();
  stale.days.sh000300.stale = true;
  run(before, panels, stale);
  const broken = structuredClone(panels);
  broken[main].periods[0].models[3].p = NaN;
  assert.throws(() => run(before, broken), /个股预测/);
  const swapped = structuredClone(panels);
  swapped[main].slots.reverse();
  assert.throws(() => run(before, swapped), /个股预测/);
  const standalone = structuredClone(panels);
  standalone[main].periods[0].models[4].weight = .05;
  assert.throws(() => run(before, standalone), /个股预测/);
  const invalid = structuredClone(panels);
  invalid[main].periods[0].amplitude = { estimate: NaN };
  assert.throws(() => run(before, invalid), /个股预测/);
  assert.deepEqual(readdirSync(dir), []);
  run("2026-12-18T17:15", panels);
  const file = join(dir, dates[0] + "-1.json");
  writeFileSync(file, "{}");
  assert.throws(() => run(before, panels), /首发/);
  assert.equal(readFileSync(file, "utf8"), "{}");
});

test("later minute bars can settle independently, and a lunch gap is excluded", t => {
  const { run } = fixture(t);
  run("2026-12-18T17:15", panels);
  const next = quotes(dates.slice(0, 2)), minute = minutes();
  delete minute.series[other].days[0].afternoonOpen;
  const one = run("2026-12-21T17:20", {}, next);
  assert.deepEqual(one[main].slots, Array(3).fill(unknown));
  const two = run("2026-12-21T17:30", {}, next, minute);
  assert.deepEqual(two[main].slots, [hit, miss, miss]);
  assert.deepEqual(two[other].slots, [unknown, miss, unknown]);
  assert.deepEqual(two[main][1], one[main][1]);
  minute.series[main].days[0].afternoonOpen = 100;
  const three = run("2026-12-21T17:31", {}, next, minute);
  assert.deepEqual(three[main].slots, two[main].slots);
});

test("suspensions leave daily records open and calendar mismatches void slot outcomes", t => {
  const { run } = fixture(t);
  run("2026-12-18T17:20", panels);
  const shifted = quotes([dates[0], ...dates.slice(2)]);
  shifted.days[main].bars.splice(2, 1);
  const rows = run("2026-12-25T17:15", {}, shifted, minutes(dates[2]));
  assert.deepEqual(rows[main][1][0], hit);
  assert.deepEqual(rows[main][3][0], unknown);
  assert.deepEqual(rows[main][5][0], unknown);
  assert.deepEqual(rows[main].slots, Array(3).fill(unknown));
  assert.deepEqual(run("2026-12-25T17:20", {}, shifted, minutes()), rows);
});

test("malformed, missing or duplicate minute data do not count", t => {
  const { run } = fixture(t);
  run("2026-12-21T08:59", panels);
  const next = quotes(dates), stamp = "2026-12-25T17:20";
  const short = minutes(), invalid = minutes(), absent = minutes();
  short.series[main].days[0].prices.pop();
  invalid.series[main].days[0].prices[9] = NaN;
  delete absent.series[main];
  for (const minute of [minutes(dates[0]), minutes(dates[2]), short, invalid, absent]) {
    assert.deepEqual(run(stamp, {}, next, minute)[main].slots, Array(3).fill(unknown));
  }
  const duplicate = minutes();
  duplicate.series[main].days.push(duplicate.series[main].days[0]);
  assert.deepEqual(run(stamp, {}, next, duplicate)[main].slots, Array(3).fill(unknown));
  const final = run(stamp, {}, next, minutes());
  assert.deepEqual(final[main].slots, [hit, miss, miss]);
  assert.deepEqual(final[main][3][3], hit);
  assert.deepEqual(final[main][5][3], hit);
});

test("long-period calls require completed calendar months and are never backfilled", t => {
  const { run, dir } = fixture(t);
  const date = "2026-12-31", ref = "2027-01-01";
  const long = { [main]: { periods: ["month", "year"].map(h => ({ h, ref, date, models })) } };
  const dec = quotes([date]);
  run("2026-12-31T23:59", long, dec);
  run("2027-01-01T09:00", long, dec);
  assert.deepEqual(readdirSync(dir), []);
  run("2027-01-01T00:00", long, dec);
  assert.equal(readdirSync(dir).length, 2);
  const jan = quotes([date, "2027-01-29"]);
  assert.deepEqual(run("2027-01-31T23:59", {}, jan)[main].month[6], unknown);
  assert.deepEqual(run("2027-02-01T00:00", {}, jan)[main].month[6], hit);
  assert.deepEqual(run("2027-02-01T00:00", {}, jan)[main].year[6], unknown);
  assert.deepEqual(run("2028-01-01T00:00", {}, quotes([date, "2027-12-31"]))[main].year[6], hit);
});
