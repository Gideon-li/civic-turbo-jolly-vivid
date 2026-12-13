import type { ForecastHorizon, ForecastMetrics, ForecastReport, ValidationPoint } from "./forecast.ts";

/** Equal-sized, non-overlapping historical samples; never a promise of future accuracy. */
export const RANKING_SAMPLE_COUNT = 60;
export const RANKING_BATCH_SIZE = 6;

export type ForecastRankingMetrics = ForecastMetrics & {
  accuracyLift: number | null;
  bullishHits: number;
  bullishCount: number;
  bullishPrecision: number | null;
};
export type ForecastRankingHorizon = {
  horizon: ForecastHorizon;
  status: "ready" | "insufficient";
  asOf: string | null;
  expectedReturn: number | null;
  upProbability: number | null;
  metrics: ForecastRankingMetrics;
};
export type ForecastRankingSource = {
  asOf: string;
  source: string;
  fetchedAt: string;
  stale: boolean;
  warnings: string[];
};
export type ForecastRankingSuccess = {
  ok: true;
  archived?: boolean;
  symbol: string;
  version: string;
  asOf: string | null;
  source: string;
  fetchedAt: string;
  stale: boolean;
  warnings: string[];
  horizons: ForecastRankingHorizon[];
};
export type ForecastRankingResult = ForecastRankingSuccess | { ok: false; symbol: string; error: string };
export type ForecastRankingSort = "probability" | "precision" | "conservative" | "accuracy" | "lift";
export type ForecastRankingExclusion = "failed" | "stale" | "different-date" | "insufficient";
export type ForecastRankingRow = { entry: ForecastRankingSuccess; forecast: ForecastRankingHorizon };

function recentMetrics(history: ValidationPoint[]): ForecastRankingMetrics {
  // buildForecast already spaces validation origins h sessions apart. Do not combine
  // overlapping labels or use the model's full-history aggregate for this comparison.
  const points = history.slice(-RANKING_SAMPLE_COUNT);
  const n = points.length;
  if (!n) return {
    sampleCount: 0, startDate: null, endDate: null, directionAccuracy: null,
    alwaysUpAccuracy: null, majorityBaselineAccuracy: null, brierScore: null,
    intervalCoverage: null, meanAbsoluteError: null, accuracyLow: null,
    accuracyHigh: null, accuracyLift: null, bullishHits: 0, bullishCount: 0, bullishPrecision: null,
  };
  const average = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / n;
  const isUp = (point: ValidationPoint) => point.actualReturn > 0;
  const bullish = points.filter((p) => p.upProbability >= 0.5);
  const bullishHits = bullish.filter(isUp).length;
  const correct = points.filter((p) => (p.upProbability >= 0.5) === isUp(p)).length;
  const baselineCorrect = points.filter((p) => p.majorityUp === isUp(p)).length;
  const accuracy = correct / n;
  const baseline = baselineCorrect / n;
  const z = 1.959963984540054;
  const denominator = 1 + z * z / n;
  const middle = (accuracy + z * z / (2 * n)) / denominator;
  const radius = z * Math.sqrt(accuracy * (1 - accuracy) / n + z * z / (4 * n * n)) / denominator;
  return {
    sampleCount: n,
    startDate: points[0].originDate,
    endDate: points[n - 1].targetDate,
    directionAccuracy: accuracy,
    bullishHits,
    bullishCount: bullish.length,
    bullishPrecision: bullish.length ? bullishHits / bullish.length : null,
    alwaysUpAccuracy: average(points.map((p) => Number(isUp(p)))),
    majorityBaselineAccuracy: baseline,
    brierScore: average(points.map((p) => (p.upProbability - Number(isUp(p))) ** 2)),
    intervalCoverage: average(points.map((p) => Number(p.actualReturn >= p.lowerReturn && p.actualReturn <= p.upperReturn))),
    meanAbsoluteError: average(points.map((p) => Math.abs(p.actualReturn - p.expectedReturn))),
    accuracyLow: Math.max(0, middle - radius),
    accuracyHigh: Math.min(1, middle + radius),
    // Equal hit-count advantages must tie, without subtraction rounding changing ranks.
    accuracyLift: (correct - baselineCorrect) / n,
  };
}

