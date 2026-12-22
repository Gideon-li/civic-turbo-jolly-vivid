import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { annEvents, collectAnn } from "./intel-ann.mjs";

const now = new Date("2025-02-03T00:00:00Z");
const code = { ann_type: "A,SHA", stock_code: "600009", market_code: "1" };
const row = {
  art_code: "AN2025011701234", title_ch: "上海机场股份有限公司公告", codes: [code],
  notice_date: "2025-01-18", eiTime: "2025-01-17 21:00:00:999", display_time: "2025-01-17 20:00:00",
};
const events = rows => annEvents(rows, now, "history");

test("announcement feed requires matching domestic stock, unambiguous title and latest verified timestamp", () => {
  assert.equal(events([row])[0].publishedAt, "2025-01-17T16:00:00.000Z");
  assert.equal(events([{ ...row, display_time: "2025-01-18 23:00:01:789" }])[0].publishedAt, "2025-01-18T15:00:01.789Z");
  assert.equal(events([row])[0].firstSeen, now.toISOString());
  for (const fields of [
    { codes: [{ ...code, market_code: "0" }] }, { codes: [{ ...code, ann_type: "B" }] },
    { codes: [{ ...code, stock_code: "000000" }] }, { title_ch: "<html>" }, { title_ch: "" },
    { notice_date: "2025-02-30" }, { eiTime: "", display_time: "" }, { display_time: "2026-01-18 23:00:00" },
  ]) assert.deepEqual(events([{ ...row, ...fields }]), []);
});

test("multi-ticker disclosures are distinct, revisions within a batch are excluded", () => {
  const both = { ...row, codes: [code, { stock_code: "300750", market_code: "0", ann_type: "A,CYB" }] };
  assert.deepEqual(events([both, both]).map(e => e.symbol), ["sh600009", "sz300750"]);
  assert.deepEqual(events([row, { ...row, title_ch: "新版本" }, row]), []);
  const later = { ...row, notice_date: "2025-01-19" };
  assert.deepEqual(events([later, row]), events([later]));
});

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), "intel-ann-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return { dir, file: join(dir, "intel-ann.json") };
}
const response = (list, total = list.length) => Response.json({
  success: 1, data: { page_size: 100, page_index: 1, total_hits: total, list },
});

test("only explicit bootstrap can mark history, first observation survives later title changes", async t => {
  const { dir, file } = sandbox(t);
  let list = [row];
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url.hostname, "np-anotice-stock.eastmoney.com");
    assert.equal(url.searchParams.get("stock_list").split(",").length, 120);
    return response(list);
  });
  const report = await collectAnn(dir, { backfill: true });
  assert.equal(report.events[0].mode, "history");
  list = [{ ...row, title_ch: "后续标题" }, { ...row, art_code: "AN2025011701235" }];
  const updated = await collectAnn(dir);
  assert.equal(updated.events.length, 2);
  assert.deepEqual(updated.events[0], report.events[0]);
  assert.equal(updated.events[1].mode, "observed");
  list = [{ ...row, art_code: "AN2025011701236" }];
  const third = await collectAnn(dir, { backfill: true });
  assert.equal(third.events[2].mode, "observed");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), third);
});

test("live-only initialization and failures never overwrite the archive with partial data", async t => {
  const { dir, file } = sandbox(t);
  let fetchResult = () => response([row]);
  t.mock.method(globalThis, "fetch", async () => fetchResult());
  const report = await collectAnn(dir);
  assert.equal(report.events[0].mode, "observed");
  const original = readFileSync(file, "utf8");
  for (const fail of [
    () => new Response(null, { status: 503 }),
    () => response([{ ...row, art_code: null }]),
    () => response([row], 3000),
    () => Response.json({ success: 0 }),
  ]) {
    fetchResult = fail;
    await assert.rejects(collectAnn(dir));
    assert.equal(readFileSync(file, "utf8"), original);
  }
  writeFileSync(file, "{}");
  await assert.rejects(collectAnn(dir));
  assert.equal(readFileSync(file, "utf8"), "{}");
});
