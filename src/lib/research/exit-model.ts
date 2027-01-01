import { limitThreshold } from "./trade-study.ts";
import type { Bar } from "./types.ts";

export type ExitForecast = { probability: number | null; edge: number | null; n: number; through: string | null };
type Observation = { open: number; high: number; close: number; features: number[] };
type Series = (Observation | null)[];
type Day = { n: number; terms: Float64Array };
type Fit = { n: number; through: string | null; weights: Float64Array | null };

const width = 12;
const stride = width + 2;
const windowDays = 180;
const warmup = 40;
const positive = (x: number) => Number.isFinite(x) && x > 0;
const unknown = (): ExitForecast => ({ probability: null, edge: null, n: 0, through: null });

function ordered(rows: Bar[]) {
  if (rows.some((b, i) => !b.date || (i && b.date <= rows[i - 1].date))) throw Error("卖出模型行情日期乱序");
}

// Index by benchmark session. Do not compress suspensions or require any
// future quotes to produce a prediction on the last available session.
function observe(rows: Bar[], market: Bar[]): Series {
  ordered(rows);
  const byDate = new Map(rows.map(b => [b.date, b]));
  const aligned = market.map(d => byDate.get(d.date));
  return aligned.map((b, i) => {
    if (!b || i < 10) return null;
    let volume = 0, square = 0, downside = 0;
    for (let j = i - 10; j <= i; j++) {
      const day = aligned[j];
      if (!day || !positive(day.volume) || !positive(day.close) || !positive(day.open) ||
          !positive(day.high) || day.high < Math.max(day.close, day.open) || !positive(market[j].close)) return null;
      if (j < i) volume += day.volume;
      if (j > i - 10) {
        const r = day.close / aligned[j - 1]!.close - 1;
        square += r * r;
        if (r < 0) downside += r * r;
      }
    }
    const { open, high, close } = b;
    const prev = aligned[i - 1]!.close;
    const marketDay = market[i].close / market[i - 1].close - 1;
    const marketWeek = market[i].close / market[i - 5].close - 1;
    const features = [
      1,
      Math.tanh((open / prev - 1) / .015),
      Math.tanh((close / open - 1) / .025),
      Math.tanh((close / prev - 1 - marketDay) / .025),
      Math.tanh((close / aligned[i - 5]!.close - 1 - marketWeek) / .05),
      Math.tanh(Math.log(10 * b.volume / volume)),
      Math.tanh(Math.sqrt(square / 10) / .025 - 1),
      Math.tanh(Math.sqrt(downside / 10) / .015 - 1),
      Math.tanh(marketDay / .01),
      Math.tanh(marketWeek / .025),
    ];
    return { open, high, close, features };
  });
}

function inputs(rows: Series, t: number, age: number) {
  const entry = rows[t - age], now = rows[t];
  if (!entry || !now) return null;
  let peak = entry.high;
  for (let j = t - age + 1; j <= t; j++) {
    const day = rows[j];
    if (!day) return null;
    peak = Math.max(peak, day.high);
  }
  return [...now.features, Math.tanh((now.close / entry.open - 1) / .04), Math.tanh((1 - now.close / peak) / .03)];
}

// One training example per stock per maturity date and remaining term.
// The two labels share the design matrix, not the buy model or its picks.
function matured(stocks: Map<string, Series>, due: number, h: number, remaining: number): Day {
  const terms = new Float64Array(width * stride);
  const t = due - remaining;
  let n = 0;
  if (due >= 10 + h) for (const rows of stocks.values()) {
    const terminal = rows[due], next = rows[t + 1];
    if (!terminal || !next) continue;
    const x = inputs(rows, t, h - remaining);
    if (!x) continue;
    const edge = (next.open - terminal.close) / rows[t]!.close;
    if (!Number.isFinite(edge)) continue;
    n++;
    x.push(Number(edge > 0) - .5, edge);
    for (let i = 0; i < width; i++) {
      for (let j = i; j < stride; j++) terms[i * stride + j] += x[i] * x[j];
    }
  }
  // Normalize inside each day to avoid overweighting correlated observations.
  if (n) for (let j = 0; j < terms.length; j++) terms[j] /= n;
  return { n, terms };
}

// Solve both ridge systems by elimination. Positive penalties make X'X + D
// positive definite. The intercept shrinks toward p=0.5 and edge=0.
function ridge(terms: Float64Array) {
  const a = terms.slice();
  for (let i = 0; i < width; i++) {
    a[i * stride + i] += i === 0 ? 12 : 20;
    for (let j = 0; j < i; j++) a[i * stride + j] = a[j * stride + i];
  }
  for (let i = 0; i < width; i++) {
    const pivot = i * stride;
    for (let j = i + 1; j < width; j++) {
      const row = j * stride;
      const ratio = a[row + i] / a[pivot + i];
      for (let k = i + 1; k < stride; k++) a[row + k] -= ratio * a[pivot + k];
    }
  }
  const weights = new Float64Array(width * 2);
  for (let i = width - 1; i >= 0; i--) for (let k = 0; k < 2; k++) {
    const row = i * stride;
    let value = a[row + width + k];
    for (let j = i + 1; j < width; j++) value -= a[row + j] * weights[2 * j + k];
    weights[2 * i + k] = value / a[row + i];
  }
  return weights;
}

function walk(stocks: Map<string, Series>, market: Bar[], h: number, remaining: number): Fit[] {
  const totals = new Float64Array(width * stride);
  const buffer: Day[] = [];
  let days = 0, n = 0, through: string | null = null;
  return market.map(({ date }, i) => {
    const day = matured(stocks, i, h, remaining);
    const slot = i % windowDays, old = buffer[slot];
    if (day.n) through = date;
    n += day.n - (old?.n ?? 0);
    days += Number(day.n > 0) - Number(!!old?.n);
    for (let j = 0; j < totals.length; j++) totals[j] += day.terms[j] - (old?.terms[j] ?? 0);
    buffer[slot] = day;
    return { n, through: n ? through : null, weights: days >= warmup ? ridge(totals) : null };
  });
}

/**
 * Compare the next open with holding to the scheduled close, in units of
 * today's close. A positive edge favors selling. These are observed price
 * targets, not guaranteed fills; the execution layer handles trading limits.
 * Each close can only see training examples that have already matured.
 */
export function fitExits(bars: Map<string, Bar[]>, h: 1 | 3 | 5):
    (symbol: string, date: string, entry: string) => ExitForecast {
  const market = bars.get("sh000300");
  if (!market?.length || ![1, 3, 5].includes(h)) throw Error("卖出模型交易日历或周期无效");
  ordered(market);
  const calendar = new Map(market.map((day, i) => [day.date, i]));
  const stocks = new Map<string, Series>();
  for (const [symbol, rows] of bars) if (limitThreshold(symbol)) stocks.set(symbol, observe(rows, market));
  const byAge = Array.from({ length: h }, (_, age) => walk(stocks, market, h, h - age));
  return (symbol, date, entry) => {
    const i = calendar.get(date), start = calendar.get(entry), rows = stocks.get(symbol);
    if (!rows || i === undefined || start === undefined || i < start || i >= start + h) return unknown();
    const age = i - start;
    const x = inputs(rows, i, age);
    if (!x) return unknown();
    const { n, through, weights } = byAge[age][i];
    if (!weights) return { probability: null, edge: null, n, through };
    let probability = .5, edge = 0;
    for (let j = 0; j < width; j++) {
      probability += x[j] * weights[2 * j];
      edge += x[j] * weights[2 * j + 1];
    }
    return { probability: Math.min(1, Math.max(0, probability)), edge, n, through };
  };
}
