import { test } from "node:test";
import assert from "node:assert/strict";
import type { Calendar } from "./contest.ts";
import { trainShichen, type MinutePanel } from "./shichen.ts";

const index = "sh000300", ticker = "sh600519", peer = "sz300750";
const date = (i: number) => new Date(Date.UTC(2026, 10, 2 + i + 2 * Math.floor(i / 5))).toISOString().slice(0, 10);
function fixture(n = 12) {
  const calendar: Calendar = {}, data: MinutePanel = { asOf: date(n - 1), series: {} };
  for (let i = 0; i <= n; i++) {
    calendar[date(i)] = {
      market: .2, companies: { [ticker]: [.3,.6], [peer]: [.7,-.1] },
      hours: [
        {name:"巳时",pillar:"己巳",minutes:90,score:25},
        {name:"午时",pillar:"庚午",minutes:30,score:15},
        {name:"未时",pillar:"辛未",minutes:120,score:-10},
      ],
    };
  }
  for (const symbol of [index, ticker, peer]) {
    const days = Array.from({length:n}, (_, i) => {
      const prices = Array<number>(49).fill(100);
      // First segment rises, second is flat, and the last falls from its
      // afternoon open despite ending higher than the pre-lunch close.
      prices[18] = prices[24] = 101;
      prices[48] = 102;
      return {date:date(i),prices,afternoonOpen:103};
    });
    data.series[symbol] = { source:"fixture", days };
  }
  const run = (at = n - 1) => trainShichen(data, calendar, date(at), date(at + 1));
  return { calendar, data, run };
}

test("all three sessions use exact boundary prices, including the afternoon open", () => {
  const {run} = fixture();
  const slots = run()[ticker];
  assert.deepEqual(slots.map(s => s.name), ["巳时","午时","未时"]);
  assert.deepEqual(slots.map(s => s.score), [25,15,-10]);
  assert.deepEqual(slots.map(s => s.p! >= .5), [true,false,false]);
  assert.deepEqual(slots.map(s => [s.n,s.hits]), [[7,7],[7,7],[7,7]]);
  assert.ok(slots.every(s => s.through === date(11)));
  assert.ok(run(3)[ticker].every(s => s.p === null && s.n === 0));
  assert.ok(run(4)[index].every(s => s.p !== null && s.n === 0));
});

test("a prefix reproduces every issued direction before its target is revealed", () => {
  const {data, run} = fixture(20);
  for (const {prices,afternoonOpen} of data.series[ticker].days) {
    const i = data.series[ticker].days.findIndex(r => r.prices === prices);
    prices[18] = 99 + i % 3;
    prices[24] = 99 + (i + 1) % 3;
    prices[48] = afternoonOpen! + i % 2;
  }
  const hits = [0,0,0];
  for (let i = 5; i < 20; i++) {
    const slots = run(i-1)[ticker];
    const {prices,afternoonOpen} = data.series[ticker].days[i];
    const actual = [prices[18] > prices[0], prices[24] > prices[18], prices[48] > afternoonOpen!];
    for (let k = 0; k < 3; k++) hits[k] += Number((slots[k].p! >= .5) === actual[k]);
  }
  assert.deepEqual(run()[ticker].map(s => s.hits), hits);
  const at = run(9);
  for (const series of Object.values(data.series)) {
    for (const d of series.days.slice(10)) d.prices.fill(999);
  }
  assert.deepEqual(run(9), at);
  data.asOf = date(9);
  assert.deepEqual(run(9), at);
  assert.ok(run()[ticker].every(s => s.p === null && s.through === date(9)));
});

test("prior intraday movement, realized variation and reference chart all affect the fitted probabilities", () => {
  const {calendar, data, run} = fixture();
  const before = run(), target = calendar[date(12)];
  target.hours[0].score = -25;
  const changed = run();
  assert.notEqual(changed[index][0].p, before[index][0].p);
  assert.deepEqual(changed[index].slice(1), before[index].slice(1));
  target.hours[0].score = 25;
  target.companies[ticker][0] *= -1;
  assert.notEqual(run()[ticker][0].p, before[ticker][0].p);
  target.companies[ticker][0] *= -1;
  target.companies[ticker][1] *= -1;
  assert.notEqual(run()[ticker][0].p, before[ticker][0].p);
  target.companies[ticker][1] *= -1;
  // Keep the label and endpoints fixed, changing only a previous 5-minute price.
  data.series[ticker].days.at(-1)!.prices[12] = 102;
  const varied = run();
  assert.notEqual(varied[ticker][0].p, before[ticker][0].p);
  assert.deepEqual(varied[index], before[index]);
  assert.deepEqual(varied[ticker].slice(1), before[ticker].slice(1));
  assert.equal(varied[ticker][0].hits, before[ticker][0].hits);
});

