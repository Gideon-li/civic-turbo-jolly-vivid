import assert from "node:assert/strict";
import { test } from "node:test";
import { CALIBRATION_UNIVERSE as stocks } from "./calibration-universe.ts";
import { compete, signals, type Calendar, type Point } from "./contest.ts";
import { dailyPanel, longPanel, projectedDate, type Months } from "./contest-panel.ts";
import { buildAdaptiveForecast, contestBaseline } from "./forecast.ts";
import type { Bar } from "./types.ts";

// Mechanics only. No historical performance claims are derived from these fixtures.
const iso = (stamp: number) => new Date(stamp).toISOString().slice(0, 10);
const date = (i: number) => iso(Date.UTC(2023, 0, 2 + i + 2 * Math.floor(i / 5)));
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-12, actual + " vs " + expected);
const bars = (n: number, offset = 0): Bar[] => Array.from({length:n}, (_, i) => {
  const open = 100 + 5 * Math.cos((i + offset) / 9);
  const close = open + Math.sin((i + offset) / 3);
  return { date:date(i), open, close, high:open+2, low:open-2, volume:1000 + i };
});

test("WF2 baseline equals a fresh production forecast on each prefix, even between validation dates", () => {
  const security = bars(335), benchmark = bars(335, 17);
  const all = contestBaseline(security, benchmark);
  for (const length of [160, 165, 273, 301, 334, 335]) {
    const report = buildAdaptiveForecast(security.slice(0, length), benchmark.slice(0, length));
    for (const { h, daily } of all) {
      const history = report.horizons.find(x => x.horizon === h)!;
      assert.equal(daily[length - 1] ?? null, history.upProbability);
      for (const point of history.history) assert.equal(daily[point.originIndex], point.upProbability);
    }
  }
});

function fixture(n: number, h = 1) {
  const calendar: Calendar = {};
  const batches = Array.from({length:n}, (_, i): Point[] => {
    const ref = date(i+h);
    calendar[ref] = { market:.25, companies:{aa:[.75,.5], bb:[.75,.5]}, hours:[] };
    return ["aa","bb"].map(symbol => ({
      symbol, t:i, date:date(i), target:ref, ref, board:symbol==="aa"?"科创板":"创业板",
      regime:"震荡", x:[1,.3,-.2,.2,0,.4,0,.2], baseline:.72, up:symbol==="aa",
    }));
  });
  return { batches, calendar };
}

test("only outcomes due by issue time can update models, group weights or earlier rankings", () => {
  const h = 5;
  const { batches, calendar } = fixture(93, h);
  const now = date(75);
  const original = compete(batches, h, calendar);
  const shifted = compete(batches.map(day => day.map(r => r.target > now ? {...r,up:!r.up} : r)), h, calendar);
  const prefix = compete(batches.slice(0,76), h, calendar);
  assert.equal(prefix.weights.through, now);
  assert.equal(prefix.weights.dates, 71);
  assert.equal(prefix.weights.samples, 142);
  // The evaluation flag is frozen at issue time after 60 matured dates, not at settlement.
  assert.equal(original.history[0].date, date(59 + h));
  assert.equal(original.history.at(-1)!.target, date(92));
  const issued = (r: typeof original) => r.history.filter(p => p.date <= now).map(p => [p.scores,p.mix]);
  assert.deepEqual(issued(original), issued(shifted));
  assert.deepEqual(issued(original).slice(-2), prefix.latest.map(p => [p.scores,p.mix]));
  assert.notDeepEqual(original.latest[0].scores, shifted.latest[0].scores);
});

test("board and regime specialists use their own matured labels and normalized mixture weights", () => {
  const { batches, calendar } = fixture(56);
  const [a,b] = compete(batches,1,calendar).latest;
  assert.ok(a.scores[1] > b.scores[1] && a.scores[2] > b.scores[2]);
  assert.ok(a.mix[0] > b.mix[0]);
  for (const p of [a,b]) {
    assert.ok(p.mix.every(w => w >= .05));
    near(p.mix.reduce((s,w) => s+w,0),1);
    near(p.mix.reduce((s,w,i) => s+w*p.scores[i],0),p.scores[3]);
    assert.ok(p.scores.every(v => Number.isFinite(v) && v>0 && v<1));
  }
  // A single board with the exact same inputs, alternating market regimes.
  const regimeBatches = batches.map(([r],i) => [{...r,regime:i%2?"偏弱":"偏强",up:i%2===0}]);
  const last = regimeBatches.at(-1)![0];
  regimeBatches.at(-1)!.push({...last,regime:"偏强",symbol:"bb"});
  const [weak,strong] = compete(regimeBatches,1,calendar).latest;
  assert.ok(strong.scores[1] > weak.scores[1] && strong.scores[2] > weak.scores[2]);
  assert.ok(strong.mix[0] > weak.mix[0]);
});

