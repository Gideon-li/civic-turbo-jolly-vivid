import test from "node:test";
import assert from "node:assert/strict";
import type { Calendar, Scored } from "./contest.ts";
import { fitIndividual, fitIntercept } from "./individual.ts";
import { chartDifference, differences, stockDifferences } from "./model-difference.ts";

const close = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-12);

test("identical accuracies can hide distinct votes and distinct probabilities", () => {
  const output = differences(["old", "new", "twin"], [
    {date:"a", symbol:"x", up:true, probs:[.49,.5,.49]},
    {date:"a", symbol:"y", up:false, probs:[.3,.6,.3]},
    {date:"b", symbol:"x", up:true, probs:[.8,.8,.8]},
    {date:"b", symbol:"y", up:false, probs:[.4,.1,.4]},
    {date:"c", symbol:"x", up:null, probs:[.9,.4,.9]},
  ]);
  assert.equal(output.n, 4);
  assert.equal(output.dates, 2);
  assert.equal(output.baseRate, .5);
  const [a,b,c] = output.models;
  assert.deepEqual(a,c);
  assert.equal(a.accuracy,b.accuracy);
  close(a.brier, (.51**2+.3**2+.2**2+.4**2)/4);
  assert.equal(b.upRate,.75);
  assert.equal(a.upRate,.25);
  assert.equal(output.pairs.length,3);
  const [first,twin] = output.pairs;
  assert.equal(first.flips,2);
  assert.equal(first.fixes,1);
  assert.equal(first.breaks,1);
  assert.equal(first.same,1);
  close(first.gap,.61/4);
  assert.deepEqual(twin,{i:0,j:2,flips:0,fixes:0,breaks:0,gap:0,same:4,top10Overlap:null});
});

test("a later model fixes the earlier one and the pair direction never reverses", () => {
  const r = differences(["a","b"], [
    {date:"a",symbol:"x",up:false,probs:[.5,0]},
    {date:"b",symbol:"x",up:true,probs:[.2,1]},
  ]);
  assert.equal(r.pairs[0].fixes,2);
  assert.equal(r.pairs[0].breaks,0);
  assert.equal(r.models[1].accuracy,1);
  assert.equal(r.models[0].accuracy,0);
});

test("top ten preserves unverified picks, excludes short days and uses stable symbol ties", () => {
  const day = Array.from({length:11},(_,i)=>({
    date:"a", symbol:String(i).padStart(2,"0"), up:i===0 ? null : false,
    probs:[.5,i===0 ? .1 : .6],
  })).reverse();
  const same = day.slice(0,10).map(row => ({...row,date:"b"}));
  const short = day.slice(0,9).map(row => ({...row,date:"c"}));
  const r = differences(["a","b"],[...day,...same,...short]);
  assert.equal(r.n,29);
  assert.equal(r.pairs[0].top10Overlap,.95);
  assert.equal(differences(["a","b"],short).pairs[0].top10Overlap,null);
});

test("invalid vectors and duplicate observations cannot enter paired statistics", () => {
  const one = {date:"a",symbol:"b",up:false,probs:[.2,.5]};
  const rows = (probs:number[]) => differences(["a","b"],[{...one,probs}]);
  for (const probs of [[.2], [.2,NaN], new Array<number>(2), [1.1,1], [0,-.1]]) assert.throws(()=>rows(probs));
  assert.throws(()=>differences(["a","b"],[one,one]));
  const empty = differences(["a","b"],[{...one,up:null}]);
  assert.equal(empty.baseRate,null);
  assert.equal(empty.pairs[0].gap,null);
  assert.deepEqual(empty.models[0],{accuracy:null,upRate:null,brier:null});
});

function fixture() {
  const calendar: Calendar = {};
  const day = (i:number) => new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10);
  const history = Array.from({length:39},(_,i)=>["x","y"].map((symbol):Scored=>{
    const ref=day(i+3), values=[.1,.3,.1,.2,.2,.3,.3,.4,.4,.5];
    calendar[ref]={market:.2,companies:{x:values,y:values},
      hours:["巳时","午时","未时"].map(name=>({name,pillar:"",minutes:1,score:20}))};
    return {date:day(i),ref,target:ref,t:i,symbol,up:i===38 ? null : symbol==="x",
      board:"沪市主板",regime:"偏强",x:[],baseline:.5,mix:[],factors:[],scores:[.2,.3,.4,.5,.6,.7,.8]};
  })).flat();
  const latest = history.splice(-2);
  const chart = fitIndividual(history,latest,3,calendar);
  const control = fitIntercept(history,latest,3);
  return {history,latest,chart,control};
}

test("chart comparison matches stock, issue and maturity after separate R1 warm-up", () => {
  const {history,chart,control} = fixture();
  const r = chartDifference(history,chart.log.slice().reverse(),control.log);
  assert.equal(r.n,chart.log.length);
  assert.ok(r.n > 0 && r.n < history.length);
  assert.equal(r.models.length,12);
  assert.equal(r.labels[11],"仅历史涨跌");
  assert.equal(r.pairs.length,66);
  assert.ok(r.pairs.every(p=>p.fixes+p.breaks===p.flips));
  for (const p of r.pairs) close((p.fixes-p.breaks)/r.n,r.models[p.j].accuracy!-r.models[p.i].accuracy!);
  const byStock = stockDifferences(history,chart.log,control.log);
  assert.equal(byStock.x.n+byStock.y.n,r.n);
  assert.equal(byStock.x.baseRate,1);
  assert.equal(byStock.y.baseRate,0);
  assert.ok(byStock.x.pairs.every(p=>p.top10Overlap===null));
  assert.equal(chartDifference(history,chart.log).models.length,11);
  const [row,...others]=chart.log;
  for (const patch of [{symbol:"z"}, {up:!row.up}, {target:"wrong"}])
    assert.throws(()=>chartDifference(history,[{...row,...patch},...others]));
  assert.throws(()=>chartDifference(history,[...chart.log,row]));
  assert.throws(()=>chartDifference([...history,history[0]],chart.log));
  assert.throws(()=>chartDifference(history,chart.log,[]));
  assert.throws(()=>chartDifference(history,chart.log,chart.log));
});

test("the historical-direction control learns only resolved labels, not technical probabilities", () => {
  const {history,latest,control}=fixture();
  const copy=history.map(row=>({...row,scores:Array(7).fill(.8),up:row.target>latest[0].date ? false : row.up}));
  const other=fitIntercept(copy,latest,3);
  assert.deepEqual(control.log.map(r=>r.probabilities[3]),other.log.map(r=>r.probabilities[3]));
  assert.ok(control.snapshot.x.models[3].p>.5);
  assert.ok(control.snapshot.y.models[3].p<.5);
  assert.ok(control.log.every(r=>r.probabilities[3]===r.probabilities[4]&&r.probabilities[3]===r.probabilities[5]));
});
