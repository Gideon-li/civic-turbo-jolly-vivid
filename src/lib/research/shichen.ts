import { sigmoid, type Calendar, type ChartDay } from "./contest.ts";
import { chartLayers } from "./chart-layers.ts";

type MinuteDay = { date: string; prices: number[]; afternoonOpen?: number };
export type MinutePanel = {
  asOf: string;
  series: Record<string, { source: string; days: MinuteDay[] }>;
};
export type Slot = {
  name: string;
  period: string;
  score: number;
  combined?: number | null;
  p: number | null;
  n: number;
  hits: number;
  through: string | null;
};

const INDEX = "sh000300";
const WARMUP = 5;
const slots = [
  { name: "巳时", period: "09:30–11:00", from: 0, to: 18 },
  { name: "午时", period: "11:00–11:30", from: 18, to: 24 },
  { name: "未时", period: "13:00–15:00", from: 24, to: 48 },
] as const;
type Window = typeof slots[number];
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

function session(s: string) {
  return typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s && ![0, 6].includes(new Date(s).getUTCDay());
}

function observations(days: MinuteDay[], cutoff: string) {
  const seen = new Set<string>();
  const rows = new Map<string, MinuteDay>();
  for (const d of days) {
    if (!session(d?.date) || d.date > cutoff) continue;
    if (seen.has(d.date)) {
      rows.delete(d.date); // Conflicting observations cannot be resolved by picking the last one.
      continue;
    }
    seen.add(d.date);
    if (Array.isArray(d.prices) && d.prices.length === 49 && Array.from(d.prices).every(positive))
      rows.set(d.date, d);
  }
  return { rows, dates: [...seen].sort() };
}

function segment(day: MinuteDay | undefined, { from, to }: Window) {
  if (!day) return null;
  const { prices } = day;
  // The afternoon session starts with the 13:05 candle's open, not the
  // 11:30 close. A lunch gap does not count towards the afternoon label.
  const open = from === 24 ? day.afternoonOpen : prices[from];
  if (!positive(open)) return null;
  let squares = 0, last = open;
  for (let i = from + 1; i <= to; i++) {
    squares += Math.log(prices[i] / last) ** 2;
    last = prices[i];
  }
  return { up: last > open, move: Math.tanh(50 * (last / open - 1)), risk: Math.tanh(100 * Math.sqrt(squares)) };
}

type Segment = ReturnType<typeof segment>;
function hourScore(day: ChartDay | undefined, slot: Window) {
  const hours = day?.hours?.filter(h => h.name === slot.name);
  if (hours?.length !== 1) return null;
  const { score, minutes } = hours[0];
  return minutes === (slot.to - slot.from) * 5 && Number.isFinite(score) && Math.abs(score) <= 100 ? score : null;
}

// The index has no listing chart. Its signal is the equal-weighted mean
// across valid issuers on that reference date, never the raw hour score.
function composites(day: ChartDay, score: number) {
  const values = new Map<string, number>();
  let total = 0;
  for (const symbol of Object.keys(day.companies ?? {}).sort()) {
    if (symbol === INDEX) continue;
    try {
      const {combined} = chartLayers(day,symbol,score/100);
      values.set(symbol,combined);
      total += combined;
    } catch {
      // A malformed chart leaves this issuer unscored for this session.
    }
  }
  if (values.size) values.set(INDEX,total/values.size);
  return values;
}

// All price features come from the previous session, including for the
// afternoon forecast. The chart enters through one conditioned input.
function features(symbol: string, values: Map<string, number>, prior: Segment, market: Segment) {
  const combined = values.get(symbol);
  if (combined === undefined) return null;
  const x = [1, combined, prior?.move ?? 0, prior?.risk ?? 0];
  return symbol === INDEX ? x : [...x, market?.move ?? 0];
}