test("published coefficients separately reconstruct the internal control and internal-plus-market score", () => {
  const { batches, calendar } = fixture(45);
  const positive = batches.map(([p]) => [p]);
  const run = () => compete(positive,1,calendar);
  const { latest:[r], weights:w } = run();
  const base=(.75+.5)/2, combined=base*(1+.6*.25);
  assert.deepEqual(r.factors,[.75,.5,combined,combined*base]);
  const internal = w.bazi*r.factors[0]+w.ziwei*r.factors[1];
  const delta = w.market*r.factors[2]+w.interaction*r.factors[3];
  const logit = (p:number) => Math.log(p/(1-p));
  near(logit(r.scores[4])-logit(r.scores[3]),internal);
  near(logit(r.scores[6])-logit(r.scores[3]),delta);
  assert.ok(internal > 0 && delta > 0);
  const day = calendar[r.ref];
  day.market = 0;
  const noMarket = run();
  assert.deepEqual(noMarket.weights,w);
  assert.deepEqual(noMarket.latest[0].scores.slice(0,5),r.scores.slice(0,5));
  assert.ok(noMarket.latest[0].scores[5]>r.scores[3]);
  assert.ok(noMarket.latest[0].scores[5]<r.scores[5]);
  day.market = .25;
  day.companies.aa = [0,0];
  const noCompany = run().latest[0];
  assert.deepEqual(noCompany.scores.slice(0,4),r.scores.slice(0,4));
  near(noCompany.scores[4],r.scores[3]);
  assert.ok(noCompany.scores[5]>r.scores[3]);
  assert.ok(noCompany.scores[5]<r.scores[5]);
});

test("both layered models use the shared market to attenuate, never invert, a strong annual mean",()=>{
  const { batches, calendar } = fixture(45);
  const positive=batches.map(([p])=>[p]);
  const last=calendar[positive.at(-1)![0].ref];
  function forecast(values:number[],q:number){
    last.companies.aa=values;
    last.market=q;
    return compete(positive,1,calendar).latest[0].scores;
  }
  for(const direction of [-1,1]){
    const conflicting=[0,0,-1,-1,.7,-.1,-1,-1,-1,-1].map(x=>x*direction);
    const contrary=forecast(conflicting,-direction);
    const aligned=forecast(conflicting,direction);
    assert.deepEqual(contrary.slice(0,5),aligned.slice(0,5));
    for(const i of [4,5,6])assert.ok(direction*(contrary[i]-contrary[3])>0);
    for(const i of [5,6])assert.ok(direction*(aligned[i]-contrary[i])>0);
    const neutral=forecast([0,0],direction);
    for(const i of [5,6])assert.ok(direction*(neutral[i]-neutral[3])>0);
  }
  const equal=forecast([.5,.5],0);
  const swing=forecast([0,0],1);
  near(equal[5],swing[5]);
  assert.notEqual(equal[6],swing[6]);
  const hostile=compete(positive.map(([p])=>[{...p,up:false}]),1,calendar);
  const w=hostile.weights;
  assert.ok([w.bazi,w.ziwei,w.market,w.interaction].every(x=>x>=0));
});

test("missing outcomes and charts do not train a bearish or fabricated signal", () => {
  const { batches, calendar } = fixture(8);
  batches[0][1].up = null;
  for (const r of batches[1]) r.up = null;
  const result = compete(batches,1,calendar);
  assert.equal(result.weights.samples,11);
  assert.equal(result.weights.dates,6);
  const last = calendar[batches.at(-1)![0].ref];
  assert.throws(() => signals(last,"unknown"));
  assert.throws(() => signals({...last,market:1.01},"aa"));
  assert.throws(() => compete(batches.slice().reverse(),1,calendar));
  assert.throws(() => compete([[batches[0][0],batches[1][1]]],1,calendar));
  assert.throws(() => compete([[{...batches[0][0],target:date(0)}]],1,calendar));
  assert.throws(() => compete([[{...batches[0][0],baseline:NaN}]],1,calendar));
  delete last.companies.aa;
  assert.throws(() => compete(batches,1,calendar));
});

