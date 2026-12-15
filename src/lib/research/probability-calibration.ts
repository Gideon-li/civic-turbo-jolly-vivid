import type { ForecastHorizon, ForecastReport } from "./forecast.ts";
import type { CalibrationSample } from "./calibration-report.ts";

export const CALIBRATION_VERSION = "WF2-CAL-20261215-1";
export const RAW_FLOOR = 0.55;
export const CALIBRATED_FLOOR = 0.52;
export const selectedSignal = (raw: number, calibrated: number) =>
  raw >= RAW_FLOOR && calibrated >= CALIBRATED_FLOOR;

export type Observation = Omit<CalibrationSample, "calibrated" | "selected"> & { target: string };
export type Fit = { intercept: number; slope: number; samples: number; dates: number; through: string };

function logit(p: number) {
  if (!Number.isFinite(p) || p < 0 || p > 1) throw Error("上涨概率无效");
  const q = Math.min(0.99, Math.max(0.01, p));
  return Math.log(q / (1 - q));
}
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
export const calibratedProbability = (raw: number, fit: Fit) => sigmoid(fit.intercept + fit.slope * logit(raw));

export function observations(symbol: string, added: boolean, report: ForecastReport, h: ForecastHorizon): Observation[] {
  const series = report.horizons.find(item => item.horizon === h);
  return (series?.history ?? []).map(p => {
    if (p.trainedThroughIndex > p.originIndex || p.targetIndex !== p.originIndex + h || !Number.isFinite(p.actualReturn)) {
      throw Error("预测和到期日未正确对齐");
    }
    return { symbol, added, h, date: p.originDate, target: p.targetDate, t: p.originIndex,
      raw: p.upProbability, up: p.actualReturn > 0 };
  });
}

type Label = { x: number; y: number; weight: number };

// A dense market day carries at most one unit of weight. Thin dates (e.g.
// suspensions shifting a stock's 5-day grid) get proportionally less weight.
// Ridge toward the identity transform, with slope constrained to be nonnegative.
function estimate(labels: Label[], dates: number, through: string): Fit | null {
  if (dates < 40 || labels.length < 1000) return null;
  let a = 0, b = 1;
  for (let i = 0; i < 12; i++) {
    let ga = a, gb = 0.25 * (b - 1), aa = 1, ab = 0, bb = 0.25;
    for (const {x,y,weight} of labels) {
      const p = sigmoid(a + b * x);
      const error = (p - y) * weight, curvature = p * (1 - p) * weight;
      ga += error;
      gb += error * x;
      aa += curvature;
      ab += curvature * x;
      bb += curvature * x * x;
    }
    const nextB = Math.max(0, b - (aa * gb - ab * ga) / (aa * bb - ab * ab));
    const nextA = a - (ga + ab * (nextB - b)) / aa;
    const delta = Math.abs(nextA-a) + Math.abs(nextB-b);
    a = nextA;
    b = nextB;
    if (delta < 1e-8) break;
  }
  return { intercept: a, slope: b, samples: labels.length, dates, through };
}

/** Single horizon. The extension cohort is scored, never fitted. The entire
 * cross-section at each origin gets the same curve, using prior closes only. */
export function calibrate(rows: Observation[], asOf: string, replay = true) {
  const batches = new Map<string, Observation[]>();
  const seen = new Set<string>();
  const dates = new Set<string>();
  function validDate(date: string) {
    if (dates.has(date)) return true;
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return false;
    dates.add(date);
    return true;
  }
  if (!validDate(asOf)) throw Error("校准截止日无效");
  for (const r of rows) {
    const key = r.symbol + "/" + r.date;
    if (r.h !== rows[0].h || ![1,3,5].includes(r.h) || !validDate(r.date) || !validDate(r.target) ||
        r.date >= r.target || seen.has(key) || typeof r.up !== "boolean" || typeof r.added !== "boolean") {
      throw Error("校准样本日期、周期或标签异常 " + key);
    }
    seen.add(key);
    if (r.added || r.target >= asOf) continue;
    if (!batches.has(r.target)) batches.set(r.target, []);
    batches.get(r.target)!.push(r);
  }
  const targets = [...batches.keys()].sort();
  const labels: Label[] = [];
  let i = 0, fit: Fit | null = null;
  function advance(date: string) {
    const start = i;
    while (i < targets.length && targets[i] < date) {
      const batch = batches.get(targets[i++])!;
      const weight = 1 / Math.max(30, batch.length);
      for (const r of batch) labels.push({ x: logit(r.raw), y: Number(r.up), weight });
    }
    if (start !== i) fit = estimate(labels, i, targets[i-1]);
    return fit;
  }
  const history: CalibrationSample[] = [];
  if (replay) {
    const eligible = rows.filter(r => r.target <= asOf).sort((a,b) => a.date.localeCompare(b.date));
    for (const {date, symbol, added, raw, t, h, up} of eligible) {
      const curve = advance(date);
      if (!curve) continue;
      const calibrated = calibratedProbability(raw, curve);
      history.push({ date, symbol, added, t, h, raw, up, calibrated, selected: selectedSignal(raw, calibrated) });
    }
  }
  return { history, fit: advance(asOf) };
}
