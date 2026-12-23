import { CALIBRATION_UNIVERSE as stocks } from "./calibration-universe.ts";
import type { Point } from "./contest.ts";
import { marketSessions, snapshot, type Regime } from "./market-study.ts";
import type { Bar } from "./types.ts";

export const regimeNames = {
  bull: "牛市趋势", bear: "熊市趋势", range: "震荡整理", policy: "政策活跃", rotation: "热点轮动",
} as const;
export type RegimeKey = keyof typeof regimeNames;
export type MarketState = {
  key: RegimeKey; trend: Regime; month: number; breadth: number;
  policies: number; policyThreshold: number; rotation: number; leaders: string[];
};
const byTrend = { 偏强: "bull", 偏弱: "bear", 震荡: "range" } as const;
const industry = new Map(stocks.map(s => [s.symbol, s.industry]));

// The market count is repeated for each symbol and heat for each industry.
// Collapse both before ranking, rejecting inconsistent copies.
function dailyInputs(batch: Point[], factors: Map<string, number[][]>) {
  const date = batch[0].date;
  const heat = new Map<string, number>();
  const symbols = new Set<string>();
  let policies = -1;
  for (const row of batch) {
    const name = industry.get(row.symbol);
    const columns = factors.get(date + "/" + row.symbol);
    const count = columns?.[0]?.[0], hot = columns?.[2]?.[3];
    if (row.date !== date || !name || symbols.has(row.symbol) || count === undefined ||
        !Number.isInteger(count) || count < 0 || (policies >= 0 && policies !== count) ||
        hot === undefined || !Number.isFinite(hot) || (heat.has(name) && heat.get(name) !== hot))
      throw Error("市场环境样本或情报不一致 " + date + "/" + row.symbol);
    policies = count;
    heat.set(name, hot);
    symbols.add(row.symbol);
  }
  return { heat, policies, symbols };
}

/** Classify at the prediction close. Inputs use the B2 availability cutoff.
 * The sectors in both five-session windows use the same eligible members. */
export function classifyMarket(batches: Point[][], bars: Map<string, Bar[]>, factors: Map<string, number[][]>) {
  const index = bars.get("sh000300");
  if (!index?.length || !batches.length) throw Error("缺少市场环境样本");
  const pool = stocks.flatMap(({ symbol, industry }) => {
    const series = bars.get(symbol);
    return series ? [{ symbol, industry, bars: series }] : [];
  });
  const sessions = marketSessions(index, pool, stocks.length);
  const result = new Map<string, MarketState>();
  const history: number[] = [];
  let previous = "";
  for (const batch of batches) {
    const date = batch[0]?.date;
    const session = sessions.get(date);
    if (!session || date <= previous) throw Error("市场环境日期缺失或乱序 " + date);
    previous = date;
    const { policies, heat, symbols } = dailyInputs(batch, factors);
    const members = session.members.filter(m => symbols.has(m.symbol));
    if (members.length !== batch.length || members.length < stocks.length * .8)
      throw Error("市场环境行情未对齐 " + date);
    const { regime: trend, month, breadth } = session;
    const sectors = snapshot({ ...session, members }).industries.filter(s => s.count >= 3);
    if (![month, breadth, ...sectors.flatMap(s => [s.relative, s.change])].every(Number.isFinite) ||
        month <= -1) throw Error("市场环境行情无效 " + date);
    const current = sectors.slice(0, 3);
    const leaders = current.map(s => s.name);
    const prior = sectors.slice().sort((a, b) => (b.relative - b.change) - (a.relative - a.change))
      .slice(0, 3).map(s => s.name);
    const rotation = leaders.length === 3 ? leaders.filter(name => !prior.includes(name)).length / 3 : 0;
    const rotating = rotation === 1 && current.filter(s => s.relative >= .02).length >= 2 &&
      leaders.filter(name => heat.get(name)! > 0).length >= 2;

    // Strictly above the prior 80th percentile, with a two-headline floor.
    // Warm up on 20 sessions and never include the current count in its own cutoff.
    const ordered = history.slice(-60).sort((a, b) => a - b);
    const policyThreshold = Math.max(2, 1 + (ordered[Math.ceil(.8 * ordered.length) - 1] ?? 0));
    const active = ordered.length >= 20 && policies >= policyThreshold;
    const key = active ? "policy" : rotating ? "rotation" : byTrend[trend];
    result.set(date, { key, trend, month, breadth, policies, policyThreshold, rotation, leaders });
    history.push(policies);
  }
  return result;
}
