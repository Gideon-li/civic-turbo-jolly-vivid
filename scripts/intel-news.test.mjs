import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectNews, newsPage } from "./intel-news.mjs";

const seen = new Date("2025-03-04T09:25:00.000Z");
const article = (n = 1) => ({
  code: "20250303123456789" + n,
  showTime: "2025-03-03 21:33:07",
  mediaName: "测试媒体",
  uniqueUrl: "http://stock.eastmoney.com/a/20250303123456789" + n + ".html",
  title: "半导体板块&nbsp;成交放量",
  summary: "不可保存",
});
const body = (...list) => ({ code: "1", data: { list, page_index: 1 } });
const dir = t => {
  const root = mkdtempSync(join(tmpdir(), "intel-news-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

test("news titles use exact Beijing release time, exclude embedded text and uncertain rows", () => {
  const invalid = [
    { showTime: "2025-03-03" }, { showTime: "2025-03-04 17:25:01" },
    { showTime: "2025-02-30 12:00:00" }, { showTime: "2025-03-02 09:15:00" },
    { title: "<div>标题</div>" }, { uniqueUrl: "https://stock.eastmoney.com.invalid/a/202503031234567891.html" },
    { uniqueUrl: article(2).uniqueUrl }, { mediaName: "" }, { code: null },
  ].map(v => ({ ...article(), ...v }));
  const { events } = newsPage(body(article(), ...invalid), 1, seen, true);
  assert.deepEqual(events, [{
    id: "em-202503031234567891", source: "东方财富 · 测试媒体", title: "半导体板块 成交放量",
    publishedAt: "2025-03-03T13:33:07.000Z", firstSeen: seen.toISOString(), mode: "history",
    url: "https://stock.eastmoney.com/a/202503031234567891.html",
  }]);
  assert.throws(() => newsPage(body(article()), 2, seen, true));
  assert.throws(() => newsPage(body(...invalid), 1, seen, true));
});

test("only the first explicit backfill creates historical time proxies, first observed titles never change", async t => {
  const root = dir(t);
  const first = await collectNews(root, { backfill: true, request: async () => body(article()) });
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].mode, "history");
  const second = await collectNews(root, {
    backfill: true,
    request: async column => body(
      { ...article(), title: "修改后的消息" }, article(2), { ...article(3), title: String(column) },
    ),
  });
  assert.equal(second.events.length, 2);
  assert.deepEqual(second.events[0], first.events[0]);
  assert.equal(second.events[1].mode, "observed");
  assert.deepEqual(JSON.parse(readFileSync(join(root, "intel-news.json"), "utf8")), second);
  const fresh = await collectNews(dir(t), { request: async () => body(article()) });
  assert.equal(fresh.events[0].mode, "observed");
});

test("news feed outages keep prior archive and invalid archives cannot be replaced", async t => {
  const root = dir(t), file = join(root, "intel-news.json");
  const first = await collectNews(root, { request: async () => body(article()) });
  const old = readFileSync(file, "utf8");
  const outage = await collectNews(root, { request: async () => { throw Error("timeout"); } });
  assert.deepEqual(outage.events, first.events);
  assert.equal(outage.fetchedAt, first.fetchedAt);
  assert.equal(outage.status.length, 2);
  assert.equal(readFileSync(file, "utf8"), old);
  writeFileSync(file, "{}");
  await assert.rejects(collectNews(root, { request: async () => body(article()) }), /记录异常/);
  assert.equal(readFileSync(file, "utf8"), "{}");
});

test("a missed news refresh can span multiple pages without backdating late observations", async t => {
  const root = dir(t);
  await collectNews(root, { backfill: true, request: async () => body(article()) });
  const result = await collectNews(root, { request: async (_column, page) => {
    if (page === 1) return body(...Array(200).fill(article(2)));
    const second = body(article(3), article());
    second.data.page_index = 2;
    return second;
  } });
  assert.deepEqual(result.status, []);
  assert.deepEqual(result.events.map(row => row.mode), ["history", "observed", "observed"]);
});
