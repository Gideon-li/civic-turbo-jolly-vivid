import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFunding, parseFunding } from "./funding.server.ts";

const asOf = "2025-03-14";
const prior = "2025-03-13";
const sh = {
  DIM_DATE: prior + " 00:00:00", SCDM: "007", XOB_MARKET_0001: "融资融券_沪证",
  RZYE: 200_390_000, RQYE: 31_000_000, RZRQYE: 231_390_000,
  RZMRE: 10_000_000, RZCHE: 21_000_000, RZJME: -11_000_000,
};
const sz = { ...sh, SCDM: "001", XOB_MARKET_0001: "融资融券_深证" };
const today = { ...sh, DIM_DATE: asOf + " 00:00:00" };
const both = [sh, sz];
const response = (data: unknown[]) => ({ success: true, result: { data, count: data.length } });

test("funding uses the most recent complete same-day pair, ignores Beijing, aggregates before rounding", () => {
  const bj = { ...sz, SCDM: "002", XOB_MARKET_0001: "融资融券_京证" };
  const latest = parseFunding(response([sz, today, sh, bj]), asOf);
  assert.equal(latest?.date, prior);
  assert.deepEqual(latest?.items.map(r => r.value), [4.01, 0.2, -0.22, 0.62]);
  assert.ok(latest?.items.every(r => r.unit === "亿元"));
  assert.match(latest!.note, /最近两市/);
  assert.equal(parseFunding(response([sh, sz, today, { ...sz, DIM_DATE: today.DIM_DATE }]), asOf)?.date, asOf);
  assert.equal(parseFunding(response([sz, today]), asOf), null);
});

test("funding rejects incomplete pages, mismatched markets, invalid dates, wrong units and missing values", () => {
  const bad = [
    null, {}, { ...response(both), success: false }, { success: true, result: { data: both, count: 4 } },
    response([sh, sh]), response([sh, sz, sh]), response([sh, { ...sz, XOB_MARKET_0001: sh.XOB_MARKET_0001 }]),
    response([sh, { ...sz, RZYE: null }]), response([sh, { ...sz, RZMRE: 0 }]),
    response([sh, { ...sz, RZJME: "-11000000" }]), response([sh, { ...sz, RZRQYE: -1 }]),
    ...["2025-03-12T08:00:00Z", "2025-03-06 00:00:00", "2025-03-17 00:00:00", "2025-03-09 00:00:00"]
      .map(DIM_DATE => response(both.map(row => ({ ...row, DIM_DATE })))),
  ];
  for (const payload of bad) assert.equal(parseFunding(payload, asOf), null);
  assert.equal(parseFunding(response(both), "2025-02-30"), null);
});

test("funding validates before requesting, shares in-flight calls and limits rapid date changes", async (t) => {
  const original = globalThis.fetch;
  const host = process.env.NITRO_HOST;
  delete process.env.NITRO_HOST;
  t.after(() => {
    globalThis.fetch = original;
    if (host !== undefined) process.env.NITRO_HOST = host;
  });
  let calls = 0;
  globalThis.fetch = async (input, init) => {
    calls++;
    assert.equal(new URL(String(input)).searchParams.get("filter"), "(DIM_DATE<='2025-03-14')(DIM_DATE>='2025-03-07')");
    assert.ok(init?.signal);
    return Response.json(response(both));
  };
  for (const date of ["invalid", "2025-02-30", "2999-01-01"]) assert.equal(await loadFunding(date), null);
  assert.equal(calls, 0);
  const [a, b] = await Promise.all([loadFunding(asOf), loadFunding(asOf)]);
  assert.equal(a?.date, prior);
  assert.equal(a, b);
  assert.equal(await loadFunding(asOf), a);
  assert.equal(await loadFunding(prior), null);
  assert.equal(calls, 1);
});
