import { tradeStudy, type TradeSignal } from "./trade-study.ts";
import { precisionInterval } from "./calibration-uncertainty.ts";
import type { Bar } from "./types.ts";

export type CalibrationSample = {
  symbol: string;
  date: string;
  t: number;
  h: 1 | 3 | 5;
  raw: number;
  calibrated: number;
  up: boolean;
  selected: boolean;
  added: boolean;
};

const ratio = (total: number, n: number) => n ? total / n : null;
const fraction = (p: number) => Number.isFinite(p) && p >= 0 && p <= 1;
const upperBounds = Array.from({ length: 19 }, (_, i) => (i + 1) / 20);

function metrics(rows: CalibrationSample[], key: "raw" | "calibrated") {
  let hits = 0, bullish = 0, bullishHits = 0, loss = 0, sum = 0;
  // Equal-width bins are assigned independently for each model. For a bin B,
  // |sum(p-y)| / N is its frequency-weighted contribution to ECE.
  const gaps = Array<number>(20).fill(0);
  for (const row of rows) {
    const p = row[key], predicted = p >= 0.5;
    const error = p - Number(row.up);
    const bin = upperBounds.findIndex(edge => p < edge);
    gaps[bin < 0 ? 19 : bin] += error;
    hits += Number(predicted === row.up);
    bullish += Number(predicted);
    bullishHits += Number(predicted && row.up);
    loss += error * error;
    sum += p;
  }
  const n = rows.length;
  return {
    accuracy: ratio(hits, n), brier: ratio(loss, n), precision: ratio(bullishHits, bullish),
    coverage: ratio(bullish, n), mean: ratio(sum, n), bullish,
    ece: ratio(gaps.reduce((s, value) => s + Math.abs(value), 0), n),
  };
}

type LabeledForecast = Pick<CalibrationSample, "symbol" | "date" | "t" | "h" | "raw" | "up">;

export function screen(rows: LabeledForecast[], bars: Map<string, Bar[]>, total: number) {
  const trades: TradeSignal[] = [];
  const grouped = new Map<string, TradeSignal[]>();
  let hits = 0;
  for (const { date, symbol, t, h, up } of rows) {
    const trade = { symbol, t, h, bars: bars.get(symbol)!, selected: true };
    const quarter = date.slice(0, 4) + "Q" + Math.ceil(Number(date.slice(5, 7)) / 3);
    if (!grouped.has(quarter)) grouped.set(quarter, []);
    grouped.get(quarter)!.push(trade);
    trades.push(trade);
    hits += Number(up);
  }
  const base = tradeStudy(trades, 15).all;
  const stress = tradeStudy(trades, 30).all;
  if (base.signals !== rows.length) throw Error("模拟交易与预测样本未对齐，请核对沪深股票代码。");
  // Group independent trades by signal quarter, including partial quarters.
  // Never turn missing fills into flat returns or count them as losing trades.
  const breakdown = [...grouped.keys()].sort().map(quarter => {
    const block = tradeStudy(grouped.get(quarter)!, 15).all;
    return { quarter, trades: block.trades, net15: block.net };
  });
  return {
    count: rows.length, hits, days: new Set(rows.map(r => r.date)).size,
    precision: ratio(hits, rows.length), coverage: ratio(rows.length, total),
    net15: base.net, net30: stress.net, trades: base.trades, winRate: base.winRate,
    skipped: base.skipped, pending: base.pending,
    quarters: breakdown.filter(b => b.trades > 0).length,
    positiveQuarters: breakdown.filter(b => b.net15 !== null && b.net15 > 0).length,
    breakdown,
  };
}

// Freeze membership on raw probabilities so both displayed means and the
// realized fraction refer to exactly the same rows even after recalibration.
function pairedBins(rows: CalibrationSample[]) {
  const edges = [0, 0.45, 0.5, 0.55, 0.6, 1];
  return edges.slice(0, -1).map((lower, i) => {
    const upper = edges[i + 1];
    const group = rows.filter(r => r.raw >= lower && (upper === 1 || r.raw < upper));
    const n = group.length;
    return {
      lower, upper, n,
      raw: ratio(group.reduce((s, r) => s + r.raw, 0), n),
      calibrated: ratio(group.reduce((s, r) => s + r.calibrated, 0), n),
      actual: ratio(group.reduce((s, r) => s + Number(r.up), 0), n),
    };
  });
}

/** One horizon and one origin-date window. All labels must already be resolved.
 * A resolved label does not guarantee that a later simulated exit was possible. */
export function forecastWindow<T extends LabeledForecast>(
  rows: T[], bars: Map<string, Bar[]>, valid: (row: T) => boolean,
) {
  const seen = new Set<string>();
  const datesChecked = new Set<string>();
  for (const row of rows) {
    const { symbol, date, t, h, raw, up } = row;
    const series = bars.get(symbol), id = symbol + "/" + date;
    const origin = series?.[t], target = series?.[t + h];
    if (seen.has(id) || ![1, 3, 5].includes(h) || h !== rows[0].h || !Number.isInteger(t) || t < 0 ||
        !fraction(raw) || !valid(row) ||
        !series || !origin || origin.date !== date || !target ||
        up !== (target.close > origin.close)) {
      throw Error("预测样本重复、字段无效或与到期行情不一致 " + id);
    }
    // Every step to the label must be a distinct trading session. Later
    // simulated fills can still be missing and are handled by tradeStudy.
    for (let i = t; i <= t + h; i++) {
      const day = series[i];
      if (!day || !Number.isFinite(day.close) || day.close <= 0 || !Number.isFinite(day.volume) || day.volume <= 0 ||
          (i > t && day.date <= series[i - 1].date)) throw Error("预测样本日线异常 " + id);
      if (!datesChecked.has(day.date)) {
        if (typeof day.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day.date) ||
            !Number.isFinite(Date.parse(day.date)) || new Date(day.date).toISOString().slice(0, 10) !== day.date) {
          throw Error("预测样本日期异常 " + id);
        }
        datesChecked.add(day.date);
      }
    }
    seen.add(id);
  }
  const dates = [...new Set(rows.map(r => r.date))].sort();
  return {
    n: rows.length, dates: dates.length, from: dates[0] ?? null, until: dates.at(-1) ?? null,
    baseRate: ratio(rows.filter(r => r.up).length, rows.length),
  };
}

export function evaluateCalibration(rows: CalibrationSample[], bars: Map<string, Bar[]>) {
  const window = forecastWindow(rows, bars, row =>
    fraction(row.calibrated) && typeof row.selected === "boolean" && typeof row.added === "boolean");
  return {
    ...window,
    precisionDelta: precisionInterval(rows),
    raw: metrics(rows, "raw"), calibrated: metrics(rows, "calibrated"),
    raw55: screen(rows.filter(r => r.raw >= 0.55), bars, rows.length),
    picks: screen(rows.filter(r => r.selected), bars, rows.length),
    bins: pairedBins(rows),
  };
}

export type CalibrationReport = ReturnType<typeof evaluateCalibration>;
export type Metrics = CalibrationReport["raw"];
export type Screen = CalibrationReport["picks"];
export type Bin = CalibrationReport["bins"][number];
