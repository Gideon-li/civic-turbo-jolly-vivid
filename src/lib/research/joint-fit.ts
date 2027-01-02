import type { PickRow } from "./cross-metrics.ts";
import type { Bar } from "./types.ts";

export type JointDay = {
  date: string;
  market: number;
  blend?: {raw:number; base:number; weights:number[]};
  through: string | null;
  n: number;
  stocks: {
    symbol: string;
    relative: number;
    up: number;
    edge: number;
    marketUp: number;
    marketDown: number;
  }[];
};

type Horizon = 1 | 3 | 5;
type Series = Map<string, Bar>;
type Signal = {
  due: number;
  market: number[];
  forecast?: {raw:number;base:number};
  stocks: { symbol: string; x: number[] }[];
};
type TrainingDay = {
  due: number;
  market: number[];
  rising: boolean;
  forecast: {raw:number;base:number};
  stocks: { x: number[]; beat: boolean; net: number }[];
};

const benchmark = "sh000300";
const windowDays = 180;
const positive = (v: number) => Number.isFinite(v) && v > 0;
const traded = (b?: Bar): b is Bar => !!b && positive(b.close) && positive(b.volume);
const probability = (v: number) => Math.min(.99, Math.max(.01, .5 + v));

// The benchmark clock is shared by features, labels and the profit simulator.
// Missing stock bars never shift either endpoint to a more convenient date.
function history(bars: Map<string, Bar[]>, h: Horizon) {
  const index = bars.get(benchmark) ?? [];
  if (!index.length || ![1, 3, 5].includes(h)) throw Error("联合预测缺少沪深300日历或周期无效");
  const cache = new Map<string, Series>();
  function series(symbol: string) {
    let rows = cache.get(symbol);
    if (!rows) {
      const data = bars.get(symbol) ?? [];
      if (data.some((b, i) => !b.date || i > 0 && data[i - 1].date >= b.date))
        throw Error("联合预测行情日期乱序 " + symbol);
      rows = new Map(data.map(b => [b.date, b]));
      cache.set(symbol, rows);
    }
    return rows;
  }
  series(benchmark);
  const at = new Map(index.map((b, i) => [b.date, i]));
  function outcome(due: number, symbol: string) {
    const rows = series(symbol);
    const entry = rows.get(index[due - h].date);
    if (!entry || !positive(entry.open)) return null;
    for (let i = due - h; i <= due; i++) if (!traded(rows.get(index[i].date))) return null;
    const close = rows.get(index[due].date)!.close;
    return { gross: close / entry.open - 1, net: close / (entry.open * 1.0015) - 1 };
  }
  return { index, at, series, outcome };
}

type History = ReturnType<typeof history>;

/** Scheduled price outcomes for scoring. Actual fills, limits and exits belong to profitBook. */
export function jointTargets(bars: Map<string, Bar[]>, h: Horizon) {
  const { index, at, outcome } = history(bars, h);
  return (date: string, symbol: string) => {
    const i = at.get(date);
    if (i === undefined || i + 1 + h >= index.length) return null;
    const due = i + 1 + h;
    const market = outcome(due, benchmark), stock = outcome(due, symbol);
    return market && stock ? { due: index[due].date, index: market.gross, ...stock } : null;
  };
}

// Each signal date contributes one unit of mass, split across its known stock
// outcomes. Keep sufficient statistics for adding and expiring whole days.
// Ridge shrinks the centered probability toward 50% and expected return to 0.
function ridge(width: number, h: Horizon) {
  const stride = width + 2;
  const terms = new Float64Array(width * stride);
  function observe(x: number[], weight: number, event: boolean, edge = 0) {
    for (let i = 0; i < width; i++) {
      const w = weight * x[i], k = i * stride;
      for (let j = i; j < width; j++) terms[k + j] += w * x[j];
      terms[k + width] += w * (Number(event) - .5);
      terms[k + width + 1] += w * edge;
    }
  }
  function fit() {
    const a = terms.slice();
    for (let i = 0; i < width; i++) {
      // Longer horizons have more overlapping labels.
      a[i * stride + i] += (i ? 20 : 12) * Math.sqrt(h);
      for (let j = 0; j < i; j++) a[i * stride + j] = a[j * stride + i];
    }
    // The penalized normal matrix is positive definite. Eliminate once
    // for both right-hand sides, then back-substitute in place.
    for (let i = 0; i < width; i++) {
      const pivot = i * stride;
      for (let j = i + 1; j < width; j++) {
        const row = j * stride;
        const scale = a[row + i] / a[pivot + i];
        for (let k = i + 1; k < stride; k++) a[row + k] -= scale * a[pivot + k];
      }
    }
    for (let i = width - 1; i >= 0; i--) {
      const row = i * stride;
      for (let k = width; k < stride; k++) {
        for (let j = i + 1; j < width; j++) a[row + k] -= a[row + j] * a[j * stride + k];
        a[row + k] /= a[row + i];
      }
    }
    return (x: number[]) => {
      let p = 0, edge = 0;
      for (let i = 0; i < width; i++) {
        p += x[i] * a[i * stride + width];
        edge += x[i] * a[i * stride + width + 1];
      }
      return { p: probability(p), edge };
    };
  }
  return { observe, fit };
}

