type Member = { symbol: string; industry: string };
type Input = Member & { p: number };
type Ranked = Member & { neutralRank: number | null };
type SectorScore = {
  edge: number;
  peers: number;
  peerMean: number | null;
  peerRank: number;
  neutralRank: number | null;
};

const noise = 16 * Number.EPSILON;
const bySymbol = (a: Member, b: Member) => a.symbol.localeCompare(b.symbol);

function validate(rows: Member[]) {
  const seen = new Set<string>();
  for (const { symbol, industry } of rows) {
    if (typeof symbol !== "string" || !symbol.trim() || symbol !== symbol.trim() || seen.has(symbol) ||
        typeof industry !== "string" || !industry.trim() || industry !== industry.trim())
      throw Error("行业中性样本重复或缺少行业、代码");
    seen.add(symbol);
  }
}

// Anchor every near-tie to the largest value in its run. An epsilon comparator
// alone is non-transitive and can change the order after a feed reshuffle.
function ordered<T extends Member>(rows: T[], value: (r: T) => number) {
  const sorted = rows.slice().sort((a, b) => value(b) - value(a) || bySymbol(a, b));
  for (let i = 0; i < sorted.length;) {
    let end = i + 1;
    while (end < sorted.length && value(sorted[i]) - value(sorted[end]) <= noise) end++;
    if (end - i > 1) sorted.splice(i, end - i, ...sorted.slice(i, end).sort(bySymbol));
    i = end;
  }
  return sorted;
}

/** Demean over the full issue-day sector before applying any confidence filter.
 * Peer mean excludes the stock for display. Edge includes it for zero centering. */
export function neutralize(rows: Input[]): Map<string, SectorScore> {
  validate(rows);
  const groups = new Map<string, Input[]>();
  for (const r of rows.slice().sort(bySymbol)) {
    if (!Number.isFinite(r.p) || r.p < 0 || r.p > 1) throw Error("行业跑赢概率无效");
    if (!groups.has(r.industry)) groups.set(r.industry, []);
    groups.get(r.industry)!.push(r);
  }
  const scores = new Map<string, SectorScore>();
  const candidates: Input[] = [];
  for (const group of groups.values()) {
    const n = group.length;
    let sum = 0, correction = 0, min = 1, max = 0;
    for (const { p } of group) {
      const next = sum + p;
      correction += sum >= p ? (sum - next) + p : (p - next) + sum;
      sum = next;
      min = Math.min(min, p);
      max = Math.max(max, p);
    }
    const mean = (sum + correction) / n;
    const flat = max - min <= noise;
    ordered(group, r => r.p).forEach(({ symbol, p }, i) => {
      const diff = p - mean;
      scores.set(symbol, {
        edge: flat || Math.abs(diff) <= noise ? 0 : diff,
        peers: n - 1,
        peerMean: n === 1 ? null : Math.max(0, Math.min(1, (sum - p + correction) / (n - 1))),
        peerRank: i + 1,
        neutralRank: null,
      });
    });
    if (n >= 3 && !flat) candidates.push(...group);
  }
  ordered(candidates, r => scores.get(r.symbol)!.edge).forEach((r, i) => {
    scores.get(r.symbol)!.neutralRank = i + 1;
  });
  return scores;
}

/** Use original ranks from the full pool, allowing gaps after eligibility checks. */
export function selectDiversified(rows: Ranked[], limit: number, perIndustry: number): string[] {
  validate(rows);
  if (![limit, perIndustry].every(n => Number.isSafeInteger(n) && n >= 0))
    throw Error("精选名额无效");
  const eligible = rows.filter(r => {
    if (r.neutralRank === null) return false;
    if (!Number.isSafeInteger(r.neutralRank) || r.neutralRank < 1) throw Error("行业中性名次无效");
    return true;
  });
  eligible.sort((a, b) => a.neutralRank! - b.neutralRank! || bySymbol(a, b));
  const counts = new Map<string, number>();
  const picked: string[] = [];
  for (const { symbol, industry } of eligible) {
    if (picked.length === limit) break;
    const used = counts.get(industry) ?? 0;
    if (used >= perIndustry) continue;
    counts.set(industry, used + 1);
    picked.push(symbol);
  }
  return picked;
}
