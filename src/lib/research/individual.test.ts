import assert from "node:assert/strict";
import { test } from "node:test";
import { sigmoid, type Calendar, type Period } from "./contest.ts";
import { fitIndividual, type FirstCall } from "./individual.ts";

type Row = Parameters<typeof fitIndividual>[0][number];
const near = (a: number, b: number) => assert.ok(Math.abs(a-b) < 1e-11, a+" vs "+b);
const total = (numbers: number[]) => numbers.reduce((sum,x) => sum+x,0);

// Synthetic, deliberately predictable sequences exercise eligibility and feedback.
function fixture(h: Period = 1) {
  const day = (i: number) => new Date(
    h === "year" ? Date.UTC(2000+i,0,1) :
    h === "month" ? Date.UTC(2000,i,1) : Date.UTC(2022,0,3+i+2*Math.floor(i/5)),
  ).toISOString().slice(0,10);
  const calendar: Calendar = {};
  const rows = Array.from({length: h==="year"?30:251}, (_,i): Row => {
    const target = day(i+(typeof h==="number"?h:1));
    const layers = [.4,.3,.1,.2,.3,.4,.5,.6,.7,0];
    calendar[target] = {
      companies: { A:layers, B:layers }, market:.2,
      hours:["巳时","午时","未时"].map((name,j)=>({
        name,pillar:"",score:[10,-30,40][j],minutes:[90,30,120][j],
      })),
    };
    return {symbol:"A",date:day(i),ref:target,target,scores:[.5,.5,.5],up:true};
  });
  const current = (i: number): Row => ({...rows[i],up:null});
  const run = (i: number, calls?: Map<string, FirstCall>) =>
    fitIndividual(rows.slice(0,i), [current(i)], h, calendar, calls);
  return {day,calendar,rows,current,run};
}

test("Ziwei, Bazi and Qimen receive separate signed updates only at maturity", () => {
  const {run,rows} = fixture(3);
  const before = run(2).snapshot.A;
  assert.equal(before.trained,0);
  assert.equal(before.through,null);
  for (const m of before.models.slice(3,6)) {
    assert.equal(m.p,.5);
    assert.equal(m.loss,null);
    assert.equal(m.status,"观察");
    assert.equal(m.weight,0);
  }
  const after = run(3).snapshot.A;
  assert.equal(after.trained,1);
  assert.equal(after.through,rows[0].target);
  const signals = [[1,.2,.4,.6,0],[1,.1,.3,.5,.7],[1,.1,-.3,.4,.07]];
  rows[0].up = false;
  const opposite = run(3).snapshot.A;
  for (const [j,x] of signals.entries()) {
    const m = after.models[j+3];
    x.forEach((v,k)=>{
      near(m.values[k],v);
      near(m.beta[k],.15 / Math.sqrt(3) * .5 * v);
      near(opposite.models[j+3].beta[k],-m.beta[k]);
    });
    near(m.p,sigmoid(total(x.map((v,k)=>v*m.beta[k]))));
    assert.equal(m.n,0);
  }
});

test("warm-up is frozen on issue, including overlapping three- and five-session calls", () => {
  for (const h of [1,3,5,"month","year"] as const) {
    const {day,run} = fixture(h);
    const warm = h==="year"?2:h==="month"?12:20;
    const delay = typeof h==="number"?h:1;
    const first = warm+delay-1;
    assert.equal(run(first+delay-1).log.length,0);
    const result = run(first+delay);
    assert.equal(result.log.length,1);
    assert.equal(result.log[0].date,day(first));
    assert.equal(result.log[0].target,day(first+delay));
    assert.deepEqual(result.log[0].probabilities,run(first).snapshot.A.models.map(m=>m.p));
    assert.ok(result.snapshot.A.models.every(m=>m.n===1 && m.hits===1 && m.status!=="暂停"));
  }
});

test("unresolved outcomes never affect earlier probabilities, weights or selection", () => {
  const {day,rows,run} = fixture(5);
  const at = 85;
  const before = run(at);
  const long = run(140);
  for (const row of rows) if (row.target>day(at)) row.up=false;
  const changed = run(140);
  assert.deepEqual(run(at),before);
  const issuedThrough = (result: typeof long) => result.log.filter(r=>r.date<=day(at)).map(r=>r.probabilities);
  assert.deepEqual(issuedThrough(changed),issuedThrough(long));
  assert.deepEqual(issuedThrough(long).at(-1),before.snapshot.A.models.map(m=>m.p));
  assert.notDeepEqual(changed.snapshot.A.models,long.snapshot.A.models);
});

