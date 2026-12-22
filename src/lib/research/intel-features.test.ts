import assert from "node:assert/strict";
import test from "node:test";
import type { Point } from "./contest.ts";
import { intelFeatures, sentiment, type EventFeeds, type IntelEvent } from "./intel-features.ts";

const liquor = "sh600519", peer = "sz000858", bank = "sh600036", car = "sz002594";
const date = (i: number) => new Date(Date.UTC(2025, 0, 6 + i)).toISOString().slice(0, 10);
const stamp = (i: number, clock = "12:00:00") => new Date(date(i) + "T" + clock + "+08:00").toISOString();
const key = (i: number, symbol = liquor) => date(i) + "/" + symbol;
const batches = (...days: number[]) => days.map(t => [liquor, peer, bank, car].map((symbol): Point => ({
  symbol, board: "沪市主板", regime: "震荡", t, date: date(t), ref: date(t + 3), target: date(t + 3),
  baseline: .5, up: null, x: [1, 0, 0, .4, -.25, 0, 0, 0],
})));
const item = (title: string, i: number, extra: Partial<IntelEvent> = {}): IntelEvent => ({
  title, id: title + i, source: "测试来源", publishedAt: stamp(i), firstSeen: stamp(100),
  mode: "history", ...extra,
});
// Ensure every feed has a valid historical observation, outside both windows.
const feeds = (extra: Partial<EventFeeds> = {}): EventFeeds => ({
  policy: [item("早期政策", -40), ...extra.policy ?? []],
  news: [item("早期新闻", -40), ...extra.news ?? []],
  ann: [item("早期公告", -40, { symbol: bank }), ...extra.ann ?? []],
});

test("policy tags respect Beijing publication day and the inclusive 17:15 first-seen cutoff", () => {
  const data = feeds({ policy: [
    item("资本市场改革", 0, { publishedAt: stamp(0, "23:59:59.999") }),
    item("货币政策调整", 1, { publishedAt: stamp(1, "00:00:00.000") }),
    item("股票市场调研", 0, { mode: "observed", firstSeen: stamp(1, "17:15:00.000") }),
    item("股票市场改革", 0, { mode: "observed", firstSeen: stamp(1, "17:15:00.001") }),
    item("股票市场支持", 1, { mode: "observed", firstSeen: stamp(1, "15:00:00") }),
  ] });
  const { factors, coverage } = intelFeatures(batches(0, 1, 2), data);
  assert.deepEqual([0, 1, 2].map(i => factors.get(key(i))![0][0]), [0, 2, 5]);
  assert.deepEqual(coverage.byKind.find(t => t.kind === "policy"),
    { kind: "policy", n: 6, observed: 3, latest: date(1), dates: 3 });
  assert.equal(coverage.market.count, 5);
  assert.equal(intelFeatures(batches(1), data).coverage.byKind.find(t => t.kind === "policy")?.observed, 1);
});

test("news weights decay over three calendar days, move to the prior window after seven and expire after 28", () => {
  const data = feeds({ news: [item("贵州茅台首次回购", 0)] });
  const { factors, coverage } = intelFeatures(batches(1, 4, 7, 8, 28, 29), data);
  const news = (i: number) => factors.get(key(i))![1];
  const heat = (i: number) => factors.get(key(i))![2];
  assert.deepEqual(news(1).slice(10), [1, 1, .5, 1, 0]);
  assert.equal(news(4)[11], .5);
  assert.equal(news(7)[11], .25);
  assert.deepEqual(heat(1), [1, 1, 0, Math.log(2), Math.log(2) * .4, Math.log(2) * -.25]);
  for (const i of [8, 28]) {
    assert.ok(news(i).every(x => x === 0));
    assert.deepEqual(heat(i).slice(0, 4), [0, 0, 1, Math.log(.75)]);
  }
  assert.ok(heat(29).every(x => x === 0));
  assert.equal(coverage.detail[liquor].heat, null);
  assert.deepEqual(coverage.news, { count: 0, tone: null });
});

test("deduplicate normalized titles for seven days without merging announcements from different issuers", () => {
  const data = feeds({
    news: [item("贵州茅台 Ａ 股", 0), item("贵州茅台a股", 7), item("贵州茅台Ａ股", 8)],
    ann: [item("首次回购公告", 0, { symbol: liquor }), item("首次回购公告", 0, { symbol: peer, id: "peer" }),
      item("首次回购公告", 0, { symbol: liquor, id: "copy" })],
  });
  const { factors, coverage } = intelFeatures(batches(1, 8, 9), data);
  assert.deepEqual([1, 8, 9].map(i => factors.get(key(i))![1][0]), [1, 0, 1]);
  assert.deepEqual([liquor, peer, bank].map(s => factors.get(key(1, s))![3][0]), [1, 1, 0]);
  assert.equal(coverage.byKind.find(t => t.kind === "news")?.n, 3);
  assert.equal(coverage.byKind.find(t => t.kind === "ann")?.n, 3);
});

