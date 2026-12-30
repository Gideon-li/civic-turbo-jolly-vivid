import { pairedInterval } from "./contest-metrics.ts";
import type { RegimeKey } from "./regime-state.ts";

export type PoolRow = {
  symbol: string;
  industry: string;
  excess: number | null;
  selected: boolean;
  baseRank: number | null;
  regimeRank: number | null;
  neutralRank: number | null;
};
export type PoolDay = { date: string; target: string; key: RegimeKey; rows: PoolRow[] };

const controls = ["baseRank", "regimeRank", "neutralRank"] as const;
type Rank = (typeof controls)[number];
type Counts = { n: number; hits: number };
const zero: Counts = { n: 0, hits: 0 };
const ratio = (total: number, n: number) => n ? total / n : null;
const byRank = (field: Rank) => (a: PoolRow, b: PoolRow) =>
  (a[field] ?? Infinity) - (b[field] ?? Infinity) || a.symbol.localeCompare(b.symbol);

// The policy decides the basket before settlement. Every control has exactly
// the same number of positions, or stays out if it cannot form that basket.
function baskets({ date, rows }: PoolDay) {
  const seen = new Set<string>();
  const selected: PoolRow[] = [];
  for (const row of rows) {
    if (!row.symbol || !row.industry || seen.has(row.symbol) || typeof row.selected !== "boolean" ||
        controls.some(k => row[k] !== null && (!Number.isSafeInteger(row[k]) || row[k] < 1)))
      throw Error("精选池证券或排名无效 " + date + "/" + row.symbol);
    seen.add(row.symbol);
    if (row.selected) selected.push(row);
  }
  const size = selected.length;
  if (size > 5) throw Error("单日精选数量超过五只 " + date);
  selected.sort(byRank("neutralRank"));
  return [selected, ...controls.map(field => {
    if (!size) return [];
    const eligible = rows.filter(row => row[field] !== null);
    return eligible.length < size ? [] : eligible.sort(byRank(field)).slice(0, size);
  })];
}

/** Selected, original C1, regime-weighted, sector-neutral. Risk replay
 * and scorekeeping share identical orders, including on suspension days. */
export function poolOrders(day: PoolDay): string[][] {
  return baskets(day).map(group => group.map(r => r.symbol));
}

export function poolMetrics(days: PoolDay[]) {
  const stats = Array.from({ length: 4 }, () => ({
    picks: 0, n: 0, hits: 0, sum: 0, peerN: 0, peerHits: 0, peerSum: 0, sectors: new Set<string>(),
  }));
  const selected: Counts[] = [], original: Counts[] = [];
  let active = 0, paired = 0, issued = 0, previous = "", due = "";
  for (const day of days) {
    const { date, target, rows } = day;
    if (!date || !target || date <= previous || target <= date || target <= due)
      throw Error("精选池核对日期错位 " + date);
    previous = date;
    due = target;
    issued += rows.length;
    const groups = baskets(day);
    if (groups[0].length) active++;

    // Compare each security with all observable peers in the issue-day
    // universe, never just the selected members of its sector.
    const sectors = new Map<string, PoolRow[]>();
    for (const row of rows) {
      if (row.excess === null) continue;
      if (!Number.isFinite(row.excess)) throw Error("精选池超额收益无效 " + date + "/" + row.symbol);
      if (!sectors.has(row.industry)) sectors.set(row.industry, []);
      sectors.get(row.industry)!.push(row);
    }
    const daily = groups.map((group, i) => {
      const s = stats[i], counts = { n: 0, hits: 0 };
      s.picks += group.length;
      for (const row of group) {
        const { industry, excess } = row;
        s.sectors.add(industry);
        if (excess === null) continue;
        counts.n++;
        counts.hits += Number(excess > 0);
        s.sum += excess;
        const sector = sectors.get(industry)!;
        if (sector.length < 3) continue;
        // Sum differences rather than subtracting the stock from a large
        // sector total. Identical returns should always produce a tie.
        let sum = 0, scale = 0;
        for (const peer of sector) {
          if (peer === row) continue;
          sum += excess - peer.excess!;
          scale += Math.abs(excess) + Math.abs(peer.excess!);
        }
        const edge = Math.abs(sum) <= Number.EPSILON * sector.length * scale ? 0 : sum / (sector.length - 1);
        s.peerN++;
        s.peerHits += Number(edge > 0);
        s.peerSum += edge;
      }
      s.n += counts.n;
      s.hits += counts.hits;
      return counts;
    });
    // Keep idle and one-sided dates in the block bootstrap at zero weight.
    const matched = daily[0].n > 0 && daily[1].n > 0;
    if (matched) paired++;
    selected.push(matched ? daily[0] : zero);
    original.push(matched ? daily[1] : zero);
  }
  const models = stats.map(s => ({
    picks: s.picks, n: s.n, hits: s.hits, rate: ratio(s.hits, s.n), mean: ratio(s.sum, s.n),
    peerN: s.peerN, peerRate: ratio(s.peerHits, s.peerN), peerMean: ratio(s.peerSum, s.peerN),
    industries: s.sectors.size,
  }));
  return {
    dates: days.length, active, issued, coverage: ratio(models[0].picks, issued), models,
    interval: pairedInterval(selected, original), paired,
  };
}
