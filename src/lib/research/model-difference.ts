import { names, type Scored } from "./contest.ts";
import { modelNames, type fitIndividual } from "./individual.ts";

type Row = { date: string; symbol: string; up: boolean | null; probs: number[] };
type Log = ReturnType<typeof fitIndividual>["log"];
const chartLabels = (control?: Log) => [...names, ...modelNames.slice(3), ...(control ? ["仅历史涨跌"] : [])];
const id = (r: Pick<Row, "symbol" | "date">) => r.date + "/" + r.symbol;
const valid = (xs: number[], n: number) => Array.isArray(xs) && xs.length === n &&
  Array.from(xs).every(p => Number.isFinite(p) && p >= 0 && p <= 1);

/** Compare every pair on the exact same resolved calls. j replaces i, hence
 * fixes - breaks is the difference in correct counts, even when rounded
 * accuracies coincide. An equal probability is stricter than an equal vote. */
export function differences(labels: string[], rows: Row[]) {
  const dates = new Set<string>(), seen = new Set<string>();
  const byDay = new Map<string, Row[]>();
  let n = 0, rises = 0;
  const counters = labels.map(() => ({ hits: 0, bullish: 0, loss: 0 }));
  const pairs = labels.flatMap((_, i) => labels.slice(i+1).map((_, offset) => ({
    i, j: i+1+offset, flips: 0, fixes: 0, breaks: 0, gap: 0, same: 0, common: 0,
  })));
  for (const row of rows) {
    const key = id(row);
    const { up, probs } = row;
    if (!row.date || !row.symbol || seen.has(key) || !valid(probs, labels.length) ||
      (up !== null && typeof up !== "boolean")) throw Error("模型差异样本重复或无效 " + key);
    seen.add(key);
    // Do not promote a lower-ranked stock to replace an unknown outcome.
    if (!byDay.has(row.date)) byDay.set(row.date, []);
    byDay.get(row.date)!.push(row);
    if (up === null) continue;
    dates.add(row.date);
    n++;
    rises += Number(up);
    for (let i=0; i<probs.length; i++) {
      const p = probs[i], m = counters[i];
      m.hits += Number((p >= .5) === up);
      m.bullish += Number(p >= .5);
      m.loss += (p - Number(up)) ** 2;
    }
    for (const pair of pairs) {
      const a = probs[pair.i], b = probs[pair.j];
      pair.same += Number(a === b);
      pair.gap += Math.abs(a-b);
      if ((a >= .5) === (b >= .5)) continue;
      pair.flips++;
      if ((b >= .5) === up) pair.fixes++;
      else pair.breaks++;
    }
  }
  let places = 0;
  for (const day of byDay.values()) {
    if (day.length < 10) continue;
    const top = labels.map((_, i) => new Set(day.slice().sort((a,b) =>
      b.probs[i] - a.probs[i] || a.symbol.localeCompare(b.symbol)).slice(0,10).map(r => r.symbol)));
    places += 10;
    for (const p of pairs) for (const symbol of top[p.i]) p.common += Number(top[p.j].has(symbol));
  }
  const mean = (x: number) => n ? x/n : null;
  return {
    labels: [...labels], n, dates: dates.size, baseRate: mean(rises),
    models: counters.map(m => ({ accuracy: mean(m.hits), upRate: mean(m.bullish), brier: mean(m.loss) })),
    pairs: pairs.map(({ common, ...p }) => ({ ...p, gap: mean(p.gap), top10Overlap: places ? common/places : null })),
  };
}

export type Difference = ReturnType<typeof differences>;

// R1 adds an issuer-specific warm-up. Use R1's scored subset, never A1's
// full denominator or the position of a row in the other experiment. The
// overlap metric for this joined view is restricted to resolved R1 stocks.
function joined(history: Scored[], log: Log, intercept?: Log): Row[] {
  const lookup = new Map<string, Scored>();
  for (const row of history) {
    const key = id(row);
    if (lookup.has(key)) throw Error("动态组合样本重复 " + key);
    lookup.set(key, row);
  }
  const control = intercept && new Map(intercept.map(row => [id(row),row]));
  if (control && (control.size !== intercept?.length || control.size !== log.length))
    throw Error("截距对照样本数不一致");
  return log.map(r => {
    const key = id(r), a = lookup.get(key);
    if (!a || a.target !== r.target || a.up !== r.up || typeof r.up !== "boolean" ||
      !valid(a.scores, names.length) || !valid(r.probabilities, modelNames.length))
      throw Error("排盘对比样本错位或无效 " + key);
    lookup.delete(key);
    const probs = [...a.scores, ...r.probabilities.slice(3)];
    if (control) {
      const c = control.get(key);
      if (!c || c.up !== r.up || c.target !== r.target || !valid(c.probabilities, modelNames.length) ||
          c.probabilities[3] !== c.probabilities[4] || c.probabilities[3] !== c.probabilities[5])
        throw Error("截距对照样本错位或无效 " + key);
      probs.push(c.probabilities[3]);
    }
    return { symbol: r.symbol, date: r.date, up: r.up, probs };
  });
}

export function chartDifference(history: Scored[], log: Log, intercept?: Log): Difference {
  return differences(chartLabels(intercept), joined(history, log, intercept));
}

export function stockDifferences(history: Scored[], log: Log, intercept?: Log): Record<string, Difference> {
  const labels = chartLabels(intercept);
  const groups = new Map<string, Row[]>();
  for (const { symbol } of history) if (!groups.has(symbol)) groups.set(symbol, []);
  for (const r of joined(history, log, intercept)) groups.get(r.symbol)!.push(r);
  return Object.fromEntries(Array.from(groups, ([symbol, rows]) => [symbol, differences(labels, rows)]));
}