/** Compact public response: only estimates and observed metrics, no history payload. */
export function summarizeForecast(symbol: string, report: ForecastReport, source: ForecastRankingSource): ForecastRankingSuccess {
  return {
    ok: true, symbol, version: report.version, asOf: report.asOf,
    source: source.source, fetchedAt: source.fetchedAt, stale: source.stale,
    warnings: [...source.warnings, ...report.warnings],
    horizons: report.horizons.map((forecast) => ({
      horizon: forecast.horizon, status: forecast.status, asOf: forecast.asOf,
      expectedReturn: forecast.expectedReturn, upProbability: forecast.upProbability,
      metrics: recentMetrics(forecast.history),
    })),
  };
}

const finite = (value: number | null) => value !== null && Number.isFinite(value);

/** Apply this after joining ALL requested batches, so comparison dates are shared. */
export function selectForecastRanking(results: ForecastRankingResult[], horizon: ForecastHorizon, sort: ForecastRankingSort = "probability") {
  const asOf = results.reduce<string | null>((latest, entry) =>
    entry.ok && !entry.stale && entry.asOf && (!latest || entry.asOf > latest) ? entry.asOf : latest, null);
  const ranked: ForecastRankingRow[] = [];
  const excluded: { entry: ForecastRankingResult; reason: ForecastRankingExclusion }[] = [];
  for (const entry of results) {
    if (!entry.ok) { excluded.push({ entry, reason: "failed" }); continue; }
    if (entry.stale) { excluded.push({ entry, reason: "stale" }); continue; }
    const forecast = entry.horizons.find((item) => item.horizon === horizon);
    if (!forecast || forecast.status !== "ready" || forecast.metrics.sampleCount !== RANKING_SAMPLE_COUNT
      || !finite(forecast.expectedReturn) || !finite(forecast.upProbability)
      || !finite(forecast.metrics.directionAccuracy) || !finite(forecast.metrics.accuracyLow)
      || !finite(forecast.metrics.accuracyHigh) || !finite(forecast.metrics.accuracyLift)
      || !finite(forecast.metrics.majorityBaselineAccuracy) || !finite(forecast.metrics.brierScore)
      || !entry.asOf || !forecast.metrics.startDate || !forecast.metrics.endDate) {
      excluded.push({ entry, reason: "insufficient" }); continue;
    }
    if (entry.asOf !== asOf || forecast.asOf !== asOf) {
      excluded.push({ entry, reason: "different-date" }); continue;
    }
    ranked.push({ entry, forecast });
  }
  const metric = (row: ForecastRankingRow) => sort === "probability" ? row.forecast.upProbability!
    : sort === "precision" ? row.forecast.metrics.bullishPrecision ?? -1
    : sort === "accuracy" ? row.forecast.metrics.directionAccuracy!
    : sort === "lift" ? row.forecast.metrics.accuracyLift! : row.forecast.metrics.accuracyLow!;
  ranked.sort((a, b) => metric(b) - metric(a)
    || b.forecast.metrics.directionAccuracy! - a.forecast.metrics.directionAccuracy!
    || a.entry.symbol.localeCompare(b.entry.symbol));
  return { asOf, ranked, excluded };
}

/** Validate before any upstream requests; malformed batches never expand provider access. */
export function parseForecastRankingRequest(input: unknown, allowedSymbols: readonly string[]) {
  if (!input || typeof input !== "object" || !("symbols" in input) || !Array.isArray(input.symbols)
    || input.symbols.length < 1 || input.symbols.length > RANKING_BATCH_SIZE) {
    throw new Error(`每批请选择 1 至 ${RANKING_BATCH_SIZE} 只研究范围内的股票。`);
  }
  const symbols: string[] = [];
  const allowed = new Set(allowedSymbols);
  for (const symbol of input.symbols) {
    if (typeof symbol !== "string" || !allowed.has(symbol)) throw new Error("请选择研究范围内的股票。");
    if (symbols.includes(symbol)) throw new Error("每批股票代码不能重复。");
    symbols.push(symbol);
  }
  return { symbols };
}