// All price features end at the current close. Missing lookbacks are neutral.
// Only C1's issued probability is used, never its close-to-close outcome.
function signals(book: History, rows: PickRow[], i: number, h: Horizon): Signal {
  const { index, series } = book;
  const date = index[i].date;
  function momentum(data: Series, lag: number) {
    const start = i >= lag ? data.get(index[i - lag].date) : undefined, end = data.get(date);
    return traded(start) && traded(end) ? end.close / start.close - 1 : null;
  }
  const market = series(benchmark);
  const day = momentum(market, 1) ?? 0, week = momentum(market, 5) ?? 0, month = momentum(market, 20) ?? 0;
  let square = 0, periods = 0;
  for (let j = Math.max(1, i - 9); j <= i; j++) {
    if (!traded(index[j]) || !traded(index[j - 1])) continue;
    square += (index[j].close / index[j - 1].close - 1) ** 2;
    periods++;
  }
  const volatility = periods ? Math.tanh(Math.sqrt(square / periods) / .012 - 1) : 0;
  const seen = new Set<string>();
  let breadth = 0, moves = 0, strength = 0, weeks = 0;
  const stocks = rows.map(({ symbol, probs, date: issue }) => {
    const p = probs[6];
    if (!symbol || seen.has(symbol) || symbol === benchmark || issue !== date ||
        !Number.isFinite(p) || p < 0 || p > 1) throw Error("联合预测个股或横截面概率异常 " + date);
    seen.add(symbol);
    const stock = series(symbol);
    const d = momentum(stock, 1), w = momentum(stock, 5), m = momentum(stock, 20);
    const relativeWeek = Math.tanh(((w ?? week) - week) / .05);
    if (d !== null) { breadth += Math.sign(d); moves++; }
    if (w !== null) { strength += relativeWeek; weeks++; }
    const x = [1, Math.tanh((p - .5) / .04), Math.tanh(((d ?? day) - day) / .025),
      relativeWeek, Math.tanh(((m ?? month) - month) / .1), volatility];
    return { symbol, x };
  });
  return {
    due: i + 1 + h,
    market: [1, Math.tanh(day / .01), Math.tanh(week / .025), Math.tanh(month / .05),
      volatility, moves ? breadth / moves : 0, weeks ? strength / weeks : 0],
    stocks,
  };
}

function settle({ due, market, stocks, forecast }: Signal, book: History): TrainingDay | null {
  const index = book.outcome(due, benchmark);
  if (!index || !forecast) return null;
  const day: TrainingDay = { due, market, rising: index.gross > 0, forecast, stocks: [] };
  for (const { symbol, x } of stocks) {
    const outcome = book.outcome(due, symbol);
    if (outcome) day.stocks.push({ x, beat: outcome.gross > index.gross, net: outcome.net });
  }
  return day;
}

// Compare the forecasts as they were issued, never fitted values on the
// training set. Overlapping horizons get a lower learning rate.
function combineMarket(raw:number,window:TrainingDay[],h:Horizon){
  let wins=0,rawLoss=0,baseLoss=0;
  for(const {forecast,rising} of window){
    const y=Number(rising);
    wins+=y;
    rawLoss+=(forecast.raw-y)**2;
    baseLoss+=(forecast.base-y)**2;
  }
  const base=(wins+10)/(window.length+20);
  const losses=[rawLoss,baseLoss,.25*window.length];
  const min=Math.min(...losses);
  const mass=losses.map(loss=>Math.exp(-2*(loss-min)/Math.sqrt(h)));
  const sum=mass.reduce((a,b)=>a+b,0);
  const weights=mass.map(w=>w/sum);
  return {market:raw*weights[0]+base*weights[1]+.5*weights[2],blend:{raw,base,weights}};
}

/**
 * At each signal close, resolve just the labels whose scheduled close has
 * arrived. A market observation counts once, even if the whole basket is
 * suspended. The two conditional stock models partition those same dates.
 */
export function fitJoint(groups: PickRow[][], bars: Map<string, Bar[]>, h: Horizon): JointDay[] {
  const book = history(bars, h);
  const marketModel = ridge(7, h), relativeModel = ridge(6, h), bull = ridge(6, h), bear = ridge(6, h);
  const pending: Signal[] = [], window: TrainingDay[] = [];
  function update(day: TrainingDay, sign: number) {
    marketModel.observe(day.market, sign, day.rising);
    const model = day.rising ? bull : bear;
    for (const { x, beat, net } of day.stocks) {
      const weight = sign / day.stocks.length;
      relativeModel.observe(x, weight, beat);
      model.observe(x, weight, net > 0, net);
    }
  }
  let previous = -1;
  return groups.map(rows => {
    const date = rows[0]?.date, i = book.at.get(date);
    if (i === undefined || i <= previous) throw Error("联合预测信号日期错位");
    previous = i;
    while (window.length && window[0].due <= i - windowDays) update(window.shift()!, -1);
    while (pending.length && pending[0].due <= i) {
      const signal = pending.shift()!;
      if (signal.due <= i - windowDays) continue;
      const day = settle(signal, book);
      if (!day) continue;
      update(day, 1);
      window.push(day);
    }
    const current = signals(book, rows, i, h);
    const {market,blend} = combineMarket(marketModel.fit()(current.market).p,window,h);
    pending.push({...current,forecast:{raw:blend.raw,base:blend.base}});
    const relative = relativeModel.fit(), rising = bull.fit(), falling = bear.fit();
    const stocks = current.stocks.map(({ symbol, x }) => {
      const a = rising(x), b = falling(x);
      return {
        symbol, relative: relative(x).p, marketUp: a.p, marketDown: b.p,
        up: market * a.p + (1 - market) * b.p,
        edge: market * a.edge + (1 - market) * b.edge,
      };
    });
    const through = window.length ? book.index[window.at(-1)!.due].date : null;
    return { date, market, blend, through, n: window.length, stocks };
  });
}
