import assert from "node:assert/strict";
import test from "node:test";
import { createLimitStatsLoader, savedLimits } from "./limit-stats.server.ts";

const date = "2026-12-11";
const asOf = Date.parse(date + "T17:15:00+08:00");
const clock = () => new Date(asOf);
test("local fallback requires a matching completed date and validated source, quantities and observation time", () => {
  const saved = { date, firstSeen: clock().toISOString(), up: 9, down: 2, broken: 1,
    maxStreak: 2, sourceUrl: "https://quote.eastmoney.com/ztb/" };
  assert.equal(savedLimits(saved,date,clock())?.breakRate,0.1);
  for (const fields of [{date:"2026-12-10"},{up:-1},{sourceUrl:"untrusted"},{broken:1.5},
    {firstSeen:new Date(asOf-1000).toISOString()},{firstSeen:new Date(asOf+1000).toISOString()}]) {
    assert.equal(savedLimits({...saved,...fields},date,clock()),null);
  }
});
const zt = { c: "600111", m: 1, lbc: 3 };
const zb = { c: "300001", m: 0, zbc: 4 };
const dt = { c: "000111", m: 0 };
const bj = { c: "920001", m: 0, lbc: 7 };
const success = (pool: unknown[], tc = pool.length, qdate = 20261211) =>
  Response.json({ rc: 0, data: { qdate, tc, pool } });
type Reader = (topic: string, page: number, url: URL) => Response;
function fake(reader: Reader = (topic) => success(topic === "ZT" ? [zt, bj] : topic === "ZB" ? [zb] : [dt])) {
  const request: typeof fetch = async input => {
    const url = new URL(String(input));
    const topic = url.pathname.match(/getTopic(..)Pool/)![1];
    return reader(topic, Number(url.searchParams.get("pageindex")), url);
  };
  return request;
}

test("only completed Beijing sessions qualify, and each date is sent explicitly", async () => {
  let calls = 0, time = asOf - 1;
  const load = createLimitStatsLoader(fake((topic, page, url) => {
    calls++;
    assert.equal(url.searchParams.get("date"), "20261211");
    return success(topic === "ZT" ? [zt, bj] : topic === "ZB" ? [zb] : [dt]);
  }), () => new Date(time));
  for (const invalid of [date, "2026-12-12", "2026-12-14", "2026-12-06", "2026-02-30", "2026-01-05&cb=x"]) {
    assert.equal(await load(invalid), null);
  }
  assert.equal(calls, 0);
  time++;
  const value = await load(date);
  assert.equal(calls, 3);
  assert.equal(value?.date, date);
  assert.equal(value?.up, 1);
  assert.equal(value?.down, 1);
  assert.equal(value?.broken, 1);
  assert.equal(value?.breakRate, 0.5);
  assert.equal(value?.maxStreak, 3);
});

test("missing, stale, malformed and contradictory pools do not produce fabricated counts", async () => {
  const invoke = (reader: Reader) => createLimitStatsLoader(fake(reader), clock)(date);
  assert.equal(await invoke(() => success([], 0)), null);
  assert.equal(await invoke(() => success([zt], 1, 20261210)), null);
  assert.equal(await invoke(() => success([zt])), null);
  assert.equal(await invoke(() => new Response("unavailable", { status: 503 })), null);
  assert.equal(await invoke(() => new Response("<html>")), null);
  const partial = await invoke(t => t === "DT" ? success([dt]) : t === "ZT" ? success([zt], 1, 20261210) : success([zb, zb]));
  assert.equal(partial?.up, null);
  assert.equal(partial?.down, 1);
  assert.equal(partial?.broken, null);
  assert.equal(partial?.maxStreak, null);
  assert.equal(partial?.breakRate, null);
  const noStreak = await invoke(t => success(t === "ZT" ? [{ ...zt, lbc: undefined }] : []));
  assert.equal(noStreak?.up, 1);
  assert.equal(noStreak?.maxStreak, null);
  assert.equal(noStreak?.broken, 0);
  assert.equal(noStreak?.breakRate, 0);
  const noTouch = await invoke(t => success(t === "DT" ? [dt] : []));
  assert.equal(noTouch?.breakRate, null);
  assert.equal(noTouch?.maxStreak, null);
});

test("verify every page, including the maximum streak on a final short page", async () => {
  const first = Array.from({ length: 500 }, (_, i) => ({ m: 0, c: String(300000 + i), lbc: 1 }));
  const load = (last: Response) => createLimitStatsLoader(fake((topic, page) =>
    topic === "ZT" ? page === 0 ? success(first, 501) : last : success([])), clock)(date);
  const complete = await load(success([zt], 501));
  assert.equal(complete?.up, 501);
  assert.equal(complete?.maxStreak, 3);
  assert.equal(await load(success([first[0]], 501)), null);
  assert.equal(await load(success([zt], 502)), null);
  assert.equal(await load(success([], 501)), null);
  assert.equal(await load(success([zt], 501, 20261210)), null);
  assert.equal(await createLimitStatsLoader(fake(() => success([zt], 50000)), clock)(date), null);
});

test("collapse concurrent jobs, bound retries and expire successful results after five minutes", async () => {
  let now = asOf, calls = 0;
  const fetchOne = fake();
  const load = createLimitStatsLoader(async (...args) => {
    calls++;
    return fetchOne(...args);
  }, () => new Date(now));
  const many = await Promise.all(Array.from({ length: 48 }, () => load(date)));
  assert.ok(many.every(item => item?.up === 1));
  now += 299_999;
  assert.equal((await load(date))?.down, 1);
  assert.equal(calls, 3);
  now++;
  await load(date);
  assert.equal(calls, 6);
  await Promise.all(["2026-12-10", "2026-12-09", "2026-12-08"].map(day => load(day)));
  assert.equal(calls, 12);
  await load("2026-12-08");
  await load("2026-12-07");
  assert.equal(calls, 15);
});

test("optional timeouts are cached briefly and never become zero counts", async () => {
  let calls = 0, now = asOf;
  const load = createLimitStatsLoader(async (_, init) => {
    calls++;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 500);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(init.signal?.reason);
      });
    });
    return success([zt]);
  }, () => new Date(now), 20);
  assert.equal(await load(date), null);
  assert.equal(await load(date), null);
  assert.equal(calls, 3);
  now += 60_000;
  assert.equal(await load(date), null);
  assert.equal(calls, 6);
});
