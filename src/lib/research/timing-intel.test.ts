import assert from "node:assert/strict";
import { test } from "node:test";
import { timingIntel } from "./timing-intel.ts";
import type { PolicyItem } from "./policy-feed.server.ts";

type Snapshot = NonNullable<Parameters<typeof timingIntel>[0]>;
const date = "2026-12-15";
const now = new Date(date + "T17:30:00+08:00");
const sources = ["中国政府网", "中国证监会", "中国人民银行"];
function article(patch: Partial<PolicyItem> = {}): PolicyItem {
  return { title: "货币政策执行报告", date, source: sources[0],
    url: "https://www.gov.cn/zhengce/202612/content_1234567.htm", firstSeen: now.toISOString(), ...patch };
}
function snapshot(items: PolicyItem[] = []): Snapshot {
  return {
    date, local: true, archiveError: false, limitSavedAt: null,
    limits: { date, up: 50, down: 0, broken: 10, breakRate: 0.8, maxStreak: 5, scope: "",
      source: "东方财富 · 沪深涨跌停专题", sourceUrl: "https://quote.eastmoney.com/ztb/" },
    funding: { date: "2026-12-14", source: "东方财富 · 沪深融资融券汇总", note: "",
      items: [{ label: "融资买入额", value: 30, unit: "亿元" }, { label: "融资净买入", value: -2.15, unit: "亿元" }] },
    policy: { items, sources: [...sources], unavailable: [] },
  };
}

test("intel is only usable after the aligned completed mainland close", () => {
  const s = snapshot([article()]);
  const empty = timingIntel(null, date, now);
  assert.deepEqual(empty, { up: null, down: null, broken: null, breakRate: null, policyCount: null,
    policyComplete: false, events: [], fundingDate: null, netBuying: null });
  assert.deepEqual(timingIntel(s, "2026-12-14", now), empty);
  for (const day of ["2026-02-29", "2026-12-13", "2026-12-16"]) {
    assert.deepEqual(timingIntel({ ...s, date: day }, day, now), empty);
  }
  assert.deepEqual(timingIntel(s, date, new Date(NaN)), empty);
  assert.deepEqual(timingIntel(s, date, new Date(date + "T17:14:59+08:00")), empty);
  assert.equal(timingIntel(s, date, new Date(date + "T17:15:00+08:00")).up, 50);
});

test("limit statistics keep true zeros and reconstruct the ratio only from matching known counts", () => {
  const s = snapshot();
  const stats = timingIntel(s, date, now);
  assert.deepEqual([stats.up,stats.down,stats.broken,stats.breakRate], [50,0,10,1/6]);
  for (const stamp of ["2026-12-15T09:30:00.001Z", "2026-12-15T09:14:59.000Z", "bad"]) {
    assert.equal(timingIntel({ ...s, limitSavedAt: stamp }, date, now).up, null);
  }
  assert.equal(timingIntel({ ...s, limitSavedAt: now.toISOString() }, date, now).up, 50);
  for (const patch of [{ date:"2026-12-14" }, { sourceUrl:"https://example.org/" }, { up:0, broken:0 }]) {
    assert.equal(timingIntel({ ...s, limits:{ ...s.limits!, ...patch } }, date, now).up, null);
  }
  for (const up of [null, NaN, -1, 1.5]) {
    const partial = timingIntel({ ...s, limits:{ ...s.limits!, up } }, date, now);
    assert.deepEqual([partial.up,partial.down,partial.broken,partial.breakRate], [null,0,10,null]);
  }
});

test("funding uses net purchases in hundred million yuan and preserves the actual report date", () => {
  const s = snapshot();
  const f = s.funding!;
  const check = (patch: Partial<typeof f>) => {
    const r = timingIntel({ ...s, funding:{ ...f,...patch } }, date, now);
    return [r.fundingDate,r.netBuying];
  };
  assert.deepEqual(check({}), ["2026-12-14",-2.15]);
  assert.deepEqual(check({date:"2026-12-08"}), ["2026-12-08",-2.15]);
  assert.deepEqual(check({date,items:[{ ...f.items[1],value:0 }]}), [date,0]);
  for (const d of ["2026-12-16", "2026-12-07", "2026-12-13", "2026-11-31"]) {
    assert.deepEqual(check({date:d}), [null,null]);
  }
  for (const items of [[], [f.items[0]], [...f.items, f.items[1]],
    [{ ...f.items[1],unit:"元" }], [{ ...f.items[1],value:Infinity }]]) {
    assert.deepEqual(check({items}), [null,null]);
  }
});

test("policy events use same-date official headlines known at issue, deduplicate syndication and bound display", () => {
  const csrc = article({ source: sources[1], title: "上市公司监管规则",
    url: "https://www.csrc.gov.cn/csrc/c100028/c1234567/content.shtml" });
  const pbc = article({ source: sources[2], title: "货币 政策执行报告",
    url: "https://www.pbc.gov.cn/goutongjiaoliu/113456/113469/123456/index.html" });
  const gov = article();
  const s = snapshot([gov, gov, pbc, csrc, article({ title:"其他通知" }),
    article({ date:"2026-12-14", title:"资本市场新规" })]);
  const before = structuredClone(s);
  const stats = timingIntel(s,date,now);
  assert.equal(stats.policyComplete,true);
  assert.equal(stats.policyCount,2);
  assert.deepEqual(stats.events,[gov,csrc]);
  assert.deepEqual(s,before);
  const many = Array.from({length:10}, (_,i) => article({ title:"LPR公告" + i,
    url:"https://www.gov.cn/zhengce/202612/content_" + i + ".htm" }));
  const result = timingIntel(snapshot(many),date,now);
  assert.equal(result.policyCount,10);
  assert.deepEqual(result.events,many.slice(0,6));
});

test("missing or untrusted feeds cannot imply no policy event", () => {
  const s = snapshot([article({ title:"一般性会议通知" })]);
  assert.equal(timingIntel(s,date,now).policyCount,0);
  s.policy!.sources.pop();
  assert.equal(timingIntel(s,date,now).policyCount,null);
  s.policy!.items.push(article());
  const partial = timingIntel(s,date,now);
  assert.equal(partial.policyCount,1);
  assert.equal(partial.policyComplete,false);
  for (const item of [
    article({ source:"中国证监会" }), article({ source:"其他" }),
    article({ url:"https://www.gov.cn.example.org/zhengce/202612/content_1234567.htm" }),
    article({ url:"javascript:alert(1)" }), article({ firstSeen:"bad" }),
    article({ firstSeen:"2026-12-14T15:59:59.999Z" }), article({ firstSeen:"2026-12-15T09:30:00.001Z" }),
  ]) {
    const result = timingIntel(snapshot([item]),date,now);
    assert.equal(result.policyCount,null);
    assert.equal(result.policyComplete,false);
    assert.deepEqual(result.events,[]);
  }
});
