import type { Bar } from "./types.ts";
import type { ForecastHorizon, ForecastReport } from "./forecast.ts";

export type Regime = "偏强" | "震荡" | "偏弱";
export const STUDY_VERSION = "A股环境模型 v1";
export const HORIZONS = [1, 3, 5] as const;
export type Input = { symbol: string; industry: string; bars: Bar[]; report: ForecastReport };
type Move = { symbol: string; industry: string; day: number; week: number; prev: number; volume: number };
type Session = {
  date: string; regime: Regime; week: number; prev: number; month: number;
  breadth: number; expanding: number; members: Move[];
};
const mean = (ns: number[]) => ns.reduce((a, b) => a + b, 0) / ns.length;
const clamp = (n: number) => Math.min(1, Math.max(-1, n));
const step = (a: number, b: number) => a / b - 1;

// A common mainland calendar. A missing or suspended day cannot be used as a
// one-day return. Endpoint checks also keep weekly comparisons synchronized.
export function marketSessions(index: Bar[], stocks: Pick<Input, "symbol" | "industry" | "bars">[], expected: number) {
  const available = stocks.map(s => ({ ...s, at: new Map(s.bars.map((b,i) => [b.date,i])) }));
  const sessions = new Map<string, Session>();
  for (let i = 59; i < index.length; i++) {
    const { date, close } = index[i];
    const avg20 = mean(index.slice(i - 19, i + 1).map(b => b.close));
    const avg60 = mean(index.slice(i - 59, i + 1).map(b => b.close));
    const month = step(close, index[i - 20].close);
    const regime: Regime = close > avg20 && avg20 > avg60 && month >= 0.02 ? "偏强"
      : close < avg20 && avg20 < avg60 && month <= -0.02 ? "偏弱" : "震荡";
    const members: Move[] = [];
    for (const { symbol, industry, bars, at } of available) {
      const t = at.get(date);
      if (t === undefined || t < 20 || [1, 5, 10].some(k => bars[t-k].date !== index[i-k].date)) continue;
      const today = bars[t];
      const volume = mean(bars.slice(t - 20, t).map(b => b.volume));
      if (!(volume > 0)) continue;
      members.push({ symbol, industry, day: step(today.close, bars[t-1].close),
        week: step(today.close, bars[t-5].close), prev: step(bars[t-5].close, bars[t-10].close),
        volume: today.volume / volume });
    }
    if (!members.length || members.length < expected * 0.8) continue;
    sessions.set(date, { date, regime, month, members,
      week: step(close, index[i-5].close), prev: step(index[i-5].close, index[i-10].close),
      breadth: members.filter(m => m.day > 0).length / members.length,
      expanding: members.filter(m => m.day > 0 && m.volume > 1).length / members.length });
  }
  return sessions;
}

export function snapshot(s: Session) {
  const industries = [...new Set(s.members.map(m => m.industry))].map(name => {
    const stocks = s.members.filter(m => m.industry === name).sort((a,b) => b.week - a.week);
    const relative = mean(stocks.map(m => m.week)) - s.week;
    return { name, count: stocks.length, relative, change: relative - (mean(stocks.map(m => m.prev)) - s.prev),
      leader: stocks[0].symbol, rising: stocks.filter(m => m.day > 0).length,
      volume: mean(stocks.map(m => m.volume)) };
  }).sort((a,b) => b.relative - a.relative);
  return { date: s.date, regime: s.regime, month: s.month, week: s.week, breadth: s.breadth,
    expanding: s.expanding, count: s.members.length, rising: s.members.filter(m => m.day > 0).length,
    industries: industries.filter(i => i.count > 1), singletons: industries.filter(i => i.count === 1).map(i => i.name) };
}

function factors(s: Session, symbol: string, p: number) {
  const own = s.members.find(m => m.symbol === symbol);
  if (!own) return null;
  const peers = s.members.filter(m => m.industry === own.industry && m.symbol !== symbol);
  const peer = peers.length >= 2 ? mean(peers.map(m => m.week)) - s.week : null;
  const rotation = peer === null ? 0 : peer - (mean(peers.map(m => m.prev)) - s.prev);
  const momentum = clamp((p - 0.5) * 8);
  return { peer, x: [
    1, momentum, clamp(s.month * 10), clamp(s.week * 15),
    clamp(2*s.breadth - 1), clamp(3*s.expanding - 0.6), clamp(own.day * 20), clamp(own.volume - 1),
    Number(peer !== null), clamp((peer ?? 0) * 15), clamp(rotation * 10),
    peer === null ? 0 : clamp((own.week - s.week - peer) * 15),
  ] };
}

