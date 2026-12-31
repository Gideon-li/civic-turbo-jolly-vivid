import assert from "node:assert/strict";
import test from "node:test";
import { fetchDailyHistory } from "./history-provider.ts";

const now = new Date("2026-12-11T08:00:00Z");
const row = ["2026-12-10", "10", "10.5", "11", "9", "24"];
test("a pending intraday candle cannot truncate the fallback's 640 completed sessions", async () => {
  const klines=Array.from({length:642},(_,i)=>{
    const day=new Date(now.getTime()-(641-i)*86400000).toISOString().slice(0,10);
    return [day,...row.slice(1)].join(",");
  });
  const {request}=feeds([new TypeError("network"),{rc:0,data:{code:"688981",market:1,klines}}]);
  const result=await fetchDailyHistory("sh688981",now,request);
  assert.equal(result.bars.length,640);
  assert.equal(result.bars[0].date,klines[1].slice(0,10));
  assert.equal(result.asOf,"2026-12-10");
});
function feeds(answers: unknown[]) {
  const requests: URL[] = [];
  const request: typeof fetch = async (input) => {
    requests.push(new URL(String(input)));
    const next = answers.shift();
    if (next instanceof Error) throw next;
    if (next instanceof Response) return next;
    return Response.json(next);
  };
  return { request, requests };
}

test("adjusted stock history and index history use distinct Tencent fields", async () => {
  const data = { sh600519: { day: [], qfqday: [row] }, sh000300: { day: [row] } };
  const { request, requests } = feeds([{ code: 0, data }, { code: 0, data }]);
  assert.match((await fetchDailyHistory("sh600519", now, request)).source, /腾讯财经 · 前复权/);
  assert.equal((await fetchDailyHistory("sh000300", now, request)).source, "腾讯财经 · 日 K");
  assert.equal(requests.length, 2);
});

test("a stock with day only switches to a full, forward-adjusted STAR series and excludes today's unfinished bar", async () => {
  const { request, requests } = feeds([
    { code: 0, data: { sh688981: { day: [["2026-12-09", 90, 90, 90, 90, 100]] } } },
    { rc: 0, data: { code: "688981", market: 1, klines: [row.join(","), "2026-12-11,10,11,12,9,33"] } },
  ]);
  const result = await fetchDailyHistory("sh688981", now, request);
  assert.deepEqual(result.bars, [{ date: "2026-12-10", open: 10, close: 10.5, high: 11, low: 9, volume: 2400 }]);
  assert.equal(requests[1].searchParams.get("secid"), "1.688981");
  assert.equal(requests[1].searchParams.get("fqt"), "1");
  assert.equal(requests[1].searchParams.get("end"), "20261211");
  assert.match(result.source, /东方财富 · 前复权/);
  assert.match(result.warnings.join(" "), /腾讯财经数据不可用/);
});

test("network errors, malformed primary data and HTTP errors allow exactly one fallback", async () => {
  for (const [symbol, code, market, fqt, first] of [
    ["hk00700", "00700", 116, "1", new TypeError("network")],
    ["sz300750", "300750", 0, "1", { code: 0, data: { sz300750: { qfqday: [row, row] } } }],
    ["sh000300", "000300", 1, "0", new Response("", { status: 501 })],
  ] as const) {
    const { request, requests } = feeds([first, { rc: 0, data: { code, market, klines: [row.join(",")] } }]);
    const result = await fetchDailyHistory(symbol, now, request);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].searchParams.get("secid"), `${market}.${code}`);
    assert.equal(requests[1].searchParams.get("fqt"), fqt);
    assert.equal(result.bars[0].volume, 24);
  }
});

test("never substitutes another market, stale or invalid data, or raw stock prices", async () => {
  const valid = { code: "600519", market: 1, klines: [row.join(",")] };
  for (const data of [
    { ...valid, market: 0 }, { ...valid, code: "600000" }, { ...valid, klines: ["2024-01-01,9,10,11,9,24"] },
    { ...valid, klines: ["2026-12-10,9,12,11,9,24"] }, { ...valid, klines: ["bad"] }, null,
  ]) {
    const { request, requests } = feeds([{ code: 0, data: { sh600519: { day: [row] } } }, { rc: 0, data }]);
    await assert.rejects(fetchDailyHistory("sh600519", now, request), /缺少前复权历史.*东方财富/);
    assert.equal(requests.length, 2);
  }
  const { request, requests } = feeds([]);
  await assert.rejects(fetchDailyHistory("sh600519&fqt=0", now, request), /代码格式/);
  assert.equal(requests.length, 0);
});
