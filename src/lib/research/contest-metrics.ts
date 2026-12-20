import { tradeStudy, type TradeSignal } from "./trade-study.ts";
import type { Bar } from "./types.ts";

type Period = 1 | 3 | 5 | "month" | "year";

export type Sample = {
  date: string;
  symbol: string;
  t: number;
  up: boolean | null;
  scores: number[];
};

export type Top = {
  signals: number;
  n: number;
  rate: number | null;
  trades: number;
  net: number | null;
  net30: number | null;
};

// Baseline, logit, tree, adaptive mix, mix + natal, mix + Qimen, mix + both.
const MODELS = 7;
const DYNAMIC = 3;
const ratio = (sum: number, count: number) => count ? sum / count : null;
type Counts = { hits: number; n: number };

function validScores(scores: number[]) {
  if (!Array.isArray(scores) || scores.length !== MODELS) return false;
  // Array.every skips unfilled slots in a partially computed forecast.
  for (const p of scores) if (!Number.isFinite(p) || p < 0 || p > 1) return false;
  return true;
}

/** Same circular block design as calibration-uncertainty. Resample dates, never
 * individual stocks. Pool the observed denominators separately in each draw. */
export function pairedInterval(model: Counts[], dynamic: Counts[]) {
  const periods = model.length;
  if (periods < 60 || model.filter(c => c.n).length < 20 || dynamic.filter(c => c.n).length < 20)
    return null;

  let seed = 0x6d2b79f5;
  const deltas: number[] = [];
  const draws = 2_000, block = 20;
  for (let i = 0; i < draws; i++) {
    let total = 0, hits = 0, baseTotal = 0, baseHits = 0;
    for (let offset = 0; offset < periods; offset += block) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const start = Math.floor((seed >>> 0) / 0x100000000 * periods);
      for (let j = 0; j < Math.min(block, periods - offset); j++) {
        const k = (start + j) % periods;
        total += model[k].n;
        hits += model[k].hits;
        baseTotal += dynamic[k].n;
        baseHits += dynamic[k].hits;
      }
    }
    if (total && baseTotal) deltas.push(hits / total - baseHits / baseTotal);
  }
  if (deltas.length < draws * 0.95) return null;
  deltas.sort((a, b) => a - b);
  function quantile(q: number) {
    const rank = (deltas.length - 1) * q, i = Math.floor(rank);
    return deltas[i] + (rank - i) * (deltas[Math.ceil(rank)] - deltas[i]);
  }
  return { low: quantile(0.025), high: quantile(0.975) };
}

function topStats(ranked: Sample[][], size: number, bars: Map<string, Bar[]>, h: Period) {
  const orders: TradeSignal[] = [];
  const periods: Counts[] = [];
  let n = 0, hits = 0;
  for (const day of ranked) {
    if (day.length < size) continue;
    const period = { hits: 0, n: 0 };
    for (const { symbol, t, date, up } of day.slice(0, size)) {
      // Missing outcomes leave a visible gap (signals - n), never a replacement pick.
      if (up === null) continue;
      period.n++;
      period.hits += Number(up);
      if (typeof h === "number") {
        const series = bars.get(symbol);
        if (series?.[t]?.date === date) orders.push({ symbol, bars: series, t, h, selected: true });
      }
    }
    n += period.n;
    hits += period.hits;
    periods.push(period);
  }
  const base = tradeStudy(orders, 15).all;
  const stats: Top = {
    signals: periods.length * size, n, rate: ratio(hits, n), trades: base.trades,
    net: base.net, net30: tradeStudy(orders, 30).all.net,
  };
  return { stats, periods };
}

/** All inputs share a horizon and have reached their calendar target.
 * Rank probabilities before consulting the labels, even when all are below 50%. */
export function measure(rows: Sample[], bars: Map<string, Bar[]>, h: Period, reference = DYNAMIC) {
  const grouped = new Map<string, Sample[]>();
  const seen = new Set<string>();
  let n = 0, rises = 0;
  for (const row of rows) {
    const key = row.date + "/" + row.symbol;
    if (seen.has(key) || !validScores(row.scores) ||
        (row.up !== null && typeof row.up !== "boolean"))
      throw Error("模型评估样本重复或字段无效 " + key);
    seen.add(key);
    if (!grouped.has(row.date)) grouped.set(row.date, []);
    grouped.get(row.date)!.push(row);
    if (row.up !== null) {
      n++;
      rises += Number(row.up);
    }
  }
  const dates = [...grouped.keys()].sort();
  const topDays: Counts[][] = [];
  const models = Array.from({ length: rows.length ? MODELS : 0 }, (_, i) => {
    let hits = 0, bullish = 0, correct = 0, loss = 0;
    for (const { scores, up } of rows) {
      if (up === null) continue;
      const predicted = scores[i] >= 0.5;
      hits += Number(predicted === up);
      bullish += Number(predicted);
      correct += Number(predicted && up);
      loss += (scores[i] - Number(up)) ** 2;
    }
    const ranked = dates.map(date => grouped.get(date)!.slice().sort((a, b) =>
      b.scores[i] - a.scores[i] || a.symbol.localeCompare(b.symbol)).slice(0, 20));
    const top10 = topStats(ranked, 10, bars, h);
    topDays.push(top10.periods);
    return {
      accuracy: ratio(hits, n), brier: ratio(loss, n), bullish, precision: ratio(correct, bullish),
      top10: top10.stats, top20: topStats(ranked, 20, bars, h).stats,
    };
  });
  return {
    from: dates[0] ?? "", to: dates.at(-1) ?? "", dates: dates.length, n,
    baseRate: ratio(rises, n), models,
    intervals: topDays.map(days => pairedInterval(days, topDays[reference])),
  };
}
