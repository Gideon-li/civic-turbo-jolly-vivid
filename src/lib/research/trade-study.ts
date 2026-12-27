import type { Bar } from "./types.ts";

export type TradeSignal = {
  symbol: string;
  /** Completed, positive-volume daily bars in chronological order, on one adjusted basis. */
  bars: Bar[];
  t: number;
  h: number;
  selected: boolean;
};

// Ordinary mainland stocks in this study only. Adjusted bars do not contain
// official daily limit prices, special-treatment history or actual fills.
// Use a conservative 0.1 percentage point buffer for both entry and exit.
export function limitThreshold(symbol: string) {
  if (/^(sh688|sz30[01])\d{3}$/.test(symbol)) return 0.199;
  if (/^(sh60[0135]|sz00[0123])\d{3}$/.test(symbol)) return 0.099;
  return null;
}

function counter() {
  return { signals: 0, skipped: 0, pending: 0, blocked: 0, delayed: 0, trades: 0, wins: 0, sum: 0 };
}

type Counter = ReturnType<typeof counter>;
type Fill = "skipped" | "pending" | "blocked" | { gross: number; delayed: boolean };
const valid = (n: number) => Number.isFinite(n) && n > 0;

function simulate({ bars, t, h }: TradeSignal, threshold: number): Fill {
  const origin = bars[t], entry = bars[t + 1];
  if (!origin || !entry || !valid(origin.close) || !valid(entry.open) || !valid(entry.volume) ||
      entry.date <= origin.date) return "pending";
  if ((entry.open / origin.close - 1) >= threshold - 1e-12) return "skipped";

  // h sessions after entry, never sell on the purchase day. Use the prior
  // close at each retry, not the original issue price or the entry open.
  const due = t + 1 + h;
  if (due >= bars.length) return "pending";
  for (let i = due; i < bars.length; i++) {
    const prev = bars[i - 1], day = bars[i];
    if (!prev || !day || !valid(prev.close) || !valid(day.close) || !valid(day.volume) ||
        day.date <= prev.date || day.date <= entry.date) return "pending";
    if (day.close / prev.close - 1 <= -threshold + 1e-12) continue;
    return { gross: day.close / entry.open - 1, delayed: i !== due };
  }
  return "blocked";
}

function add(c: Counter, result: Fill, cost: number) {
  c.signals++;
  if (result === "skipped") c.skipped++;
  else if (result === "pending" || result === "blocked") {
    c.pending++;
    if (result === "blocked") c.blocked++;
  } else {
    c.trades++;
    c.sum += result.gross;
    if (result.delayed) c.delayed++;
    if (result.gross - cost > 1e-12) c.wins++;
  }
}

function finish({ sum, ...stats }: Counter, cost: number) {
  const gross = stats.trades ? sum / stats.trades : null;
  return {
    ...stats, gross, net: gross === null ? null : gross - cost,
    winRate: stats.trades ? stats.wins / stats.trades : null,
  };
}

/**
 * Equal-weight, independent trade returns, not portfolio P&L. Overlapping signals count
 * separately. One round trip costs costBps / 10,000 of entry notional, including slippage.
 * blocked is the subset of pending still at the lower limit; delayed counts completed
 * trades exited late. Wins require a positive after-cost return.
 */
export function tradeStudy(rows: readonly TradeSignal[], costBps = 15) {
  if (!Number.isFinite(costBps) || costBps < 0) throw new RangeError("交易成本须为非负的有限基点数。");
  const cost = costBps / 10_000;
  const all = counter(), selected = counter();
  for (const row of rows) {
    const threshold = limitThreshold(row.symbol);
    if (threshold === null || !Number.isInteger(row.t) || row.t < 0 || ![1, 3, 5].includes(row.h)) continue;
    const result = simulate(row, threshold);
    add(all, result, cost);
    if (row.selected) add(selected, result, cost);
  }
  return { costBps, all: finish(all, cost), selected: finish(selected, cost) };
}