test("pool updates wait for all companies and the market learner is independent", () => {
  const {data, run} = fixture();
  const before = run();
  data.series = Object.fromEntries(Object.entries(data.series).reverse());
  assert.deepEqual(run(), before);
  for (const d of data.series[peer].days) d.prices[18] = 99;
  const after = run();
  assert.deepEqual(after[index], before[index]);
  assert.notEqual(after[ticker][0].p, before[ticker][0].p);
});

test("hour effects are conditional on valid company layers, including the market composite",()=>{
  const {calendar,run}=fixture();
  const target=calendar[date(12)];
  target.companies[ticker]=[0,0,-1,-1,.7,-.1,-1,-1,-1,-1];
  target.companies[peer]=[0,0,1,1,-.7,.1,1,1,1,1];
  for(const score of [-100,100]){
    target.hours[0].score=score;
    const r=run();
    const b=r[ticker][0].combined!,p=r[peer][0].combined!;
    assert.ok([ticker,peer,index].every(s=>r[s][0].score===score));
    assert.ok(b>0&&p<0);
    assert.ok(score<0 ? b<=.08&&p<-.15 : p>=-.08&&b>.15);
    assert.equal(r[index][0].combined,(b+p)/2);
  }
  // Same composite via two different internal / external combinations.
  // Neither the stock nor index model may additionally use the raw hour.
  target.companies={[ticker]:[.5,.5]};
  target.hours[0].score=0;
  const base=run();
  target.companies[ticker]=[0,0];
  target.hours[0].score=100;
  const swing=run();
  for(const key of [index,ticker]){
    assert.equal(base[key][0].p,swing[key][0].p);
    assert.equal(base[key][0].combined,swing[key][0].combined);
  }
  target.companies={[ticker]:[NaN,NaN]};
  const missing=run();
  assert.ok([index,ticker,peer].every(key=>missing[key].every(s=>s.p===null&&s.combined===null)));
});

test("suspensions, malformed candles, missing chart inputs and stale records cannot create calls", () => {
  for (const issue of ["hole","nan","missing","duplicate","short"]) {
    const {data,run} = fixture();
    const days = data.series[ticker].days;
    if (issue === "hole") delete days[7].prices[10];
    if (issue === "nan") days[7].prices[3] = NaN;
    if (issue === "missing") days.splice(7,1);
    if (issue === "duplicate") days.push(days[7]);
    if (issue === "short") days[7].prices.pop();
    // The invalid session and the session without a valid lag are excluded.
    assert.ok(run()[ticker].every(s => s.n === 5 && s.through === date(11)));
    assert.ok(run()[peer].every(s => s.n === 7));
  }
  const {data,calendar,run} = fixture();
  delete data.series[ticker].days.at(-1)!.afternoonOpen;
  const slots = run()[ticker];
  assert.equal(slots[2].p, null);
  assert.equal(slots[2].n, 6);
  assert.equal(slots[2].through, date(10));
  assert.ok(slots.slice(0,2).every(s => s.p !== null && s.n === 7));
  delete calendar[date(12)].companies[peer];
  assert.ok(run()[peer].every(s => s.p === null && s.n === 7));
  calendar[date(12)].hours[0].score = Infinity;
  assert.deepEqual(run(), {});
});

test("reject invalid references, discard orphan days, and never train without an index", () => {
  const {calendar,data,run} = fixture();
  assert.throws(() => trainShichen(data,calendar,date(9),date(9)));
  assert.throws(() => trainShichen(data,calendar,date(7),"2026-11-14"));
  const expected = run();
  // A weekend row and a pre-index observation cannot become training data.
  const days = data.series[ticker].days;
  days.push({...days[0],date:"2026-11-07"},{...days[0],date:"2026-10-30"});
  assert.deepEqual(run(), expected);
  delete data.series[index];
  assert.deepEqual(run(), {});
});
