import type { ForecastHorizon } from "./forecast.ts";
import type { Bar } from "./types.ts";

export type Outcome = {
  date: string;
  actualReturn: number;
  confirmedAt: string;
  source: string;
  late: boolean;
};

export type ForecastEntry = {
  symbol: string;
  version: string;
  horizon: ForecastHorizon;
  asOf: string;
  recordedAt: string;
  source: string;
  upProbability: number;
  expectedReturn: number | null;
  legacy?: boolean;
  baseline?: number;
  withEvents?: number;
  benchmark?: string;
  eventCount?: number;
  mix?: number;
  basePrice?: number;
  outcome?: Outcome;
};

type Close = Pick<Bar, "date" | "close">;

export function reconcile(
  previous: ForecastEntry[], additions: ForecastEntry[], bars: Close[], source: string, now: Date,
): ForecastEntry[] {
  const keys = new Map<string, ForecastEntry>();
  for (const row of [...previous, ...additions]) {
    const key = [row.symbol, row.asOf, row.horizon, row.version].join("/");
    if (!keys.has(key)) keys.set(key, row);
  }
  // Use the same fresh adjusted series for both closes. An old, saved reference
  // price may have changed through corporate actions since issuance.
  const indices = new Map(bars.map((bar, i) => [bar.date, i]));
  return [...keys.values()].map((row) => {
    if (row.outcome) return row;
    const i = indices.get(row.asOf);
    if (i === undefined) return row;
    const origin = bars[i], target = bars[i + row.horizon];
    if (!target || target.date <= row.asOf || !(origin.close > 0 && target.close > 0)) return row;
    const actualReturn = target.close / origin.close - 1;
    if (!Number.isFinite(actualReturn)) return row;
    // Exclude records made after the first forecast session started. In particular,
    // a stale Friday quote must never score as a new prediction issued on Monday evening.
    const cutoff = Date.parse(bars[i + 1].date + "T09:00:00+08:00");
    const late = !(Date.parse(row.recordedAt) < cutoff);
    return { ...row, outcome: { date: target.date, actualReturn, late, source, confirmedAt: now.toISOString() } };
  });
}

export function scorePredictions(pairs: { probability: number; actualReturn: number }[]) {
  let hits = 0, bullish = 0, bullishHits = 0, loss = 0, rises = 0;
  for (const { probability, actualReturn } of pairs) {
    const up = actualReturn > 0;
    rises += Number(up);
    hits += Number((probability >= 0.5) === up);
    loss += (probability - Number(up)) ** 2;
    if (probability >= 0.5) {
      bullish++;
      bullishHits += Number(up);
    }
  }
  const count = pairs.length;
  return { count, hits, bullish, bullishHits, rises, accuracy: count ? hits / count : null,
    precision: bullish ? bullishHits / bullish : null, brier: count ? loss / count : null };
}

export function scoreEntries(rows: ForecastEntry[], key: "upProbability" | "baseline" | "withEvents" = "upProbability") {
  return scorePredictions(rows.flatMap((row) => {
    const probability = row[key];
    return row.outcome && !row.outcome.late && typeof probability === "number"
      ? [{ probability, actualReturn: row.outcome.actualReturn }] : [];
  }));
}

/** Use the same fixed probability bands in time-ordered tests and recorded calls. */
export function calibration(pairs: { probability: number; up: boolean }[]) {
  const thresholds = [0.6, 0.55, 0.5, 0.45, 0];
  const bins = thresholds.map((lower, i) => ({
    lower, upper: thresholds[i - 1] ?? 1, total: 0, rises: 0, sum: 0,
  }));
  for (const { probability, up } of pairs) {
    if (!Number.isFinite(probability) || probability < 0 || probability > 1) continue;
    const bin = bins.find(b => probability >= b.lower)!;
    bin.total++;
    bin.sum += probability;
    bin.rises += Number(up);
  }
  return bins.map(({ sum, ...b }) => ({ ...b, mean: b.total ? sum / b.total : null }));
}
