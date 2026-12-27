import { pairedInterval } from "./contest-metrics.ts";
import { differences, type Difference } from "./model-difference.ts";
import type { Horizon, RaceRow } from "./boost.ts";
import { regimeNames, type MarketState, type RegimeKey } from "./regime-state.ts";

export const candidates = ["逻辑回归", "浅树组合", "XGBoost", "LightGBM", "CatBoost",
  "政策增强", "新闻增强", "行业热度", "公告增强", "全部情报"];
export const gate = { probability: .55, agreement: 7, support: 12 } as const;
const keys = Object.keys(regimeNames) as RegimeKey[];
const sum = (xs: number[]) => xs.reduce((a,b) => a+b, 0);
const valid = (xs: number[], n: number) => xs.length === n &&
  Array.from(xs).every(x => Number.isFinite(x) && x >= 0 && x <= 1);
const ratio = (hits: number, n: number) => n ? hits / n : null;
const mix = (p: number[], w: number[]) => Math.min(1,sum(w.map((v,i) => v*p[i])));
const votes = (p: number[]) => p.slice(0,10).filter(x => x >= .5).length;
export const qualifies = (p: number[], support: number) => support >= gate.support &&
  votes(p) >= gate.agreement && p[10] >= gate.probability;

type Decision = {state: MarketState; support: number; weights: number[]; pooledWeights: number[]};
type Call = Decision & {probs: number[]; selected: boolean; target?: string; up?: boolean};
type Input = {date: string; target: string; symbol: string; raw: number[]; benchmark: number; up: boolean|null};
type Scored = {symbol: string; probs: number[]; selected: boolean; up: boolean|null};
type Day = {date: string; target: string; key: RegimeKey; rows: Scored[]};
type Result = {n:number; hits:number; checked:number; rises:number; selected:number};
export type RegimeSnapshot = { version:"B3"; asOf:string; periods:(RegimeRace&{comparison?:Difference})[];
  actual?:Record<Horizon,Result & {issued:number;dates:number}>;
  bySymbol?:Record<Horizon,Record<string,Result>> };

// Every B1/B2 candidate is a prediction from its own time-ordered fit. Match
// by issue and security, including missing settlements, before learning weights.
export function pairCandidates(original: RaceRow[], intel: RaceRow[]) {
  const lookup = new Map(original.map(r => [r.date + "/" + r.symbol, r]));
  if (original.length !== lookup.size || original.length !== intel.length) throw Error("分行情对照行数不符");
  return intel.map(r => {
    const id = r.date + "/" + r.symbol;
    const b = lookup.get(id);
    if (!b || r.target !== b.target || !valid(b.probs,7) || !valid(r.probs,7)) throw Error("分行情候选错位 " + id);
    lookup.delete(id);
    return { date:r.date, target:r.target, symbol:r.symbol,
      raw:[...b.probs.slice(0,5), ...r.probs.slice(0,5)], benchmark:r.probs[5],
      up:r.up === b.up ? r.up : null };
  });
}

type Loss = {key: RegimeKey; values: number[]};
// One weight per resolved issue date. Blend state and pooled mean Brier
// scores before eliminating any candidate. All ten continue to accrue loss.
export function allocate(losses: Loss[], key?: RegimeKey) {
  const window = losses.slice(-60);
  const same = key ? losses.filter(d => d.key === key).slice(-60) : [];
  const share = same.length / (same.length + 24);
  const mean = (list: Loss[], i:number) => sum(list.map(d => d.values[i])) / (list.length || 1);
  const error = candidates.map((_,i) => (1-share)*mean(window,i) + share*mean(same,i));
  const best = Math.min(...error);
  const scores = error.map(loss => window.length >= 40 && loss > best + .003 ? 0 :
    Math.exp(-200*(loss-best)*window.length/(window.length+20)));
  const total = sum(scores);
  return { weights:scores.map(v => v/total), support:same.length };
}

function dailyLoss(day:Day) {
  const checked = day.rows.filter(r => r.up !== null);
  if (!checked.length) return null;
  return { key:day.key, values:candidates.map((_,i) =>
    sum(checked.map(row => (row.probs[i] - Number(row.up))**2)) / checked.length) };
}

const counts = () => ({ n:0, hits:0 });
const empty = ():Result => ({ n:0, hits:0, selected:0, checked:0, rises:0 });
const byBenchmark = (a:Scored,b:Scored) => b.probs[12]-a.probs[12] || a.symbol.localeCompare(b.symbol);

