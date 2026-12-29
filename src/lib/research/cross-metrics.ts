import { pairedInterval } from "./contest-metrics.ts";

export type PickRow = {
  symbol: string;
  date: string;
  target: string;
  probs: number[];
  original: number;
  momentum: number;
  excess: number | null;
};

const ORIGINAL = 7; // Six independent candidates and their combination precede B1.
const SIZE = ORIGINAL + 2;
const TOP = 10;
const mean = (total: number, n: number) => n ? total / n : null;
const probability = (p: number) => Number.isFinite(p) && p >= 0 && p <= 1;
const score = (row: PickRow, i: number) =>
  i < ORIGINAL ? row.probs[i] : i === ORIGINAL ? row.original : row.momentum;

/** Ascending, one-based midranks, in the original order. [6, 2, 6] -> [2.5, 1, 2.5]. */
export function ranks(values: number[]): number[] {
  for (const value of values) if (!Number.isFinite(value)) throw Error("横截面秩输入无效");
  const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  const result = new Array<number>(values.length);
  for (let start = 0; start < order.length;) {
    let end = start + 1;
    while (end < order.length && values[order[end]] === values[order[start]]) end++;
    const midrank = (start + 1 + end) / 2;
    for (let i = start; i < end; i++) result[order[i]] = midrank;
    start = end;
  }
  return result;
}

// Compute the centered ranks once per model and date, then reuse for all pairs.
function rankVector(values: number[]) {
  if (values.length < 2) return null;
  const center = (values.length + 1) / 2;
  const centered = ranks(values).map(r => r - center);
  const length = Math.sqrt(centered.reduce((total, r) => total + r * r, 0));
  return length ? { centered, length } : null;
}
type RankVector = ReturnType<typeof rankVector>;

function correlation(a: RankVector, b: RankVector) {
  if (!a || !b) return null;
  let numerator = 0;
  for (let i = 0; i < a.centered.length; i++) numerator += a.centered[i] * b.centered[i];
  return Math.max(-1, Math.min(1, numerator / (a.length * b.length)));
}

/** Returns the full actionable order. An entirely flat cross section or a
 * universe smaller than ten produces no basket. Outcome availability never
 * affects membership. */
export function orderedPicks(rows: PickRow[], i: number): PickRow[] {
  if (!Number.isInteger(i) || i < 0 || i >= SIZE) throw Error("横截面模型编号无效");
  // This helper is also called on its own for live signals and simulated trades.
  // A missing score must not be treated as a tie and sorted by symbol.
  for (const row of rows) {
    const value = score(row, i);
    if (i === SIZE - 1 ? !Number.isFinite(value) : !probability(value))
      throw Error("横截面排名分数无效");
  }
  if (rows.length < TOP || rows.every(row => score(row, i) === score(rows[0], i))) return [];
  return rows.slice().sort((a, b) => score(b, i) - score(a, i) || a.symbol.localeCompare(b.symbol));
}

type Counts = { hits: number; n: number };
const empty = { hits: 0, n: 0 };

/** Each non-empty day represents one matured issue date. Predictions with no
 * observable return still participate in pair comparisons and basket creation.
 * IC alone re-ranks on the observed subset. All cross-sectional correlations
 * receive equal weight by date, while hit rates pool the actual observations. */
export function crossMetrics(days: PickRow[][]) {
  const stats = Array.from({ length: SIZE }, () => ({
    correct: 0, loss: 0, ic: 0, icDays: 0, topDates: 0, topTies: 0, topN: 0, topHits: 0,
    topSum: 0, daily: [] as Counts[],
  }));
  const pairs = stats.flatMap((_, i) => stats.slice(i + 1).map((_, k) => ({
    i, j: i + 1 + k, sum: 0, count: 0, common: 0, places: 0,
  })));
  let dates = 0, n = 0, wins = 0, total = 0, last = "", due = "";
  for (const rows of days) {
    if (!rows.length) continue;
    const { date, target } = rows[0];
    if (!date || !target || date <= last || target <= date || target <= due) throw Error("横截面日期错位");
    last = date;
    due = target;
    dates++;
    const seen = new Set<string>();
    const observed: PickRow[] = [];
    for (const row of rows) {
      const { symbol, probs, original, momentum, excess } = row;
      if (!symbol || seen.has(symbol) || row.date !== date || row.target !== target ||
          !Array.isArray(probs) || probs.length !== ORIGINAL || !probability(original) ||
          !Number.isFinite(momentum) || (excess !== null && !Number.isFinite(excess)))
        throw Error("横截面样本缺失、重复或错位 " + date + "/" + symbol);
      seen.add(symbol);
      for (const p of probs) if (!probability(p)) throw Error("横截面跑赢概率无效");
      if (excess === null) continue;
      observed.push(row);
      const win = excess > 0;
      wins += Number(win);
      total += excess;
      n++;
      probs.forEach((p, i) => {
        stats[i].correct += Number((p >= .5) === win);
        stats[i].loss += (p - Number(win)) ** 2;
      });
    }

    const outcome = rankVector(observed.map(row => row.excess!));
    const entries = stats.map((s, i) => {
      const full = rankVector(rows.map(row => score(row, i)));
      const known = observed.length === rows.length ? full : rankVector(observed.map(row => score(row, i)));
      const ic = correlation(known, outcome);
      if (ic !== null) { s.ic += ic; s.icDays++; }
      const top = orderedPicks(rows, i).slice(0, TOP);
      if (top.length) s.topDates++;
      else if (rows.length >= TOP) s.topTies++;
      const counts = { hits: 0, n: 0 };
      for (const { excess } of top) {
        if (excess === null) continue;
        counts.n++;
        counts.hits += Number(excess > 0);
        s.topSum += excess;
      }
      s.topHits += counts.hits;
      s.topN += counts.n;
      s.daily.push(counts);
      return { full, picks: new Set(top) };
    });
    for (const pair of pairs) {
      const a = entries[pair.i], b = entries[pair.j];
      const corr = correlation(a.full, b.full);
      if (corr !== null) { pair.sum += corr; pair.count++; }
      if (!a.picks.size || !b.picks.size) continue;
      pair.places += TOP;
      for (const pick of a.picks) pair.common += Number(b.picks.has(pick));
    }
  }

  const reference = stats[ORIGINAL].daily;
  const models = stats.map((s, i) => {
    // Leave dates without two observable baskets in place with zero counts.
    // Compressing them would distort the calendar blocks used for resampling.
    const matched = s.daily.map((c, j) => c.n && reference[j].n ? c : empty);
    const baseline = reference.map((c, j) => matched[j].n ? c : empty);
    return {
      accuracy: i < ORIGINAL ? mean(s.correct, n) : null,
      brier: i < ORIGINAL ? mean(s.loss, n) : null,
      ic: mean(s.ic, s.icDays), icDays: s.icDays,
      topN: s.topN, topHits: s.topHits, topRate: mean(s.topHits, s.topN), topMean: mean(s.topSum, s.topN),
      topDates: s.topDates, topTies: s.topTies, pairedDates: matched.filter(c => c.n).length,
      interval: i === ORIGINAL ? null : pairedInterval(matched, baseline),
    };
  });
  return {
    n, dates, baseRate: mean(wins, n), baseMean: mean(total, n), models,
    pairs: pairs.map(({ i, j, sum, count, common, places }) => ({
      i, j, corr: mean(sum, count), overlap: mean(common, places),
    })),
  };
}
