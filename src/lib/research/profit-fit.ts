export type ProfitSample = { date: string; exit: string; key: string; p: number; net: number };
type Mark = { date: string; nav: number; exposure: number; open: number };
type Close = { exit: string; net: number };
type Moments = { mass: number; wins: number; sum: number; loss: number };

const probability = (p: number) => Number.isFinite(p) && p >= 0 && p <= 1;
const ratio = (x: number, n: number) => n ? x / n : null;
const empty = (): Moments => ({ mass: 0, wins: 0, sum: 0, loss: 0 });

function observe(m: Moments, weight: number, net: number) {
  m.mass += weight;
  m.wins += weight * Number(net > 0);
  m.sum += weight * net;
  m.loss += weight * Math.max(0, -net);
}

function smooth(m: Moments, days: number, prior: { probability: number; expected: number; downside: number }) {
  const total = m.mass + days;
  return {
    probability: (m.wins + days * prior.probability) / total,
    expected: (m.sum + days * prior.expected) / total,
    downside: (m.loss + days * prior.downside) / total,
  };
}

/** Fit one model and horizon at a time. The caller supplies its trailing sample window.
 * Give each signal date unit mass, dividing it among that day's realized trades.
 * A Cauchy kernel halves the weight at a score distance of 2.5 percentage points.
 * Shrink score neighbors toward all scores, then same-regime neighbors toward
 * the pooled score estimate. Downside is E[max(-net, 0)] across all trades,
 * in return units, so even profitable trades count in its denominator.
 */
export function profitEstimate(samples: ProfitSample[], cut: string, key: string, p: number) {
  if (!cut || !key || !probability(p)) throw Error("盈利估计参数无效");
  const counts = new Map<string, number>();
  let n = 0;
  for (const s of samples) {
    // A known decision with an unresolved or deferred exit is still unlabeled.
    if (s.date > cut || !s.exit || s.exit > cut) continue;
    if (!s.date || s.date >= s.exit || !s.key || !probability(s.p) || !Number.isFinite(s.net) || s.net < -1)
      throw Error("盈利训练样本无效");
    counts.set(s.date, (counts.get(s.date) ?? 0) + 1);
    n++;
  }
  const days = counts.size;
  if (!days) return { n, days, probability: null, expected: null, downside: null };
  const all = empty(), nearby = empty(), local = empty();
  for (const s of samples) {
    if (s.date > cut || !s.exit || s.exit > cut) continue;
    const weight = 1 / counts.get(s.date)!;
    const kernel = weight / (1 + ((s.p - p) / .025) ** 2);
    observe(all, weight, s.net);
    observe(nearby, kernel, s.net);
    if (s.key === key) observe(local, kernel, s.net);
  }
  // Neutral profitability prior, retaining the observed cost of losing trades.
  const base = smooth(all, 12, { probability: .5, expected: 0, downside: all.loss / all.mass });
  const score = smooth(nearby, 20, base);
  return { n, days, ...smooth(local, 20, score) };
}

/** NAV includes open positions. Trade statistics use only exits in [from, cut].
 * Exposure and flat days use the account state at each benchmark close.
 */
export function accountStats(marks: Mark[], fills: Close[], from: string, cut: string) {
  let origin = 1, high = 1, nav = 1, drawdown = 0, invested = 0, flat = 0, days = 0;
  let previous = "";
  for (const m of marks) {
    if (m.date > cut) continue;
    if (m.date <= previous || !Number.isFinite(m.nav) || m.nav <= 0 ||
        !Number.isFinite(m.exposure) || m.exposure < 0 || m.exposure > 1 + 1e-10 ||
        !Number.isSafeInteger(m.open) || m.open < 0) throw Error("账户净值或仓位记录无效");
    previous = m.date;
    nav = m.nav;
    if (m.date < from) {
      high = origin = nav;
      continue;
    }
    high = Math.max(high, nav);
    drawdown = Math.max(drawdown, 1 - nav / high);
    invested += m.exposure;
    flat += Number(m.open === 0);
    days++;
  }
  let trades = 0, wins = 0, losses = 0, gain = 0, loss = 0;
  for (const f of fills) {
    if (!f.exit || f.exit < from || f.exit > cut) continue;
    if (!Number.isFinite(f.net) || f.net < -1) throw Error("账户成交收益无效");
    trades++;
    if (f.net > 0) { wins++; gain += f.net; }
    if (f.net < 0) { losses++; loss -= f.net; }
  }
  return {
    net: nav / origin - 1, drawdown, trades, wins, rate: ratio(wins, trades),
    payoff: wins && losses ? (gain / wins) / (loss / losses) : null,
    mean: ratio(gain - loss, trades), exposure: days ? invested / days : 0, flat, days,
  };
}
