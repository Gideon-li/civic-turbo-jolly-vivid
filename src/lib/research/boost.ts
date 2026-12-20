import { compete, type Point } from "./contest.ts";
import { measure, pairedInterval, type Sample } from "./contest-metrics.ts";
import type { Bar } from "./types.ts";

export const boostNames = ["逻辑回归", "浅树组合", "XGBoost", "LightGBM", "CatBoost", "竞赛组合", "原动态组合"];
export type Horizon = 1 | 3 | 5;
type Fold = { from: string; to: string; through: string; n: number; dates: number };
type TreeOutput = { h: Horizon; scores: (number[] | null)[]; folds: Fold[] };
type Issued = { probs: number[]; weights: number[]; up?: boolean; target?: string };
type Counts = { n: number; hits: number[] };
export type LiveBoost = Counts & { issued: number; dates: number; bySymbol: Record<string, Counts> };
const zeros = (n: number) => Array<number>(n).fill(0);
const counts = (): Counts => ({ n: 0, hits: zeros(7) });
const sum = (v: number[]) => v.reduce((s, x) => s + x, 0);
const valid = (v: number[], n: number) => v?.length === n && Array.from(v).every(x => Number.isFinite(x) && x >= 0 && x <= 1);

// Use one loss vector per *resolved date*. Large cross sections do not
// get more votes. Inactive candidates still receive the next observation.
export function competitionWeights(losses: number[][]) {
  if (!losses.length) return Array<number>(5).fill(.2);
  const window = losses.slice(-60);
  const mean = zeros(5).map((_, i) => sum(window.map(v => v[i])) / window.length);
  const best = Math.min(...mean);
  const votes = mean.map(loss => window.length >= 40 && loss > best + .003
    ? 0 : Math.exp(-200 * (loss - best) * window.length / (window.length + 20)));
  const total = sum(votes);
  return votes.map(v => v / total);
}

function report(rows: Sample[], bars: Map<string, Bar[]>, h: Horizon) {
  const stats = measure(rows, bars, h, 6);
  const days = new Map<string, Counts>();
  for (const { date, up, scores } of rows) {
    if (!days.has(date)) days.set(date, counts());
    const day = days.get(date)!;
    if (up === null) continue;
    day.n++;
    scores.forEach((p, i) => { day.hits[i] += Number((p >= .5) === up); });
  }
  const series = (i: number) => Array.from(days.values(), d => ({ n: d.n, hits: d.hits[i] }));
  return { ...stats, directionInterval: pairedInterval(series(5), series(6)) };
}

/** Join the worker output by its exact matrix order. In particular, never
 * delete suspended issues or the overlapping, still-unresolved last few days
 * before the join. Historical rows enter feedback only at their target close.
 */
export function race(batches: Point[][], tree: TreeOutput, bars: Map<string, Bar[]>,
  first = new Map<string, Issued>()) {
  const { h, folds, scores } = tree;
  const { history, latest } = compete(batches, h, null);
  const last = latest[0];
  if (!last || folds.at(-1)?.from !== last.date || folds.at(-1)?.to !== last.date ||
    folds.some((f, i) => ![f.from, f.to, f.through].every(v => /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v))) ||
      !Number.isInteger(f.n) || !Number.isInteger(f.dates) || f.through > f.from || f.to < f.from || f.dates < 120 || f.n < f.dates ||
      (i > 0 && folds[i - 1].to >= f.from))) throw Error("机器学习训练日期错位");
  const trained = new Map<string, number[]>();
  let k = 0;
  for (const batch of batches) {
    const date = batch[0].date;
    const fold = folds.find(f => f.from <= date && date <= f.to);
    for (const row of batch) {
      const v = scores[k++];
      if (!fold && date < folds[0].from && v === null) continue;
      if (!fold || !v || !valid(v, 3)) throw Error("提升树概率异常 " + date);
      trained.set(date + "/" + row.symbol, v);
    }
  }
  if (scores.length !== k) throw Error("训练行数不匹配");
  const dates = new Map<string, typeof history>();
  for (const row of [...history, ...latest]) {
    if (row.date < folds[0].from) continue;
    if (!dates.has(row.date)) dates.set(row.date, []);
    dates.get(row.date)!.push(row);
  }
  const losses: number[][] = [];
  const waiting: { target: string; loss: number[] }[] = [];
  const bySymbol = new Map<string, Counts>();
  const signals: (Counts & { symbol: string; probs: number[] })[] = [];
  const samples: Sample[] = [];
  let weights: number[] = [], feedback = 0;
  for (const [date, group] of dates) {
    while (waiting.length && waiting[0].target <= date) losses.push(waiting.shift()!.loss);
    weights = competitionWeights(losses);
    const frozen = group.map(row => first.get(date + "/" + row.symbol)).find(Boolean);
    if (frozen) weights = frozen.weights;
    if (!valid(weights, 5) || Math.abs(sum(weights) - 1) > 1e-6) throw Error("模型权重无效");
    const loss = zeros(5);
    let n = 0;
    for (const row of group) {
      const { symbol, t, target } = row, key = date + "/" + symbol;
      const extra = trained.get(key);
      if (!extra) throw Error("缺少同日模型 " + key);
      const raw = [row.scores[1], row.scores[2], ...extra];
      const call = first.get(key);
      const probs = call?.probs ?? [...raw, sum(raw.map((p, i) => p * weights[i])), row.scores[3]];
      if (!valid(probs, 7)) throw Error("模型输出异常 " + key);
      if (!bySymbol.has(symbol)) bySymbol.set(symbol, counts());
      const own = bySymbol.get(symbol)!;
      if (date === last.date) {
        signals.push({ symbol, probs, ...own });
        continue;
      }
      // With a first call, wait for its actual settlement. Missing archived
      // outcomes must not be replaced with a revised backtest label.
      const up = call ? (call.target === target ? call.up ?? null : null) : row.up;
      samples.push({ symbol, date, t, scores: probs, up });
      if (up === null) continue;
      if (call) feedback++;
      n++;
      own.n++;
      probs.forEach((p, i) => {
        own.hits[i] += Number((p >= .5) === up);
        if (i < 5) loss[i] += (p - Number(up)) ** 2;
      });
    }
    if (n) waiting.push({ target: group[0].target, loss: loss.map(v => v / n) });
  }
  if (!signals.length || !samples.length || waiting.length) throw Error("竞赛缺少已到期的验证样本");
  const cutoff = [...new Set(samples.map(s => s.date))].slice(-60)[0];
  return {
    h, date: last.date, ref: last.ref, weights, signals, folds, feedback,
    all: report(samples, bars, h), recent: report(samples.filter(r => r.date >= cutoff), bars, h),
  };
}

export type Race = ReturnType<typeof race>;
export type BoostSnapshot = {
  version: "B1"; asOf: string; periods: Race[]; actual?: Record<Horizon, LiveBoost>;
};