test("a paused model keeps forecasting, scoring and learning, and can re-enter under the group cap", () => {
  const {run,rows} = fixture();
  assert.deepEqual(run(59).snapshot.A.models.slice(0,6).map(m=>m.weight),[.25,.35,.4,0,0,0]);
  const active = run(60).snapshot.A;
  for (let i=60;i<150;i++) rows[i].scores=[.99,.95,.2];
  const paused = run(150).snapshot.A;
  assert.equal(paused.models[2].status,"暂停");
  assert.equal(paused.models[2].weight,0);
  rows[150].up=false;
  const next = run(151);
  const resumed = run(240).snapshot.A;
  for (const i of [3,4,5]) {
    const m = paused.models[i], updated = next.snapshot.A.models[i];
    assert.equal(active.models[i].status,"参与");
    assert.equal(m.status,"暂停");
    assert.equal(m.weight,0);
    assert.equal(next.log.at(-1)!.probabilities[i],m.p);
    assert.equal(updated.n,m.n+1);
    assert.equal(updated.hits,m.hits);
    assert.equal(updated.bullish,m.bullish+1);
    assert.equal(updated.correct,m.correct);
    assert.equal(updated.recent,80);
    assert.equal(updated.recentHits,79);
    assert.notDeepEqual(m.beta,updated.beta);
    assert.ok(updated.p<m.p);
    assert.equal(resumed.models[i].status,"参与");
    assert.ok(resumed.models[i].weight>0);
  }
  for (const {models} of [active,paused,resumed]) {
    near(total(models.slice(0,6).map(m=>m.weight)),1);
    near(total(models.slice(3,6).map(m=>m.weight)),models===paused.models?0:.2);
    near(total(models.slice(0,6).map(m=>m.p*m.weight)),models[6].p);
  }
});

test("the stock-specific track and coefficients are independent within the pooled model", () => {
  const {rows,current,calendar} = fixture();
  const b = rows.slice(0,100).map(row=>({...row,symbol:"B",scores:[.01,.01,.01],up:false}));
  const a = rows.slice(0,100);
  const latest = [current(100),{...current(100),symbol:"B"}];
  const run = () => fitIndividual([...a,...b],latest,1,calendar).snapshot;
  const {A,B} = run();
  assert.deepEqual({A,B},fitIndividual([...b,...a],latest.slice().reverse(),1,calendar).snapshot);
  for (const i of [3,4,5]) {
    assert.ok(A.models[i].p>.5 && B.models[i].p<.5);
    assert.ok(A.models[i].weight>0 && B.models[i].weight===0);
    assert.equal(A.models[i].bullish,80);
    assert.equal(B.models[i].bullish,0);
  }
  a[99].up=null;
  const missing = run();
  assert.equal(missing.A.trained,99);
  assert.equal(missing.A.models[3].n,79);
  assert.equal(missing.A.through,a[98].target);
  assert.equal(missing.B.models[3].n,80);
});

test("replay uses the first issued scores and reference for feedback even with zero voting weight", () => {
  const {rows,calendar,run} = fixture();
  const r = rows[20];
  const first: FirstCall = {
    ref:rows[21].ref,
    models:[.25,.75,.5,.1,.8,.2,.25].map((p,i)=>({p,weight:Number(i===0)})),
  };
  const calls = new Map([[r.date+"/A",first]]);
  const untouched = structuredClone(first);
  calendar[first.ref].companies.A = Array(10).fill(0);
  const before = run(20).snapshot.A;
  const result = run(21,calls);
  assert.equal(result.snapshot.A.usedCalls,1);
  assert.deepEqual(result.log[0].probabilities,first.models.map(m=>m.p));
  assert.deepEqual(result.snapshot.A.models.map(m=>m.hits),[0,1,1,0,1,0,0]);
  const chart = result.snapshot.A.models[3];
  near(chart.loss!, .9**2);
  near(chart.beta[0],.985*before.models[3].beta[0]+.15*.9);
  near(chart.beta[1],.985*before.models[3].beta[1]);
  assert.deepEqual(first,untouched);
  assert.equal(run(22,calls).snapshot.A.usedCalls,1);
  r.up=null;
  assert.equal(run(21,calls).snapshot.A.usedCalls,0);
});

test("reject broken charts, duplicate issuers, known latest labels and invalid first calls", () => {
  const {current,rows,calendar,run} = fixture();
  assert.throws(()=>fitIndividual([rows[0],rows[0]],[current(1)],1,calendar));
  assert.throws(()=>fitIndividual([],[rows[0]],1,calendar));
  assert.throws(()=>run(1,new Map([[rows[0].date+"/A",{ref:rows[0].ref,models:[]}]])));
  assert.throws(()=>run(1,new Map([[rows[0].date+"/A",{ref:rows[0].ref,models:Array(7).fill({p:NaN,weight:0})}]])));
  calendar[rows[0].ref].hours.pop();
  assert.throws(()=>run(1));
  delete calendar[rows[1].ref].companies.A;
  assert.throws(()=>fitIndividual([],[current(1)],1,calendar));
});
