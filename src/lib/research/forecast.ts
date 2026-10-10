import type { Bar } from "./types.ts";

export type ForecastHorizon = 1 | 3 | 5;
export type ExpertWeight = { key: "trend" | "reversion" | "drift"; label: string; weight: number };
export type ForecastMetrics = {
  sampleCount: number;
  startDate: string | null;
  endDate: string | null;
  directionAccuracy: number | null;
  alwaysUpAccuracy: number | null;
  /** A causal baseline: the majority direction of labels available at each origin. */
  majorityBaselineAccuracy: number | null;
  brierScore: number | null;
  intervalCoverage: number | null;
  meanAbsoluteError: number | null;
  accuracyLow: number | null;
  accuracyHigh: number | null;
};
export type ValidationPoint = {
  originDate: string;
  targetDate: string;
  originIndex: number;
  targetIndex: number;
  /** The most recent outcome available to training at issue time, never after originIndex. */
  trainedThroughIndex: number;
  trainingSamples: number;
  expectedReturn: number;
  actualReturn: number;
  lowerReturn: number;
  upperReturn: number;
  upProbability: number;
  majorityUp: boolean;
  weights: ExpertWeight[];
};
export type HorizonForecast = {
  horizon: ForecastHorizon;
  label: string;
  status: "ready" | "insufficient";
  asOf: string | null;
  basePrice: number | null;
  expectedReturn: number | null;
  lowerReturn: number | null;
  upperReturn: number | null;
  upProbability: number | null;
  weights: ExpertWeight[];
  trainingSamples: number;
  metrics: ForecastMetrics;
  history: ValidationPoint[];
};
export type ForecastReport = {
  version: string;
  asOf: string | null;
  status: "ready" | "insufficient";
  observations: number;
  horizons: HorizonForecast[];
  warnings: string[];
};

export const FORECAST_VERSION = "WF-20261009-1";
const WARMUP = 60;
const MIN_TRAIN = 100;
const TRAIN_WINDOW = 252;
const HORIZONS: ForecastHorizon[] = [1, 3, 5];
const EXPERTS: ExpertWeight[] = [
  { key: "trend", label: "趋势延续", weight: 1 / 3 },
  { key: "reversion", label: "短期反转", weight: 1 / 3 },
  { key: "drift", label: "历史漂移", weight: 1 / 3 },
];
const LABELS: Record<ForecastHorizon, string> = { 1: "1 个交易日", 3: "3 个交易日", 5: "1 周 · 5 个交易日" };
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);

function quantile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * p;
  const lower = Math.floor(position);
  return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower);
}

function emptyMetrics(): ForecastMetrics {
  return { sampleCount: 0, startDate: null, endDate: null, directionAccuracy: null, alwaysUpAccuracy: null,
    majorityBaselineAccuracy: null, brierScore: null, intervalCoverage: null, meanAbsoluteError: null,
    accuracyLow: null, accuracyHigh: null };
}

function emptyHorizon(horizon: ForecastHorizon, bars: Bar[]): HorizonForecast {
  return { horizon, label: LABELS[horizon], status: "insufficient", asOf: bars.at(-1)?.date ?? null,
    basePrice: bars.at(-1)?.close ?? null, expectedReturn: null, lowerReturn: null, upperReturn: null,
    upProbability: null, weights: [], trainingSamples: 0, metrics: emptyMetrics(), history: [] };
}

type Issued = {
  index: number;
  experts: number[];
  scale: number;
  expectedReturn: number;
  lowerReturn: number | null;
  upperReturn: number | null;
  upProbability: number | null;
  majorityUp: boolean;
  weights: ExpertWeight[];
  trainingSamples: number;
  ready: boolean;
};
type Matured = { index: number; actual: number; losses: number[]; residual: number };

