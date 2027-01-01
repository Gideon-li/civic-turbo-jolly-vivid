import type { ChartDay } from "./contest.ts";

type Direction = -1 | 0 | 1;
const bounded = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1;
const clamp = (v: number) => Math.max(-1, Math.min(1, v));

/** The annual company trend supplies the direction when sufficiently strong. */
export function protectDirection(v: number, strong: Direction) {
  return strong ? strong * Math.max(.15, strong * v) : Math.max(-.09,Math.min(.09,v));
}

/** Pair order after the original composites is decade / year / month / day.
 * Old two-value calendars use the supplied composites as the only available
 * layer. A partial ten-value record must never be interpreted as a legacy one.
 */
export function chartLayers(day: ChartDay, symbol: string, q = day?.market) {
  const firm = day?.companies?.[symbol];
  if (!Array.isArray(firm) || (firm.length !== 2 && firm.length !== 10) ||
      !Array.from(firm).every(bounded) || !bounded(q)) throw Error("缺少有效排盘 " + symbol);
  const leg = (j: number) => firm.length === 2 ? firm[j] :
    clamp(.20 * firm[2+j] + .55 * firm[4+j] + .15 * firm[6+j] + .10 * firm[8+j]);
  const b = leg(0), z = leg(1);
  const annualB = firm[4] ?? b, annualZ = firm[5] ?? z;
  const annual = (annualB+annualZ)/2;
  const strong: Direction = annual >= .1 ? 1 : annual <= -.1 ? -1 : 0;
  const base = protectDirection((b + z) / 2, strong);
  const conflict = strong*q<0;
  const combined = conflict ? strong*Math.min(.08,Math.abs(base)*.5)*(1-.8*Math.abs(q)) :
    strong ? clamp(base*(1+.6*Math.abs(q))) : clamp(base+.5*q);
  return {b,z,annualB,annualZ,annual,strong,base,q,conflict,adjustment:combined-base,combined};
}