function classifier(width: number) {
  const beta = Array<number>(width).fill(0);
  let count = 0, n = 0, hits = 0, through: string | null = null;
  const logit = (x: number[]) => beta.reduce((s, w, i) => s + w * x[i], 0);
  function forecast(x: number[], pooled: number) {
    if (count < WARMUP) return null;
    const share = width === 4 ? 1 : count / (count + 30);
    return sigmoid(share * logit(x) + (1 - share) * pooled);
  }
  function learn(date: string, rows: { x: number[]; up: boolean; p: number | null }[]) {
    if (!rows.length) return;
    const grad = beta.map(() => 0);
    for (const { x, up, p } of rows) {
      if (p !== null) {
        n++;
        hits += Number((p >= 0.5) === up);
      }
      const error = Number(up) - sigmoid(logit(x));
      for (let i = 0; i < width; i++) grad[i] += error * x[i];
    }
    for (let i = 0; i < width; i++) beta[i] += 0.15 * (grad[i] / rows.length - 0.08 * beta[i]);
    beta[1] = Math.max(0,beta[1]);
    count++;
    through = date;
  }
  return { logit, forecast, learn, stats: () => ({ n, hits, through }) };
}

/** Prequential direction accuracy for a one-session-ahead chart. The market
 * labels are independent. The stock pool updates once per completed date. */
export function trainShichen(data: MinutePanel, calendar: Calendar, asOf: string, ref: string): Record<string, Slot[]> {
  if (!session(asOf) || !session(ref) || ref <= asOf) throw Error("时辰预测日期无效");
  if (!session(data?.asOf) || !data.series?.[INDEX]?.days?.length) return {};
  const cutoff = data.asOf < asOf ? data.asOf : asOf;
  const symbols = Object.keys(data.series).filter(s => /^(sh|sz)\d{6}$/.test(s)).sort();
  const panel = new Map(symbols.map(s => [s, observations(data.series[s].days, cutoff)]));
  const index = panel.get(INDEX)!;
  const result: Record<string, Slot[]> = {};
  if (!index.rows.size || slots.some(slot => hourScore(calendar[ref], slot) === null)) return result;
  for (const slot of slots) {
    const pooled = classifier(5);
    const models = new Map(symbols.map(s => [s, classifier(s === INDEX ? 4 : 5)]));
    let lag = new Map<string, Segment>();
    for (const date of index.dates) {
      const current = new Map(symbols.map(s => [s, segment(panel.get(s)!.rows.get(date), slot)]));
      const score = hourScore(calendar[date], slot);
      const batch = [];
      if (score !== null && current.get(INDEX)) {
        const values = composites(calendar[date],score);
        for (const symbol of symbols) {
          const model = models.get(symbol)!;
          const actual = current.get(symbol);
          const prior = lag.get(symbol) ?? null, market = lag.get(INDEX) ?? null;
          // Only the first training observation may lack a lag. After a gap
          // require a fresh aligned session before resuming validation.
          if (!actual || (model.stats().through && (!prior || !market))) continue;
          const x = features(symbol, values, prior, market);
          if (!x) continue;
          const p = model.forecast(x, symbol === INDEX ? 0 : pooled.logit(x));
          const row = { x, up: actual.up, p };
          model.learn(date, [row]);
          if (symbol !== INDEX) batch.push({ ...row, p: null });
        }
        pooled.learn(date, batch);
      }
      lag = current;
    }
    const score = hourScore(calendar[ref], slot)!;
    const values = composites(calendar[ref],score);
    for (const symbol of symbols) {
      const model = models.get(symbol)!;
      const stats = model.stats();
      const x = features(symbol, values, lag.get(symbol) ?? null, lag.get(INDEX) ?? null);
      const p = stats.through === asOf && x ? model.forecast(x, symbol === INDEX ? 0 : pooled.logit(x)) : null;
      (result[symbol] ??= []).push({ name: slot.name, period: slot.period, score, combined: values.get(symbol) ?? null, ...stats, p });
    }
  }
  return result;
}