/** All features stop at the origin close. Coefficients are fixed, never tuned on the evaluation tail. */
function features(bars: Bar[], t: number, horizon: ForecastHorizon) {
  const daily: number[] = [];
  for (let i = t - WARMUP + 1; i <= t; i++) daily.push(bars[i].close / bars[i - 1].close - 1);
  const drift = mean(daily);
  const volatility = Math.sqrt(mean(daily.map((v) => (v - drift) ** 2)));
  const scale = Math.max(0.001, volatility * Math.sqrt(horizon));
  // Heavy shrinkage and volatility caps keep a few unusually large recent moves from dominating.
  const cap = (value: number) => clamp(value, -2 * scale, 2 * scale);
  const experts = [
    cap((mean(daily.slice(-5)) * 0.5 + mean(daily.slice(-20)) * 0.3 + drift * 0.2) * horizon * 0.5),
    cap(-mean(daily.slice(-3)) * Math.sqrt(horizon) * 0.5),
    cap(drift * horizon * 0.5),
  ];
  return { experts, scale, volatility };
}

function adaptiveWeights(training: Matured[]): ExpertWeight[] {
  if (!training.length) return EXPERTS.map((e) => ({ ...e }));
  const losses = EXPERTS.map((_, j) => mean(training.map((row) => row.losses[j])));
  const smallest = Math.min(...losses);
  const likelihood = losses.map((loss) => Math.exp(-2 * (loss - smallest)));
  const total = likelihood.reduce((sum, v) => sum + v, 0);
  const learnedShare = training.length / (training.length + MIN_TRAIN);
  return EXPERTS.map((expert, j) => ({ ...expert,
    weight: (1 - learnedShare) / EXPERTS.length + learnedShare * likelihood[j] / total }));
}

function metricsOf(history: ValidationPoint[]): ForecastMetrics {
  const n = history.length;
  if (!n) return emptyMetrics();
  const up = (row: ValidationPoint) => row.actualReturn > 0;
  const accuracy = mean(history.map((row) => Number((row.upProbability >= 0.5) === up(row))));
  const z = 1.959963984540054;
  const denominator = 1 + z * z / n;
  const middle = (accuracy + z * z / (2 * n)) / denominator;
  const radius = z * Math.sqrt(accuracy * (1 - accuracy) / n + z * z / (4 * n * n)) / denominator;
  return {
    sampleCount: n,
    startDate: history[0].originDate,
    endDate: history[n - 1].targetDate,
    directionAccuracy: accuracy,
    alwaysUpAccuracy: mean(history.map((row) => Number(up(row)))),
    majorityBaselineAccuracy: mean(history.map((row) => Number(row.majorityUp === up(row)))),
    brierScore: mean(history.map((row) => (row.upProbability - Number(up(row))) ** 2)),
    intervalCoverage: mean(history.map((row) => Number(row.actualReturn >= row.lowerReturn && row.actualReturn <= row.upperReturn))),
    meanAbsoluteError: mean(history.map((row) => Math.abs(row.actualReturn - row.expectedReturn))),
    accuracyLow: Math.max(0, middle - radius),
    accuracyHigh: Math.min(1, middle + radius),
  };
}

