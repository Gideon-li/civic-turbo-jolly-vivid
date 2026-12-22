import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collectPolicy, parsePolicyPage } from "./intel-policy.mjs";

const now = new Date("2025-04-18T05:00:00Z");
const channelId = "a1a078ee0bc54721ab6b148884c784a8";
const csrc = { channelId, title: "资本市场政策", url: "//www.csrc.gov.cn/csrc/c100028/c3456/content.shtml",
  publishedTimeStr: "2025-04-17 17:15:19" };
const document = { TITLE: "产业政策", DOCRELPUBTIME: "2025-04-17",
  URL: "https://www.gov.cn/zhengce/content/202504/content_112233.htm" };

test("CSRC requires the right channel, page, URL and a valid Beijing timestamp", () => {
  const parse = (overrides, page = 1) => parsePolicyPage("中国证监会", JSON.stringify({
    data: { channelId, page, results: [{ ...csrc, ...overrides }] },
  }), 1, true, now);
  const [item] = parse();
  assert.equal(item.publishedAt, "2025-04-17T09:15:19.000Z");
  assert.equal(item.firstSeen, now.toISOString());
  assert.equal(item.mode, "history");
  assert.equal(item.url, "https:" + csrc.url);
  assert.deepEqual(parse({}, 2), []);
  for (const bad of [
    { channelId: "other" }, { url: "https://www.csrc.gov.cn.example.com/" }, { title: "测试..." },
    { publishedTimeStr: "2025-04-17" }, { publishedTimeStr: "2025-04-17 24:00:00" },
    { publishedTimeStr: "2025-02-30 11:00:00" }, { publishedTimeStr: "2025-04-18 13:00:01" },
  ]) assert.deepEqual(parse(bad), []);
});

test("date-only historical releases use the end of their Beijing day and modern observations retain the actual clock", () => {
  const parse = (doc, backfill) => parsePolicyPage("中国政府网", JSON.stringify([doc]), 1, backfill, now);
  const [history] = parse(document, true);
  assert.equal(history.publishedAt, "2025-04-17T15:59:59.999Z");
  assert.equal(history.mode, "history");
  assert.equal(parse(document, false)[0].mode, "observed");
  const [today] = parse({ ...document, DOCRELPUBTIME: "2025-04-18" }, true);
  assert.equal(today.mode, "observed");
  assert.equal(today.publishedAt, now.toISOString());
  for (const bad of [
    { DOCRELPUBTIME: "2024-10-31" }, { DOCRELPUBTIME: "2025-04-19" },
    { URL: "javascript:alert(1)" }, { TITLE: "<script>" },
  ]) assert.deepEqual(parse({ ...document, ...bad }, true), []);
});

test("PBC restores only a matching full title paired with the same publication date", () => {
  const anchor = '<a href="/goutongjiaoliu/113456/113469/123/index.html" title="公开市场操作">公开市场...</a>';
  const feed = "<td><font>" + anchor + '</font><span class="hui12">2025-04-16</span></td>';
  const parse = html => parsePolicyPage("中国人民银行", html, 1, true, now);
  const [item] = parse(feed);
  assert.equal(item.title, "公开市场操作");
  assert.equal(item.publishedAt, "2025-04-16T15:59:59.999Z");
  assert.deepEqual(parse(feed.replace("公开市场操作", "货币政策")), []);
  assert.deepEqual(parse(feed.replace("</font>", "</font></td><td>")), []);
});

test("a new import never replaces prior observations or backdates late and revised releases", async t => {
  const dir = mkdtempSync(join(tmpdir(), "intel-policy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "contest");
  const file = join(root, "intel-policy.json");
  const firstSeen = "2025-04-23T07:45:00.000Z";
  const prior = { firstSeen, title: document.TITLE, date: document.DOCRELPUBTIME, url: document.URL, source: "中国政府网" };
  writeFileSync(join(dir, "policy-feed.json"), JSON.stringify([prior]));
  let docs = [document];
  t.mock.method(globalThis, "fetch", async url => {
    if (url.startsWith("https://www.gov.cn/")) return Response.json(docs);
    return new Response("not available", { status: 503 });
  });
  const initial = await collectPolicy(root, { backfill: true });
  assert.equal(initial.status.length, 2);
  assert.equal(initial.events.length, 1);
  assert.equal(initial.events[0].firstSeen, firstSeen);
  assert.equal(initial.events[0].mode, "observed");
  const second = { ...document, URL: document.URL.replace("112233", "112234") };
  const conflicting = { ...document, URL: document.URL.replace("112233", "112235") };
  docs = [{ ...document, TITLE: "修订政策" }, second, conflicting, { ...conflicting, TITLE: "冲突" }];
  const updated = await collectPolicy(root, { backfill: true });
  assert.equal(updated.events.length, 2);
  assert.deepEqual(updated.events[0], initial.events[0]);
  assert.equal(updated.events[1].mode, "observed");
  docs = [];
  const archive = readFileSync(file, "utf8");
  const failed = await collectPolicy(root);
  assert.equal(failed.status.length, 3);
  assert.equal(readFileSync(file, "utf8"), archive);
  writeFileSync(file, '{"events":[null]}');
  await assert.rejects(collectPolicy(root), /存档异常/);
  assert.equal(readFileSync(file, "utf8"), '{"events":[null]}');
});
