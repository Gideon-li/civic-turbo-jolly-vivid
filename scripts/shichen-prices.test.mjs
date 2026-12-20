import assert from "node:assert/strict";
import test from "node:test";
import { CALIBRATION_UNIVERSE } from "../src/lib/research/calibration-universe.ts";
import { collectMinutes, parseMinutes } from "./shichen-prices.mjs";

const stocks = CALIBRATION_UNIVERSE.map(s => s.symbol);
const index = "sh000300", sh = "sh600519", sz = "sz300750";
const prior = "2026-12-16", previous = "2026-12-17", latest = "2026-12-18";
const clock = (day, time = "17:15") => new Date(day + "T" + time + ":00+08:00");
const end = clock(latest);

function daily(dates = [prior, previous, latest], symbols = stocks) {
  return Object.fromEntries([index, ...symbols].map(s => [s, {
    asOf: dates.at(-1), stale: false,
    bars: dates.map(date => ({ date, open: 100, close: 148, volume: 480 })),
  }]));
}

// The first afternoon open deliberately gaps from the 11:30 close.
function candles(date) {
  return ["09:30", "13:00"].flatMap((start, half) => {
    const time = Date.parse(date + "T" + start + ":00Z");
    return Array.from({ length: 24 }, (_, i) => {
      const stamp = new Date(time + (i + 1) * 300000).toISOString().slice(11, 16);
      const price = 100 + 24 * half + i;
      const open = half && !i ? 153 : price;
      return [date + " " + stamp, open, price + 1, Math.max(open, price + 1), price, 10].join(",");
    });
  });
}

const payload = (symbol, klines) => ({
  rc: 0, data: { code: symbol.slice(2), market: symbol.startsWith("sh") ? 1 : 0, klines },
});
const parse = (klines, quotes = daily()) => parseMinutes(sh, payload(sh, klines), quotes);
const load = async (s, quotes) => parseMinutes(s, payload(s, candles(quotes[index].asOf)), quotes);

test("parse both markets and the index on the 48 exact session ends, with a separate afternoon open", () => {
  for (const s of [sh, sz, index]) {
    const rows = candles(latest);
    const [day] = parseMinutes(s, payload(s, rows), daily());
    assert.deepEqual(day.prices, Array.from({ length: 49 }, (_, i) => 100 + i));
    assert.deepEqual([day.prices[18], day.prices[24], day.afternoonOpen, day.prices[48]], [118, 124, 153, 148]);
    for (const [i, invalid] of [[0, "09:30"], [17, "11:01"], [23, "11:35"], [24, "13:00"], [47, "15:05"]]) {
      const changed = rows.slice();
      changed[i] = latest + " " + invalid + rows[i].slice(16);
      assert.throws(() => parseMinutes(s, payload(s, changed), daily()), /48 根/);
    }
  }
});

test("do not splice across days, refill gaps, count duplicate bars, or use suspended or future sessions", () => {
  const rows = candles(latest);
  assert.throws(() => parse([...candles(previous).slice(0, 24), ...rows.slice(24)]), /48 根/);
  assert.throws(() => parse([...candles(previous), ...rows.slice(0, 47)]), /48 根/);
  assert.throws(() => parse([...rows, rows[47]]), /48 根/);
  assert.throws(() => parse([...rows.slice(0, 47), rows[46]]), /48 根/);
  assert.throws(() => parse(rows.toReversed()), /48 根/);
  const input = [...candles(prior), ...candles(previous).slice(1), ...rows, ...candles("2026-12-21")];
  assert.deepEqual(parse(input).map(d => d.date), [prior, latest]);
  for (const symbol of [sh, index]) {
    const quotes = daily();
    quotes[symbol].bars.shift();
    assert.deepEqual(parse(input, quotes).map(d => d.date), [latest]);
  }
});