test("daily calendar skips closed sessions and keeps a suspended stock in its original cohort", () => {
  assert.equal(projectedDate("2026-12-18",1),"2026-12-21");
  assert.equal(projectedDate("2026-12-25",5),"2027-01-04");
  assert.equal(projectedDate("2027-02-04",1),"2027-02-15");
  assert.equal(projectedDate("2026-12-18",3,["2026-12-21"]),"2026-12-24");
  assert.throws(() => projectedDate("invalid",1));
  const data = bars(172);
  const series = new Map(stocks.map(s => [s.symbol,data]));
  for (const index of ["sh000300","sz399006","sh000688"]) series.set(index,data);
  const symbol = stocks[0].symbol;
  series.set(symbol,data.filter((_,i) => i!==169));
  const panel = dailyPanel(series);
  const before = panel.get(3)!.find(group => group[0].date===date(167))!;
  assert.equal(before.length,stocks.length);
  assert.equal(before[0].ref,date(170));
  assert.equal(before.find(r => r.symbol===symbol)!.up,null);
  assert.equal(before.find(r => r.symbol===symbol)!.move,null);
  assert.equal(before.find(r => r.symbol!==symbol)!.up,data[170].close>data[167].close);
  near(before.find(r => r.symbol!==symbol)!.move!,data[170].close/data[167].close-1);
  for (const h of [1,3,5] as const) {
    const latest = panel.get(h)!.at(-1)!;
    assert.equal(latest[0].ref,date(171+h));
    assert.ok(latest.every(r => r.up===null&&r.move===null));
  }
});

test("monthly and annual panels use next-period calendar starts and exact closing dates", () => {
  const index = Array.from({length:48}, (_,i) => ({
    date:iso(Date.UTC(2021,i+1,0)), close:100+i, volume:1000+i,
  }));
  const series: Months = {sh000300:index};
  const listings: Record<string,{listingDate:string}> = {};
  for (const {symbol} of stocks) {
    series[symbol] = index;
    listings[symbol] = {listingDate:"2020-01-01"};
  }
  const [first,missing,newlyListed] = stocks.map(s => s.symbol);
  // No later quote may replace a missing target or a pre-listing observation.
  series[missing] = index.filter((_,i) => i!==35);
  listings[newlyListed] = {listingDate:"2022-10-01"};
  const years = longPanel(series,"year",listings);
  assert.equal(years.length,3);
  assert.equal(years[0][0].date,"2022-12-31");
  assert.equal(years[0][0].ref,"2023-01-01");
  assert.equal(years[0][0].target,"2023-12-31");
  assert.equal(years[0].find(r => r.symbol===first)!.up,true);
  near(years[0].find(r => r.symbol===first)!.move!,135/123-1);
  assert.equal(years[0].find(r => r.symbol===missing)!.up,null);
  assert.equal(years[0].find(r => r.symbol===missing)!.move,null);
  assert.ok(!years[0].some(r => r.symbol===newlyListed));
  assert.ok(years.at(-1)!.every(r => r.up===null));
  const months = longPanel(series,"month",listings);
  const january = months.find(g => g[0].date==="2024-01-31")!;
  assert.equal(january[0].ref,"2024-02-01");
  assert.equal(january[0].target,"2024-02-29");
  assert.equal(months.at(-1)![0].ref,"2025-01-01");
  assert.ok(months.at(-1)!.every(r => r.up===null));
  const truncated = Object.fromEntries(Object.entries(series).map(([id,prices]) =>
    [id,prices.filter(p => p.date <= "2024-01-31")]));
  const pending = longPanel(truncated,"month",listings).at(-1)!;
  assert.equal(pending[0].ref,"2024-02-01");
  assert.equal(pending[0].target,"2024-02-29");
  assert.ok(pending.every(r => r.up===null&&r.move===null));
});