type Row = { symbol: string; date: string; target: string; t: number; p: number; up: boolean;
  regime: Regime; x: number[]; peer: number | null; h: ForecastHorizon };
export type StudyRow = Row & { calibrated: number; market: number; mood: number; context: number; selected: boolean };
export type Signal = Pick<StudyRow, "h" | "symbol" | "p" | "context" | "selected" | "peer" | "regime" | "date" | "x">;

export function qualifies(p: number, context: number) {
  return p >= 0.55 && context >= 0.5;
}

// Independent models reveal how each group of variables changes the paired results.
// Each update gives one outcome date the same maximum weight, even on busy days.
export function walkForward(history: Row[], latest: Row[], h: ForecastHorizon) {
  function classifier(width: number, byRegime: boolean) {
    const weights = new Map<string, number[]>();
    const key = (r: Row) => byRegime ? r.regime : "all";
    const predict = (r: Row) => {
      const w = weights.get(key(r));
      const z = w?.reduce((sum, v, i) => sum + v * r.x[i], 0) ?? 0;
      return 1 / (1 + Math.exp(-z));
    };
    function update(group: Row[]) {
      const changes = new Map<string, number[]>();
      for (const r of group) {
        const k = key(r);
        const delta = changes.get(k) ?? Array<number>(width).fill(0);
        const error = Number(r.up) - predict(r);
        for (let i = 0; i < width; i++) delta[i] += error * r.x[i] / group.length;
        changes.set(k, delta);
      }
      for (const [k, delta] of changes) {
        const w = weights.get(k) ?? Array<number>(width).fill(0);
        weights.set(k, w.map((v, i) => v + 0.12 / Math.sqrt(h) * (delta[i] - 0.08*v)));
      }
    }
    return { update, score: (r: Row) => (r.p + predict(r)) / 2 };
  }
  const models = [classifier(2,false), classifier(4,true), classifier(8,true), classifier(12,true)];
  const queued = new Map<string, Row[]>();
  for (const r of history) {
    if (r.target <= r.date || r.h !== h) throw new Error("预测样本的目标日期或周期异常");
    if (!queued.has(r.target)) queued.set(r.target, []);
    queued.get(r.target)!.push(r);
  }
  const labels = [...queued.keys()].sort();
  let next = 0;
  const issued = [...history, ...latest].sort((a,b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
  return issued.map((r): StudyRow => {
    while (next < labels.length && labels[next] <= r.date) {
      const matured = queued.get(labels[next++])!;
      for (const m of models) m.update(matured);
    }
    const [calibrated, market, mood, context] = models.map(m => m.score(r));
    return { ...r, calibrated, market, mood, context, selected: qualifies(r.p, context) };
  });
}

export function studyMarket(index: Bar[], stocks: Input[], expected: number) {
  const sessions = marketSessions(index, stocks, expected);
  const now = sessions.get(index.at(-1)?.date ?? "");
  const signals: Signal[] = [];
  const results = HORIZONS.map(h => {
    const history: Row[] = [], latest: Row[] = [];
    for (const { symbol, report, bars } of stocks) {
      const horizon = report.horizons.find(m => m.horizon === h);
      if (!horizon) continue;
      function row(date: string, p: number, t: number, target = "", up = false) {
        const s = sessions.get(date);
        if (!s || !Number.isFinite(p) || p < 0 || p > 1 || bars[t]?.date !== date) return;
        const data = factors(s, symbol, p);
        if (!data) return;
        (target ? history : latest).push({ ...data, symbol, date, t, p, target, up, regime: s.regime, h });
      }
      for (const v of horizon.history) {
        if (bars[v.targetIndex]?.date !== v.targetDate || v.targetIndex - v.originIndex !== h || v.trainedThroughIndex > v.originIndex)
          throw new Error("验证样本与行情未对齐");
        row(v.originDate, v.upProbability, v.originIndex, v.targetDate, v.actualReturn > 0);
      }
      if (now && horizon.asOf === now.date && horizon.upProbability !== null && horizon.status === "ready")
        row(now.date, horizon.upProbability, bars.length - 1);
    }
    const scored = walkForward(history, latest, h);
    for (const { target, symbol, date, p, context, selected, regime, peer, x } of scored)
      if (!target) signals.push({ symbol, date, p, context, selected, regime, peer, h, x });
    return { h, history: scored.filter(r => r.target) };
  });
  return { current: now ? snapshot(now) : null, signals, results };
}
