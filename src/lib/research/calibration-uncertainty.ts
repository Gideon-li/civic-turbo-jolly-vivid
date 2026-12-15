import type { CalibrationSample } from "./calibration-report.ts";

const BLOCK = 20;
const DRAWS = 2_000;

type Totals = { raw: number; rawHits: number; calibrated: number; calibratedHits: number };

function quantile(sorted: number[], q: number) {
  const position = (sorted.length - 1) * q;
  const i = Math.floor(position);
  return sorted[i] + (position - i) * (sorted[Math.ceil(position)] - sorted[i]);
}

/** Paired circular block bootstrap of calibrated minus raw bullish precision.
 * Keep entire market dates together, including dates with no bullish calls.
 * Both ratios use pooled stock counts, not averages of daily percentages. */
export function precisionInterval(rows: CalibrationSample[]): { low: number; high: number } | null {
  const dates = new Map<string, Totals>();
  for (const { date, raw, calibrated, up } of rows) {
    let day = dates.get(date);
    if (!day) {
      day = { raw: 0, rawHits: 0, calibrated: 0, calibratedHits: 0 };
      dates.set(date, day);
    }
    if (raw >= 0.5) {
      day.raw++;
      day.rawHits += Number(up);
    }
    if (calibrated >= 0.5) {
      day.calibrated++;
      day.calibratedHits += Number(up);
    }
  }
  const days = [...dates.keys()].sort().map(date => dates.get(date)!);
  const n = days.length;
  if (n < 60 || days.filter(d => d.raw).length < 20 || days.filter(d => d.calibrated).length < 20) return null;

  // Local xorshift32 state makes the result independent of previous reports.
  let seed = 0x6d2b79f5;
  const deltas: number[] = [];
  for (let draw = 0; draw < DRAWS; draw++) {
    let raw = 0, rawHits = 0, calibrated = 0, calibratedHits = 0;
    for (let offset = 0; offset < n; offset += BLOCK) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const start = Math.floor((seed >>> 0) / 0x100000000 * n);
      const length = Math.min(BLOCK, n - offset);
      for (let j = 0; j < length; j++) {
        const d = days[(start + j) % n];
        raw += d.raw;
        rawHits += d.rawHits;
        calibrated += d.calibrated;
        calibratedHits += d.calibratedHits;
      }
    }
    if (raw && calibrated) deltas.push(calibratedHits / calibrated - rawHits / raw);
  }
  if (deltas.length < DRAWS * 0.95) return null;
  deltas.sort((a,b) => a - b);
  return { low: quantile(deltas, 0.025), high: quantile(deltas, 0.975) };
}
