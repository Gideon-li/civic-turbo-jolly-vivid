import type { loadMarketIntel } from "./market-intel.server.ts";
import type { PolicyItem } from "./policy-feed.server.ts";

type Snapshot = Awaited<ReturnType<typeof loadMarketIntel>>;
export type TimingIntel = {
  up: number | null;
  down: number | null;
  broken: number | null;
  breakRate: number | null;
  /** Distinct matching headlines. No matches on an incomplete feed is unknown. */
  policyCount: number | null;
  policyComplete: boolean;
  events: PolicyItem[];
  fundingDate: string | null;
  /** 沪深两市融资净买入，亿元。 */
  netBuying: number | null;
};

// Only accept already canonicalized articles from the three parsed feeds.
const official = new Map([
  ["中国政府网", /^https:\/\/www\.gov\.cn\/zhengce\/(?:(?:content|zhengceku)\/)?(?:\d{6}|\d{4}-\d\d\/\d\d)\/content_\d+\.htm$/],
  ["中国证监会", /^https:\/\/www\.csrc\.gov\.cn\/csrc\/(?:c100028|c106311)\/c\d+\/content\.shtml$/],
  ["中国人民银行", /^https:\/\/www\.pbc\.gov\.cn\/goutongjiaoliu\/113456\/113469\/\d+\/index\.html$/],
]);
// An event tag is about the topic only. It carries no bullish/bearish sign.
const topic = /货币政策|准备金率|降准|降息|加息|利率|逆回购|公开市场操作|流动性|再贷款|LPR|MLF|资本市场|证券市场|上市公司|股票发行|并购重组|融资融券|交易规则|投资者保护|监管|行政处罚|退市|印花税|财政政策|特别国债/i;

export function timingSession(date: string) {
  const ms = Date.parse(date);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date &&
    ![0, 6].includes(new Date(ms).getUTCDay());
}

function validEvent(item: PolicyItem, day: string, cutoff: number) {
  const { title, url, source, firstSeen } = item;
  return item.date === day && typeof url === "string" && official.get(source)?.test(url) &&
    typeof title === "string" && !!title.trim() && title.length <= 300 && !/[<>�]/.test(title) &&
    observed(firstSeen, Date.parse(day + "T00:00:00+08:00"), cutoff);
}

function observed(iso: string, earliest: number, latest: number) {
  // All three feeds store UTC ISO strings. Date.parse alone normalizes invalid dates.
  const ms = Date.parse(iso);
  return ms >= earliest && ms <= latest && new Date(ms).toISOString() === iso;
}

function recordPolicy(result: TimingIntel, feed: Snapshot["policy"], day: string, cutoff: number) {
  if (!feed || !Array.isArray(feed.items) || !Array.isArray(feed.sources) || !Array.isArray(feed.unavailable)) return;
  const sources = new Set(feed.sources.filter(source => !feed.unavailable.includes(source)));
  result.policyComplete = feed.unavailable.length === 0 && [...official.keys()].every(s => sources.has(s));
  const articles = new Set<string>();
  const titles = new Set<string>();
  for (const item of feed.items) {
    if (item?.date !== day) continue;
    const { title, url, source, firstSeen } = item;
    if (!sources.has(source) || !validEvent(item, day, cutoff)) {
      result.policyComplete = false;
      continue;
    }
    const key = title.normalize("NFKC").replace(/\s+/g, "").toUpperCase();
    if (!topic.test(key) || titles.has(key) || articles.has(url)) continue;
    titles.add(key);
    articles.add(url);
    if (result.events.length < 6) result.events.push({ title, url, source, firstSeen, date: day });
  }
  if (titles.size || result.policyComplete) result.policyCount = titles.size;
}

/** Recheck the persisted snapshot before returning any outbound links to UI. */
export function validTimingIntel(value: TimingIntel, day: string, cutoff: number): boolean {
  if (!value || typeof value.policyComplete !== "boolean" || !Array.isArray(value.events)) return false;
  const { up,down,broken,breakRate,fundingDate,netBuying,policyCount,policyComplete,events } = value;
  if (![up,down,broken].every(n => n === null || (Number.isSafeInteger(n) && n >= 0))) return false;
  if (breakRate !== (up !== null && broken !== null && up + broken > 0 ? broken / (up + broken) : null)) return false;
  if (fundingDate === null ? netBuying !== null : !timingSession(fundingDate) || fundingDate > day ||
      Date.parse(day) - Date.parse(fundingDate) > 7 * 86400000 || !Number.isFinite(netBuying)) return false;
  if (policyCount === null) return !policyComplete && !events.length;
  if (!Number.isSafeInteger(policyCount) || policyCount < 0 || policyCount > 72 ||
      (!policyComplete && !policyCount) || events.length !== Math.min(policyCount, 6)) return false;
  return events.every(event => event && validEvent(event, day, cutoff)) &&
    new Set(events.map(e => e.url)).size === events.length;
}

/** Call once after the live observation finishes. A historical date alone does
 * not prove that a disclosure or balance was available at an earlier close. */
export function timingIntel(data: Snapshot | null, asOf: string, now: Date): TimingIntel {
  const result: TimingIntel = {
    up: null, down: null, broken: null, breakRate: null,
    policyCount: null, policyComplete: false, events: [], fundingDate: null, netBuying: null,
  };
  const close = Date.parse(asOf + "T17:15:00+08:00");
  const cutoff = now.getTime();
  if (!data || data.date !== asOf || !timingSession(asOf) || !(cutoff >= close)) return result;

  const { limits, funding, limitSavedAt } = data;
  if (limits && limits.date === asOf && limits.sourceUrl === "https://quote.eastmoney.com/ztb/" &&
      (limitSavedAt === null || observed(limitSavedAt, close, cutoff))) {
    const count = (n: number | null) => n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null;
    const up = count(limits.up), down = count(limits.down), broken = count(limits.broken);
    if (up || down || broken) {
      result.up = up;
      result.down = down;
      result.broken = broken;
      if (up !== null && broken !== null && up + broken > 0) result.breakRate = broken / (up + broken);
    }
  }
  if (funding?.source === "东方财富 · 沪深融资融券汇总" && timingSession(funding.date) && funding.date <= asOf &&
      Date.parse(asOf) - Date.parse(funding.date) <= 7 * 86400000 && Array.isArray(funding.items)) {
    const values = funding.items.filter(item => item?.label === "融资净买入");
    if (values.length === 1 && values[0].unit === "亿元" && Number.isFinite(values[0].value)) {
      result.fundingDate = funding.date;
      result.netBuying = values[0].value;
    }
  }
  recordPolicy(result, data.policy, asOf, cutoff);
  return result;
}