test("reject wrong security, market, timestamp, bad prices, zero volume and mismatched daily anchors", () => {
  const rows = candles(latest), quotes = daily();
  const response = payload(sh, rows);
  assert.throws(() => parseMinutes(sh, payload(sz, rows), quotes), /标的/);
  assert.throws(() => parseMinutes(sh, { ...response, rc: 1 }, quotes), /格式/);
  assert.throws(() => parseMinutes(sh, { rc: 0, data: { ...response.data, market: 0 } }, quotes), /市场/);
  assert.throws(() => parse([...rows, null]), /无效/);
  assert.throws(() => parse([...rows, "2026-12-19 09:35"]), /日期/);
  for (const fields of ["0,125,153,124,10", "153,125,150,124,10", "153,125,153,127,10",
    "153,125,153,124,0", "153,NaN,153,124,10", "153,125,153,124"]) {
    const changed = rows.slice();
    changed[24] = latest + " 13:05," + fields;
    assert.throws(() => parse(changed), /48 根/);
  }
  for (const key of ["open", "close"]) {
    const feed = daily();
    feed[sh].bars.at(-1)[key] += .01;
    assert.equal(parse(rows, feed).length, 1);
    feed[sh].bars.at(-1)[key] += .01;
    assert.throws(() => parse(rows, feed), /日线不一致/);
  }
});

test("collect only after the Shanghai close cutoff, require an index and at least 96 aligned stocks", async () => {
  for (const now of [clock(previous), clock(latest, "17:14")])
    await assert.rejects(collectMinutes(daily(), null, now, load), /尚未收盘/);
  const stale = daily();
  stale[index].stale = true;
  await assert.rejects(collectMinutes(stale, null, end, load), /指数日线/);
  const feed = daily(undefined, stocks.slice(0, 98));
  feed[stocks[96]].stale = true;
  feed[stocks[97]].bars.pop();
  const exact = await collectMinutes(feed, null, end, load);
  assert.equal(Object.keys(exact.series).length, 97);
  assert.ok(exact.series[index]);
  assert.equal(exact.series[stocks[96]], undefined);
  assert.equal(exact.series[stocks[97]], undefined);
  delete feed[stocks[95]];
  await assert.rejects(collectMinutes(feed, null, end, load), /覆盖不足/);
  await assert.rejects(collectMinutes(daily(), null, end, (s, q) => s === index ? [] : load(s, q)), /覆盖不足/);
});

test("incremental updates preserve the first whole day, reuse the current batch and keep stale days unchanged", async () => {
  const old = await collectMinutes(daily([prior, previous]), null, clock(previous), load);
  const copy = structuredClone(old);
  const quotes = daily();
  quotes[sz].stale = true;
  const revised = candles(previous);
  revised[0] = previous + " 09:35,90,91,92,89,10";
  const incoming = [...candles(prior), ...revised, ...candles(latest)];
  const updated = await collectMinutes(quotes, old, end, (s, q) => parseMinutes(s, payload(s, incoming), q));
  assert.deepEqual(old, copy);
  assert.deepEqual(updated.series[sh].days.map(d => d.date), [prior, previous, latest]);
  assert.deepEqual(updated.series[sh].days[1], old.series[sh].days[0]);
  assert.equal(updated.series[sz].days.at(-1).date, previous);
  const requested = [];
  const counting = (s, q) => { requested.push(s); return load(s, q); };
  const resumed = await collectMinutes(daily(), updated, end, counting);
  assert.equal(resumed.series[sz].days.at(-1).date, latest);
  assert.deepEqual(await collectMinutes(daily(), resumed, end, counting), resumed);
  assert.deepEqual(requested, [sz]);
});

test("reject snapshot rollback, unknown sources, incomplete stored rows, duplicates and changed anchors", async () => {
  const batch = await collectMinutes(daily(), null, end, load);
  await assert.rejects(collectMinutes(daily([previous]), batch, end, load), /倒退/);
  for (const damage of [
    s => { s.source = "other"; },
    s => s.days.push(s.days[0]),
    s => s.days[0].prices.pop(),
    s => { s.days[0].afternoonOpen = null; },
    s => { s.days[0].prices[0] = 98; },
  ]) {
    const copy = structuredClone(batch);
    damage(copy.series[sh]);
    await assert.rejects(collectMinutes(daily(), copy, end, load), /快照|日线不一致/);
  }
});