function forecastHorizon(bars: Bar[], horizon: ForecastHorizon): HorizonForecast {
  const out = emptyHorizon(horizon, bars);
  const issued = new Map<number, Issued>();
  const training: Matured[] = [];
  const history: ValidationPoint[] = [];
  let firstReady: number | undefined;
  let latest: Issued | undefined;
  for (let t = WARMUP; t < bars.length; t++) {
    // First reveal only the outcome ending at this close. Future prices never enter this state.
    const previous = issued.get(t - horizon);
    if (previous) {
      const actual = bars[t].close / bars[previous.index].close - 1;
      training.push({ index: t, actual,
        losses: previous.experts.map((estimate) => Math.min(25, ((actual - estimate) / previous.scale) ** 2)),
        residual: (actual - previous.expectedReturn) / previous.scale });
      if (training.length > TRAIN_WINDOW) training.shift();
      if (previous.ready && firstReady !== undefined && (previous.index - firstReady) % horizon === 0) {
        history.push({ originDate: bars[previous.index].date, targetDate: bars[t].date,
          originIndex: previous.index, targetIndex: t, trainedThroughIndex: previous.index,
          trainingSamples: previous.trainingSamples, expectedReturn: previous.expectedReturn,
          actualReturn: actual, lowerReturn: previous.lowerReturn!, upperReturn: previous.upperReturn!,
          upProbability: previous.upProbability!, majorityUp: previous.majorityUp, weights: previous.weights });
      }
      issued.delete(previous.index);
    }

    const { experts, scale, volatility } = features(bars, t, horizon);
    const weights = adaptiveWeights(training);
    const expectedReturn = experts.reduce((sum, value, j) => sum + value * weights[j].weight, 0);
    const residuals = training.map((row) => row.residual);
    const ready = training.length >= MIN_TRAIN && volatility > 1e-8;
    if (ready && firstReady === undefined) firstReady = t;
    // Prequential residuals come from forecasts issued before their outcomes were observed.
    const lowerReturn = ready ? Math.max(-0.999, expectedReturn + scale * quantile(residuals, 0.1)) : null;
    const upperReturn = ready ? Math.max(-0.999, expectedReturn + scale * quantile(residuals, 0.9)) : null;
    // Symmetric pseudo-observations shrink the empirical tail frequency toward 50%.
    const upProbability = ready ? (residuals.filter((r) => r > -expectedReturn / scale).length + 5) / (residuals.length + 10) : null;
    latest = { index: t, experts, scale, expectedReturn, lowerReturn, upperReturn, upProbability,
      majorityUp: training.filter((row) => row.actual > 0).length >= training.length / 2,
      weights, trainingSamples: training.length, ready };
    issued.set(t, latest);
  }
  out.history = history;
  out.metrics = metricsOf(history);
  out.trainingSamples = latest?.trainingSamples ?? 0;
  if (latest?.ready) {
    out.status = "ready";
    out.expectedReturn = latest.expectedReturn;
    out.lowerReturn = latest.lowerReturn;
    out.upperReturn = latest.upperReturn;
    out.upProbability = latest.upProbability;
    out.weights = latest.weights;
  }
  return out;
}

/**
 * Input must be chronological, unique, completed daily OHLCV bars on one adjustment basis.
 * Returns and probabilities are fractions (0.01 = 1%). No static research annotations enter the model.
 * Evaluation is sequential online learning; origins are h sessions apart for horizon h.
 * This is not an executable-trade backtest: targets are origin close to future close, before costs.
 */
export function buildForecast(bars: Bar[]): ForecastReport {
  const report: ForecastReport = { version: FORECAST_VERSION, asOf: bars.at(-1)?.date ?? null,
    status: "insufficient", observations: bars.length, horizons: [], warnings: [] };
  const invalid = bars.some((bar, i) =>
    !/^\d{4}-\d{2}-\d{2}$/.test(bar.date)
    || !Number.isFinite(Date.parse(`${bar.date}T00:00:00Z`))
    || new Date(`${bar.date}T00:00:00Z`).toISOString().slice(0, 10) !== bar.date
    || (i > 0 && bar.date <= bars[i - 1].date)
    || ![bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite)
    || Math.min(bar.open, bar.high, bar.low, bar.close) <= 0 || bar.volume < 0
    || bar.high < Math.max(bar.open, bar.close, bar.low) || bar.low > Math.min(bar.open, bar.close));
  if (invalid) {
    report.horizons = HORIZONS.map((h) => emptyHorizon(h, []));
    report.asOf = null;
    report.warnings.push("日线存在无效价格、日期乱序或重复；已停止预测，请先校验数据。");
    return report;
  }
  report.horizons = HORIZONS.map((h) => forecastHorizon(bars, h));
  report.status = report.horizons.every((h) => h.status === "ready") ? "ready" : "insufficient";
  if (report.status === "insufficient") report.warnings.push("需要至少 165 根完整日线及最近价格波动，才能完成 60 日预热和 100 个已到期样本校准。");
  if (report.horizons.some((h) => h.metrics.sampleCount < 60)) report.warnings.push("部分周期不足 60 个不重叠验证样本，准确率不稳定；请同时查看样本数和 95% 区间。");
  report.warnings.push("准确率为按时间滚动的历史方向命中率；预测上涨概率是另一指标，不保证未来表现。平盘归为非上涨。");
  report.warnings.push("80% 区间由历史预测残差估计，实际覆盖率单列展示；不重叠验证仍可能存在序列相关，95% Wilson 区间仅供参考。");
  report.warnings.push("以最后完整收盘价为起点，未扣交易费用和滑点；复权历史可能修订，结果不是已留存的实盘预测记录。");
  return report;
}
