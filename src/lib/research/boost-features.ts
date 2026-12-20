import { CALIBRATION_UNIVERSE } from "./calibration-universe.ts";
import type { Point } from "./contest.ts";
import type { Bar } from "./types.ts";

const industries = new Map(CALIBRATION_UNIVERSE.map(s => [s.symbol, s.industry]));

// Use midranks so ties never depend on symbol order. Only the current session
// enters the cross section, including stocks whose outcome is still unknown.
function ranks(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const result = new Map<number, number>();
  for (let i = 0; i < sorted.length;) {
    let end = i + 1;
    while (sorted[end] === sorted[i]) end++;
    result.set(sorted[i], sorted.length === 1 ? .5 : (i + end - 1) / (2 * (sorted.length - 1)));
    i = end;
  }
  return values.map(x => result.get(x)!);
}

function technical(p: Point, series: Bar[] | undefined) {
  const { t, symbol, date } = p;
  if (!series || !Number.isInteger(t) || t < 20 || series[t]?.date !== date || p.x.length !== 8)
    throw Error("日线特征未对齐 " + symbol + " " + date);
  const { open, high, low, close, volume } = series[t];
  const previous = series[t - 1].close;
  const day = close / previous - 1;
  const week = close / series[t - 5].close - 1;
  let sum = 0, recent = 0, squares = 0, recentSquares = 0;
  let priorVolume = 0, recentVolume = 0, totalPrice = 0;
  for (let k = 0; k < 20; k++) {
    const current = series[t - k], prior = series[t - k - 1];
    if (prior.date >= current.date || !(prior.close > 0 && prior.volume > 0))
      throw Error("历史日线无效 " + symbol + " " + date);
    const change = current.close / prior.close - 1;
    sum += change;
    squares += change * change;
    totalPrice += current.close;
    priorVolume += prior.volume;
    if (k < 5) {
      recent += change;
      recentSquares += change * change;
      recentVolume += prior.volume;
    }
  }
  const relativeVolume = 5 * volume / recentVolume;
  const features = [
    ...p.x.slice(1), p.baseline,
    p.regime === "偏强" ? 1 : p.regime === "偏弱" ? -1 : 0,
    // Shanghai main board is the reference category.
    Number(p.board === "深市主板"), Number(p.board === "创业板"), Number(p.board === "科创板"),
    day, week, close / series[t - 20].close - 1, open / previous - 1,
    (high - low) / previous, high === low ? .5 : (close - low) / (high - low),
    20 * close / totalPrice - 1,
    Math.sqrt(Math.max(0, recentSquares / 5 - (recent / 5) ** 2)),
    Math.sqrt(Math.max(0, squares / 20 - (sum / 20) ** 2)),
    relativeVolume, 4 * recentVolume / priorVolume,
  ];
  if (!features.every(Number.isFinite) || !(close > 0 && volume > 0 && open > 0 && high >= low && low > 0))
    throw Error("日线特征无效 " + symbol + " " + date);
  return { day, week, relativeVolume, features, industry: industries.get(symbol) };
}

/** B1 row order is the Python model's prediction index. Metadata and outcome
 * occupy the first three columns, separate from the 30 numeric features. */
export function boostRows(batches: Point[][], bars: Map<string, Bar[]>): (number | string | null)[][] {
  const rows: (number | string | null)[][] = [];
  for (const batch of batches) {
    const members = batch.map(p => technical(p, bars.get(p.symbol)));
    const dayRank = ranks(members.map(m => m.day));
    const weekRank = ranks(members.map(m => m.week));
    const volumeRank = ranks(members.map(m => m.relativeVolume));
    const groups = new Map<string, typeof members>();
    for (const m of members) {
      if (!m.industry) continue;
      if (!groups.has(m.industry)) groups.set(m.industry, []);
      groups.get(m.industry)!.push(m);
    }
    const seen = new Set<string>();
    batch.forEach((p, i) => {
      if (p.date !== batch[0].date || p.target !== batch[0].target || seen.has(p.symbol))
        throw Error("日线横截面未对齐 " + p.date);
      seen.add(p.symbol);
      const m = members[i];
      let n = 0, day = 0, week = 0, rising = 0;
      if (m.industry) {
        for (const peer of groups.get(m.industry)!) {
          if (peer === m) continue;
          n++;
          day += peer.day;
          week += peer.week;
          rising += Number(peer.day > 0);
        }
      }
      rows.push([
        p.date, p.target, p.up === null ? null : Number(p.up), ...m.features,
        dayRank[i], weekRank[i], volumeRank[i],
        Number(n > 0), n ? day / n : 0, n ? week / n : 0, n ? rising / n : 0,
      ]);
    });
  }
  return rows;
}