test("industry exposure, direct mentions, monetary policy and issuer-only announcements remain distinct", () => {
  const data = feeds({
    policy: [item("央行降准", 0), item("支持汽车行业发展", 0), item("资本市场监管", 0)],
    news: [item("600519 净利润增长", 0), item("白酒板块走弱", 0), item("16005190", 0), item("比亚迪", 0)],
    ann: [item("业绩预减", 0, { symbol: liquor })],
  });
  const { factors, coverage: { detail, market, news } } = intelFeatures(batches(1), data);
  assert.deepEqual(market, { count: 2, tone: 1 / 3 });
  assert.deepEqual(news, { count: 4, tone: 0 });
  assert.deepEqual(factors.get(key(1))!.map(v => v.length), [12, 15, 6, 5]);
  assert.ok(factors.get(key(1))!.flat().every(Number.isFinite));
  assert.deepEqual(factors.get(key(1))![0].slice(-2), [1, 1]);
  assert.deepEqual(detail[liquor].sector, { count: 2, tone: 0 });
  assert.deepEqual(detail[liquor].direct, { count: 1, tone: .5 });
  assert.deepEqual(detail[liquor].ann, { count: 1, tone: -.5 });
  assert.deepEqual(detail[liquor].policy, { count: 0, tone: null });
  assert.deepEqual(detail[peer].sector, detail[liquor].sector);
  assert.equal(detail[peer].direct.count + detail[peer].ann.count, 0);
  assert.equal(detail[bank].sector.count, 0);
  assert.equal(detail[bank].policy.tone, .5);
  assert.equal(detail[car].policy.tone, .5);
  assert.deepEqual(detail[car].direct, { count: 1, tone: 0 });
});

test("headline polarity is unsigned for contradictions, corrections and explicit denials", () => {
  for (const text of ["净利润增长但股东减持", "澄清减持传闻", "未回购", "取消降准", "业绩预增修正", "首次增持？", "临时公告"])
    assert.equal(sentiment(text), 0, text);
  assert.equal(sentiment("首次回购股份"), 1);
  assert.equal(sentiment("业绩预亏"), -1);
});

test("future events, later cross sections and outcome labels cannot affect prior feature vectors", () => {
  const early = feeds({ news: [item("贵州茅台大涨", 0)] });
  const later = feeds({
    news: [item("贵州茅台领跌", 4), item("贵州茅台大涨", 0)],
    policy: [item("白酒行业政策", 2)],
    ann: [item("业绩扭亏", 0, { symbol: liquor, mode: "observed", firstSeen: stamp(3) })],
  });
  const prefix = intelFeatures(batches(1, 2), early);
  assert.deepEqual(intelFeatures(batches(1, 2), later), prefix);
  const full = batches(1, 2, 3, 7);
  for (const point of full.flat()) point.up = point.t % 2 === 0;
  const result = intelFeatures(full, later);
  for (const [k, row] of prefix.factors) assert.deepEqual(result.factors.get(k), row);
  assert.equal(result.coverage.detail[liquor].ann.count, 1);
  assert.equal(result.coverage.detail[liquor].direct.count, 2);
});

test("invalid provenance, impossible time order and missing sources fail closed", () => {
  assert.equal(sentiment("该项目未获批"), 0);
  assert.equal(sentiment("不支持该项目"), 0);
  assert.throws(() => intelFeatures([[...batches(1)[0], ...batches(2)[0]]], feeds()), /异常/);
  assert.throws(() => intelFeatures(batches(2, 1), feeds()), /乱序/);
  assert.throws(() => intelFeatures(batches(2), { ...feeds(), news: [] }), /缺少/);
  for (const extra of [{ symbol: "xx123456" }, { symbol: liquor, firstSeen: stamp(-1) },
    { symbol: liquor, firstSeen: "2025-01-01" }, { symbol: bank, publishedAt: "2025-02-31T00:00:00.000Z" }])
    assert.throws(() => intelFeatures(batches(1), feeds({ ann: [item("测试", 0, extra)] })), /异常/);
});
