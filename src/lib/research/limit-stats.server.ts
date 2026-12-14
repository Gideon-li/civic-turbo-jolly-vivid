import { marketClock } from "./history-data.ts";

export interface LimitStats {
  date: string;
  up: number | null;
  down: number | null;
  broken: number | null;
  /** Distinct stocks that touched a limit up but did not close there / all that touched it. */
  breakRate: number | null;
  maxStreak: number | null;
  source: string;
  sourceUrl: string;
  scope: string;
}

type Pool = { codes: Set<string>; maxStreak: number | null };
type Topic = "ZT" | "DT" | "ZB";
const size = 500;
const minute = 60_000;
const sourceUrl = "https://quote.eastmoney.com/ztb/";
const attribution = {
  source: "东方财富 · 沪深涨跌停专题", sourceUrl,
  scope: "按东方财富涨停、跌停、炸板股池统计沪深 A 股，不含北交所。炸板率为炸板家数占涨停与炸板家数之和的比例。",
};

export function savedLimits(raw: unknown, date: string, now = new Date()) {
  const value = raw as LimitStats & {firstSeen: string};
  if (!value || value.date !== date || !eligible(date, now) || value.sourceUrl !== sourceUrl) return null;
  const seen = Date.parse(value.firstSeen);
  if (!Number.isFinite(seen) || seen > now.getTime() || !eligible(date, new Date(seen))) return null;
  const { up, down, broken, maxStreak } = value;
  if ((!up && !down && !broken) || [up, down, broken, maxStreak].some(n =>
    n !== null && (!Number.isSafeInteger(n) || n < 0))) return null;
  return {
    ...attribution, date, up, down, broken, maxStreak, firstSeen: new Date(seen).toISOString(),
    breakRate: up !== null && broken !== null && up + broken > 0 ? broken / (up + broken) : null,
  };
}

function eligible(date: string, now: Date) {
  if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date)) return false;
  const session = new Date(date);
  if (!Number.isFinite(session.getTime()) || session.toISOString().slice(0, 10) !== date ||
    [0, 6].includes(session.getUTCDay())) return false;
  const closed = marketClock(now);
  return date < closed.date || (date === closed.date && closed.minutes >= 17 * 60 + 15);
}

// qdate can be the latest session even when asking the provider for an older date.
// A count or a matching request URL alone cannot establish an observation date.
async function readPool(topic: Topic, day: string, request: typeof fetch, signal: AbortSignal): Promise<Pool | null> {
  let total: number | undefined;
  const seen = new Set<string>();
  const codes = new Set<string>();
  let maxStreak: number | null = 0;
  for (let page = 0; page < 12; page++) {
    const url = "https://push2ex.eastmoney.com/getTopic" + topic + "Pool" +
      "?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt&sort=c:asc&date=" + day +
      "&pageindex=" + page + "&pagesize=" + size;
    const response = await request(url, {
      headers: { Referer: sourceUrl, "User-Agent": "Mozilla/5.0 HengyanResearch" }, signal,
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const data = payload?.data;
    if (payload?.rc !== 0 || String(data?.qdate) !== day || !Array.isArray(data.pool) ||
      !Number.isSafeInteger(data.tc) || data.tc < 0 || data.tc > 12 * size ||
      (total !== undefined && data.tc !== total) || data.pool.length !== Math.min(size, data.tc - seen.size)) {
      return null;
    }
    total = data.tc;
    for (const row of data.pool) {
      const code = row?.c;
      if (typeof code !== "string" || !/^\d{6}$/.test(code) || seen.has(code)) return null;
      seen.add(code);
      // The provider's raw total can also include Beijing listings.
      if (/^(92|[48])/.test(code)) continue;
      if (!(row.m === 0 && /^(00|30)/.test(code)) && !(row.m === 1 && /^(60|68)/.test(code))) return null;
      codes.add(code);
      if (topic === "ZT" && maxStreak !== null) {
        maxStreak = Number.isSafeInteger(row.lbc) && row.lbc > 0 ? Math.max(maxStreak, row.lbc) : null;
      }
    }
    if (seen.size === total) return { codes, maxStreak: codes.size ? maxStreak : null };
  }
  return null;
}

async function fetchStats(date: string, request: typeof fetch, timeout: number): Promise<LimitStats | null> {
  const signal = AbortSignal.timeout(timeout);
  const day = date.replaceAll("-", "");
  const [zt, dt, zb] = await Promise.all((["ZT", "DT", "ZB"] as const).map(topic =>
    readPool(topic, day, request, signal).catch(() => null)));
  const up = zt?.codes.size ?? null;
  const down = dt?.codes.size ?? null;
  const broken = zb?.codes.size ?? null;
  // Empty datasets also occur on holidays or before the provider publishes.
  if (!up && !down && !broken) return null;
  if (zt && [...zt.codes].some(c => dt?.codes.has(c) || zb?.codes.has(c))) return null;
  return {
    date, up, down, broken, maxStreak: zt?.maxStreak ?? null,
    breakRate: up !== null && broken !== null && up + broken > 0 ? broken / (up + broken) : null,
    ...attribution,
  };
}

export function createLimitStatsLoader(request: typeof fetch, clock = () => new Date(), timeout = 5500) {
  const cache = new Map<string, { expires: number; value: LimitStats | null }>();
  const pending = new Map<string, Promise<LimitStats | null>>();
  const starts: number[] = [];
  return async (date: string): Promise<LimitStats | null> => {
    const now = clock();
    if (!eligible(date, now)) return null;
    const cached = cache.get(date);
    if (cached && cached.expires > now.getTime()) return cached.value;
    const active = pending.get(date);
    if (active) return active;
    while (starts.length && starts[0] <= now.getTime() - minute) starts.shift();
    if (pending.size >= 2 || starts.length >= 4) return null;
    starts.push(now.getTime());
    const job = fetchStats(date, request, timeout);
    pending.set(date, job);
    try {
      const value = await job;
      const full = value && value.up !== null && value.down !== null && value.broken !== null;
      cache.delete(date);
      if (cache.size >= 16) cache.delete(cache.keys().next().value!);
      cache.set(date, { expires: clock().getTime() + (full ? 5 : 1) * minute, value });
      return value;
    } finally {
      pending.delete(date);
    }
  };
}

export const loadLimitStats = createLimitStatsLoader(fetch);