function summarize(days: Day[], key?: RegimeKey) {
  const selectedDays = days.filter(d => !key || d.key === key);
  let issued = 0, rises = 0, active = 0, selected = 0, checked = 0, correct = 0, n = 0, refN = 0, refHits = 0;
  const errors = Array<number>(13).fill(0), hits = errors.slice();
  const daily = days.map(d => {
    const model = counts(), pooled = counts(), pick = counts(), ref = counts();
    // Keep zero-count dates inside resampling blocks, also for sparse states.
    if (!key || d.key === key) {
      const k = d.rows.filter(r => r.selected).length;
      active += Number(k > 0);
      selected += k;
      issued += d.rows.length;
      // Same day, same quota. Neither missing outcomes nor suspensions
      // cause a replacement pick after the ranking is fixed.
      for (const row of d.rows.slice().sort(byBenchmark).slice(0,k)) {
        if (row.up === null) continue;
        ref.n++; ref.hits += Number(row.up);
      }
      refN += ref.n; refHits += ref.hits;
      for (const {up, probs, selected:chosen} of d.rows) {
        if (up === null) continue;
        n++; rises += Number(up);
        model.n++; pooled.n++;
        model.hits += Number((probs[10] >= .5) === up);
        pooled.hits += Number((probs[11] >= .5) === up);
        if (chosen) { pick.n++; pick.hits += Number(up); }
        probs.forEach((p,i) => {
          hits[i] += Number((p >= .5) === up);
          errors[i] += (p-Number(up))**2;
        });
      }
      checked += pick.n; correct += pick.hits;
    }
    return {model, pooled, pick, ref};
  });
  return { dates:selectedDays.length, from:selectedDays[0]?.date ?? "", to:selectedDays.at(-1)?.date ?? "",
    n, issued, active, selected, checked, rises:correct, refN, baseRate:ratio(rises,n),
    coverage:ratio(selected,issued), precision:ratio(correct,checked), control:ratio(refHits,refN),
    models:hits.map((v,i) => ({ accuracy:ratio(v,n), brier:ratio(errors[i],n) })),
    directionInterval:pairedInterval(daily.map(x=>x.model),daily.map(x=>x.pooled)),
    pickInterval:pairedInterval(daily.map(x=>x.pick),daily.map(x=>x.ref)) };
}

function reports(days:Day[]) {
  return {all:summarize(days),groups:keys.map(key => ({key,stats:summarize(days,key)}))};
}

export function regimeRace(h:Horizon, inputs:Input[], states:Map<string,MarketState>, first = new Map<string,Call>(),
  observe?:(diff:Difference)=>void) {
  const batches = new Map<string,Input[]>();
  for (const r of inputs) {
    if (!batches.has(r.date)) batches.set(r.date,[]);
    batches.get(r.date)!.push(r);
  }
  const dates = Array.from(batches.keys()), last = dates.at(-1);
  const bySymbol = new Map<string,Result>();
  const losses:Loss[] = [], waiting:Day[] = [], history:Day[] = [];
  let previous = "", due = "", feedback = 0;
  for (const [date,group] of batches) {
    const target = group[0].target;
    if (date <= previous || target <= date || target <= due || group.some(r => r.target !== target) ||
        new Set(group.map(r => r.symbol)).size !== group.length) throw Error("分行情日期或证券错位");
    previous = date; due = target;
    while (waiting.length && waiting[0].target <= date) {
      const past = waiting.shift()!;
      const loss = dailyLoss(past);
      if (loss) losses.push(loss);
      history.push(past);
      for (const r of past.rows) {
        if (!bySymbol.has(r.symbol)) bySymbol.set(r.symbol,empty());
        const own = bySymbol.get(r.symbol)!;
        own.selected += Number(r.selected);
        if (r.up === null) continue;
        own.n++; own.hits += Number((r.probs[10]>=.5) === r.up);
        if (r.selected) { own.checked++; own.rises += Number(r.up); }
        if (first.has(past.date + "/" + r.symbol)) feedback++;
      }
    }
    const frozen = group.map(r => first.get(date+"/"+r.symbol)).find(Boolean);
    const state = frozen?.state ?? states.get(date);
    if (!state || !keys.includes(state.key)) throw Error("缺少市场环境 " + date);
    const {weights,support} = frozen ?? allocate(losses,state.key);
    const pooledWeights = frozen?.pooledWeights ?? allocate(losses).weights;
    if ([weights,pooledWeights].some(w=>!valid(w,10)||Math.abs(sum(w)-1)>1e-6)) throw Error("分行情权重无效");
    const rows = group.map(({symbol,raw,up,benchmark}) => {
      const call = first.get(date+"/"+symbol);
      const probs = call?.probs ?? [...raw,mix(raw,weights),mix(raw,pooledWeights),benchmark];
      if (!valid(probs,13) || (call && call.state.key!==state.key)) throw Error("分行情预测异常");
      const selected = call?.selected ?? qualifies(probs,support);
      const actual = call ? (call.target===target ? call.up ?? null : null) : up;
      return {symbol,probs,selected,up:actual};
    });
    if (date===last) {
      if (!losses.length || waiting.length) throw Error("分行情训练日期不足或未结算");
      if(observe) observe(differences([...candidates,"分行情组合","统一权重组合","情报组合"],
        history.flatMap(d=>d.rows.map(r=>({...r,date:d.date})))));
      const signals = rows.map(({symbol,probs,selected}) => ({
        symbol,probs,selected,votes:votes(probs), ...omitSelected(bySymbol.get(symbol) ?? empty()),
      }));
      return { h, date, ref:target, state, weights, pooledWeights, support, signals, feedback,
        allocations:keys.map(key=>({key,...(key===state.key ? {weights,support} : allocate(losses,key))})),
        all:reports(history), recent:reports(history.slice(-60)) };
    }
    waiting.push({date,target,key:state.key,rows});
  }
  throw Error("没有可用的分行情预测");
}

function omitSelected({n,hits,checked,rises,selected}:Result) {
  return {n,hits,checked,rises,priorSelections:selected};
}

export type RegimeRace = ReturnType<typeof regimeRace>;
