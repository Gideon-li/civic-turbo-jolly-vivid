import { forecastWindow, screen } from "./calibration-report.ts";
import { precisionInterval } from "./calibration-uncertainty.ts";
import { MARKET_REASONS } from "./timing.ts";
import type { Bar } from "./types.ts";

export type TimingSample = {
  symbol: string;
  date: string;
  t: number;
  h: 1 | 3 | 5;
  raw: number;
  up: boolean;
  market: boolean;
  sector: boolean;
  reasons?: string[];
  industryPass?: boolean;
};

/** Compare nested filters on one fixed universe of resolved labels. */
export function evaluateTiming(rows: TimingSample[], bars: Map<string, Bar[]>) {
  const window = forecastWindow(rows, bars, row =>
    typeof row.market === "boolean" && typeof row.sector === "boolean");
  const bullish = rows.filter(r => r.raw >= 0.5);
  const passesMarket = bullish.filter(r => r.market);
  function summarize(signals: TimingSample[]) {
    const { breakdown, ...stats } = screen(signals, bars, window.n);
    return { stats, breakdown };
  }
  const baseline = summarize(bullish);
  const market = summarize(passesMarket);
  const sector = summarize(passesMarket.filter(r => r.sector));
  const rejected = summarize(bullish.filter(r => !r.market || !r.sector));
  // One date can have multiple alerts. Keep the original denominators and
  // only count a sector/flow rejection after the preceding stage passed.
  function diagnostic(reason:string, group: TimingSample[]) {
    const {hits, count, days, precision, net15, trades} = summarize(group).stats;
    return {reason,hits,count,days,precision,net15,trades};
  }
  const exclusions = [
    ...MARKET_REASONS.map(reason=>diagnostic(reason,bullish.filter(r=>r.reasons?.includes(reason)))),
    diagnostic("行业未通过",passesMarket.filter(r=>!(r.industryPass ?? r.sector))),
  ];
  if (rows.some(r=>r.industryPass !== undefined)) {
    exclusions.push(diagnostic("资金未确认",passesMarket.filter(r=>r.industryPass && !r.sector)));
  }

  // Reuse paired resampling over all forecast dates, even those with no calls.
  // Here 1/0 indicate participation under each rule, not new probabilities.
  const interval = precisionInterval(rows.map(({ symbol, date, t, h, up, raw, market, sector }) => {
    const selected = raw >= 0.5 && market && sector;
    return { symbol, date, t, h, up, raw: Number(raw >= 0.5), calibrated: Number(selected), selected, added: false };
  }));
  const filtered = new Map(sector.breakdown.map(q => [q.quarter, q]));
  const breakdown = baseline.breakdown.map(({ quarter, net15 }) => {
    const result = filtered.get(quarter);
    return { quarter, baseline: net15, sector: result?.net15 ?? null, trades: result?.trades ?? 0 };
  });
  return {
    ...window, baseline: baseline.stats, market: market.stats, sector: sector.stats,
    rejected: rejected.stats, interval, breakdown, exclusions,
  };
}

export type TimingReport = ReturnType<typeof evaluateTiming>;
