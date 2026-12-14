import { scorePredictions, type ForecastEntry } from "./forecast-log.ts";
import type { Regime } from "./market-study.ts";

export type Experiment = ForecastEntry & {
  baseline: number; selected: boolean; regime: Regime;
  light: number | null; boost: number | null; peer: number | null;
};

export function compareLive(rows: Experiment[]) {
  const resolved = rows.filter(r => r.outcome && !r.outcome.late);
  const picked = resolved.filter(r => r.selected);
  const metrics = (key: "baseline" | "upProbability" | "light" | "boost") =>
    scorePredictions(resolved.flatMap(r => r[key] === null ? [] : [{ probability: r[key], actualReturn: r.outcome!.actualReturn }]));
  return {
    n: resolved.length, days: new Set(resolved.map(r => r.asOf)).size, pending: rows.filter(r => !r.outcome).length,
    late: rows.filter(r => r.outcome?.late).length, count: picked.length,
    hits: picked.filter(r => r.outcome!.actualReturn > 0).length,
    baseline: metrics("baseline"), context: metrics("upProbability"), light: metrics("light"), boost: metrics("boost"),
  };
}
