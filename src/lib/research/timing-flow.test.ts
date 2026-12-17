import assert from "node:assert/strict";
import { test } from "node:test";
import { CALIBRATION_UNIVERSE } from "./calibration-universe.ts";
import { fetchFlow, flowPanel, parseFlow } from "./timing-flow.server.ts";

const sh = "sh600519", sz = "sz000001";
const prior = "2025-03-13", date = "2025-03-14", next = "2025-03-17";
const close = new Date(date + "T17:15:00+08:00");
const payload = (klines: unknown[], code = "600519", market = 1) => ({ rc: 0, data: { code, market, klines } });

// f51 date, f52–56 amounts, f57–61 shares, f62 close, f63 change, f64–65.
// Keep unrelated values distinct to detect column shifts or missing conversions.
const line = (day: string, share = "5.88", large = "1.33", superLarge = "4.55", price = "11.91") =>
  [day, 58800, -21700, -37100, 13300, 45500, share, -2.17, -3.71, large, superLarge, price, -0.42, 0, 0].join(",");

test("use f57 as a signed fraction, allowing rounding in f60 + f61 and excluding later observations", () => {
  const rows = [line(prior, "-7.81", "-7.86", "0.06"), line(date), line(next, "0", "0.12", "-0.12")];
  const input = payload(rows);
  assert.deepEqual(parseFlow(input, sh, date), [
    { date: prior, share: -7.81/100 }, { date, share: 5.88/100 },
  ]);
  assert.deepEqual(parseFlow(input, sh, "2025-03-12"), []);
  assert.deepEqual(parseFlow(payload(rows, "000001", 0), sz, next).at(-1), { date: next, share: 0 });
});

test("skip incomplete or inconsistent flow rows without replacing them with zero", () => {
  for (const bad of [
    date + ",123", line(date, "-", "0", "0"), line(date, "", "0", "0"), line(date, "1e1", "3", "7"),
    line(date, "5.91"), line(date, "100.1", "50.1", "50"), line(date, "-100.1", "-50.1", "-50"),
    line(date, "0", "110", "-110"), line(date, "5.88", "1.33", "NaN"),
    ...["-", "0", "-5", "9".repeat(400)].map(p => line(date, "5.88", "1.33", "4.55", p)),
  ]) {
    const rows = parseFlow(payload([line(prior), bad, line(next)]), sh, next);
    assert.deepEqual(rows.map(r => r.date), [prior, next]);
  }
});

test("reject malformed responses, wrong market or symbol, duplicate dates and impossible chronology", () => {
  const valid = payload([line(date)]);
  for (const bad of [
    null, {}, { ...valid, rc: 1 }, { rc: 0, data: { ...valid.data, klines: null } },
    payload([line(date)], "600519", 0), payload([line(date)], "600000"),
    payload([null]), payload([line(date), line(date)]), payload([line(date), line(prior)]),
    payload([line("2025-02-30")]), payload([line("2025-3-14")]),
  ]) assert.throws(() => parseFlow(bad, sh, date));
  assert.throws(() => parseFlow(payload([line(date)], "000300"), "sh000300", date));
  for (const invalid of ["not a date", "2025-02-30"]) assert.throws(() => parseFlow(valid, sh, invalid));
});

test("validate symbol and completed Shanghai session before I/O and preserve requested field order", async () => {
  const calls: string[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const id = url.searchParams.get("secid")!;
    calls.push(id);
    assert.ok(init?.signal);
    assert.equal(url.hostname, "push2his.eastmoney.com");
    assert.equal(url.searchParams.get("klt"), "101");
    assert.equal(url.searchParams.get("fields2"), "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65");
    const [market, code] = id.split(".");
    return Response.json(payload([line(prior), line(date), line(next)], code, Number(market)));
  };
  const before = new Date(close.getTime() - 1);
  await assert.rejects(fetchFlow(sh, date, request, before));
  for (const symbol of ["hk00700", "sh000300", "sz399006", "sh600519&cb=x", "sz000000"]) {
    await assert.rejects(fetchFlow(symbol, date, request, close));
  }
  for (const cutoff of [next, "2025-03-14T00:00:00", "2025-02-30"]) {
    await assert.rejects(fetchFlow(sh, cutoff, request, close));
  }
  assert.deepEqual(calls, []);
  assert.equal((await fetchFlow(sh, date, request, close)).at(-1)?.date, date);
  assert.equal((await fetchFlow(sz, prior, request, before)).at(-1)?.date, prior);
  assert.deepEqual(calls, ["1.600519", "0.000001"]);
  await assert.rejects(fetchFlow(sh, date, async () => new Response("unavailable", { status: 503 }), close));
  await assert.rejects(fetchFlow(sh, date, async () => new Response("<html>"), close));
});

test("a partially available panel keeps only verified symbols with usable data and bounds concurrency", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls: string[] = [];
  let active = 0, peak = 0;
  globalThis.fetch = async input => {
    const id = new URL(String(input)).searchParams.get("secid")!;
    const [market, code] = id.split(".");
    calls.push(id);
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (id === "1.600519") return Response.json(payload([line(date)]));
    if (id === "0.000001") throw Error("network failure");
    return Response.json(payload([line(next)], code, Number(market)));
  };
  const result = await flowPanel(date);
  assert.deepEqual([...result.entries()], [[sh, [{ date, share: 5.88/100 }]]]);
  assert.equal(calls.length, CALIBRATION_UNIVERSE.length);
  assert.equal(new Set(calls).size, calls.length);
  assert.ok(peak >= 1 && peak <= 3);
});
