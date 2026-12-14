import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadPolicyFeed, parsePolicyFeed, type PolicyItem } from "./policy-feed.server.ts";

const now = new Date("2026-12-12T16:00:00.000Z");
const document = {
  TITLE: "测试文件",
  URL: "https://www.gov.cn/zhengce/202612/content_1234567.htm",
  DOCRELPUBTIME: "2026-12-13",
};

test("government feed rejects unlisted hosts, links, duplicate articles and invalid or future Beijing dates", () => {
  const rows = [document, document, null, ...["2026-12-14", "2026-02-30", null].map(DOCRELPUBTIME => ({
    ...document, URL: document.URL.replace("1234567", "1234568"), DOCRELPUBTIME,
  }))];
  const fn = (URL: string) => parsePolicyFeed("中国政府网", JSON.stringify([{ ...document, URL }]), now);
  const good = parsePolicyFeed("中国政府网", JSON.stringify(rows), now);
  assert.equal(good.length, 1);
  assert.equal(good[0].firstSeen, now.toISOString());
  assert.equal(good[0].date, "2026-12-13");
  for (const link of [
    "javascript:alert(1)", "http://www.gov.cn/zhengce/202612/content_1234567.htm",
    document.URL.replace("gov.cn", "gov.cn.example.com"), document.URL.replace("www.", "user@www."),
    document.URL + "?next=other", "//example.org/a", "/index.htm", "https://www.gov.cn:9876/",
  ]) assert.deepEqual(fn(link), []);
});

test("central bank feed requires a published date paired with the same article", () => {
  const anchor = '<font><a href="/goutongjiaoliu/113456/113469/123456/index.html">测试公告</a></font>';
  const date = '<span class="hui12">2026-12-10</span>';
  const feed = (html: string) => parsePolicyFeed("中国人民银行", html, now);
  assert.deepEqual(feed("<td>" + anchor + "</td><td>" + date + "</td>"), []);
  const result = feed("<td>" + anchor + date + "</td>")[0];
  assert.equal(result.date, "2026-12-10");
  assert.equal(result.url, "https://www.pbc.gov.cn/goutongjiaoliu/113456/113469/123456/index.html");
});

test("CSRC requires the correct channel and respects the local publication timestamp", () => {
  const channelId = "a1a078ee0bc54721ab6b148884c784a8";
  const announcement = { channelId, title: "测试通知", publishedTimeStr: "2026-12-12 23:59:59",
    url: "//www.csrc.gov.cn/csrc/c100028/c1234567/content.shtml" };
  const results = [announcement,
    { ...announcement, channelId: "other", url: announcement.url.replace("1234567", "1234568") },
    { ...announcement, publishedTimeStr: "2026-12-13 00:00:01", url: announcement.url.replace("1234567", "1234569") },
  ];
  const records = parsePolicyFeed("中国证监会", JSON.stringify({ data: { channelId, results } }), now);
  assert.equal(records.length, 1);
  assert.equal(records[0].date, "2026-12-12");
  assert.equal(records[0].url, "https:" + announcement.url);
});

test("only managed local captures persist, outages are visible, updated titles cannot inherit the past", async t => {
  const cwd = process.cwd();
  const work = mkdtempSync(join(tmpdir(), "policy-test-"));
  const dir = join(work, ".local");
  const file = join(dir, "policy-feed.json");
  const { LOCAL_SERVER_TOKEN, NITRO_HOST } = process.env;
  t.after(() => {
    process.chdir(cwd);
    for (const [key, value] of Object.entries({ LOCAL_SERVER_TOKEN, NITRO_HOST })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(file, { force: true });
    if (existsSync(dir)) rmdirSync(dir);
    rmdirSync(work);
  });
  process.chdir(work);
  process.env.NITRO_HOST = "127.0.0.1";
  delete process.env.LOCAL_SERVER_TOKEN;
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  let revision = document.TITLE;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls++;
    assert.ok(init.signal);
    assert.equal(init.redirect, "error");
    const host = new URL(url).hostname;
    if (host === "www.gov.cn") return Response.json([{ ...document, TITLE: revision }]);
    if (host === "www.csrc.gov.cn") return new Response("maintenance");
    throw new Error("network offline");
  });
  const publicFeed = await loadPolicyFeed();
  assert.equal(publicFeed.items.length, 1);
  assert.deepEqual(publicFeed.unavailable, ["中国证监会", "中国人民银行"]);
  assert.equal(existsSync(file), false);
  process.env.LOCAL_SERVER_TOKEN = "local-test-only";
  const first = loadPolicyFeed();
  assert.equal(first, loadPolicyFeed());
  await first;
  assert.equal(calls, 6);
  const stored = () => JSON.parse(readFileSync(file, "utf8")) as PolicyItem[];
  assert.equal(stored().length, 1);
  assert.equal(stored()[0].firstSeen, now.toISOString());
  t.mock.timers.tick(130_000);
  assert.equal((await loadPolicyFeed()).items[0].firstSeen, now.toISOString());
  assert.equal(calls, 9);
  assert.equal(stored().length, 1);
  t.mock.timers.tick(130_000);
  revision = "修订后的测试文件";
  await loadPolicyFeed();
  assert.equal(stored().length, 2);
  assert.equal(stored()[1].firstSeen, new Date().toISOString());
  writeFileSync(file, "corrupt");
  t.mock.timers.tick(130_000);
  assert.ok((await loadPolicyFeed()).unavailable.includes("本机政策存档"));
  assert.equal(readFileSync(file, "utf8"), "corrupt");
});
