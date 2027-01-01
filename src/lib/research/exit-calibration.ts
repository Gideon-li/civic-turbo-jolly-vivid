export type CalibrationRow = { date: string; exit: string; raw: number; net: number };
type Prediction = CalibrationRow & { p: number };

const probability = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const daysChecked = new Set<string>();

// Consecutive fits revisit the same trading calendar thousands of times.
function validDay(s: string) {
  if (daysChecked.has(s)) return true;
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(s)) ||
      new Date(s).toISOString().slice(0, 10) !== s) return false;
  if (daysChecked.size >= 4096) daysChecked.clear();
  daysChecked.add(s);
  return true;
}

function validate(r: CalibrationRow) {
  if (!validDay(r.date) || !validDay(r.exit) || r.date >= r.exit || !probability(r.raw) ||
      !Number.isFinite(r.net) || r.net < -1) throw Error("盈利校准样本无效");
}

/** The caller supplies a trailing window of predictions made before each trade.
 * A deferred exit is not a label until the close of the actual sale date.
 * Fit a monotone affine map by squared error, giving each signal day one vote.
 * Centering raw probabilities separates the mean correction from the slope.
 * Both terms shrink to the identity fit. Do not reverse or amplify rankings.
 */
export function calibrateProfit(rows: CalibrationRow[], cut: string, raw: number) {
  if (!validDay(cut) || !probability(raw)) throw Error("盈利校准参数无效");
  const counts = new Map<string, number>();
  let n = 0, through: string | null = null;
  for (const r of rows) {
    if (!r.exit || r.exit > cut || r.date > cut) continue;
    validate(r);
    counts.set(r.date, (counts.get(r.date) ?? 0) + 1);
    if (through === null || r.exit > through) through = r.exit;
    n++;
  }
  const days = counts.size;
  if (!days) return { p: raw, n, days, through };

  let x = 0, y = 0, xx = 0, xy = 0;
  for (const r of rows) {
    if (!r.exit || r.exit > cut || r.date > cut) continue;
    const weight = 1 / counts.get(r.date)!;
    const win = Number(r.net > 0);
    x += weight * r.raw;
    y += weight * win;
    xx += weight * r.raw * r.raw;
    xy += weight * r.raw * win;
  }
  const center = x / days;
  const bias = (y - x) / (days + 30);
  const penalty = 20 * .1 ** 2;
  const slope = clamp((xy - center * y + penalty) / (Math.max(0, xx - center * x) + penalty));
  const p = clamp(center + bias + slope * (raw - center));
  return { p, n, days, through };
}

const edges = [0, .4, .45, .48, .5, .52, .55, .6, 1];
const mean = (sum: number, n: number) => n ? sum / n : null;

/** Score raw and previously issued calibrated forecasts on identical closed
 * trades, never refitting them on audit labels. Both Brier scores use one vote
 * per trade. In each calibrated-probability bin, raw and average are the two
 * mean probabilities, rate is the realized win rate. The last bin includes 1.
 */
export function calibrationAudit(rows: Prediction[]) {
  const days = new Set<string>();
  const bins = edges.slice(1).map((to, i) => ({ from: edges[i], to, n: 0, raw: 0, average: 0, rate: 0 }));
  let n = 0, raw = 0, calibrated = 0, wins = 0, sum = 0;
  for (const r of rows) {
    if (!r.exit) continue;
    validate(r);
    if (!probability(r.p)) throw Error("校准后盈利概率无效");
    const win = Number(r.net > 0);
    n++;
    days.add(r.date);
    raw += (r.raw - win) ** 2;
    calibrated += (r.p - win) ** 2;
    wins += win;
    sum += r.p;
    const bin = bins.find(b => r.p < b.to) ?? bins[bins.length - 1];
    bin.n++;
    bin.raw += r.raw;
    bin.average += r.p;
    bin.rate += win;
  }
  return {
    n, days: days.size, raw: mean(raw, n), calibrated: mean(calibrated, n),
    rate: mean(wins, n), average: mean(sum, n),
    bins: bins.map(b => ({ ...b, raw: mean(b.raw, b.n), average: mean(b.average, b.n), rate: mean(b.rate, b.n) })),
  };
}
