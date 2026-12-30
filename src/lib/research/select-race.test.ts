import test from "node:test";
import assert from "node:assert/strict";
import {regimeFit,screen,selectLive,selectRace,type SelectBatch} from "./select-race.ts";
import {CALIBRATION_UNIVERSE} from "./calibration-universe.ts";
import {allocation} from "./cross-race.ts";
import type {MarketState} from "./regime-state.ts";

const date=(i:number)=>new Date(Date.UTC(2026,0,2+i)).toISOString().slice(0,10);
const weights=[1,0,0,0,0,0];
const trials=(i:number)=>({key:"bull" as const,target:date(i),skills:[-1,1,.1,.1,null,.2],
  trials:[.5,.52,.54,.56].map((_,j)=>({n:3,wins:j===1?3:2,returns:.03,advantage:.2}))});
const past=Array.from({length:12},(_,i)=>trials(i));

test("C2 only uses matured dates, shrinks unseen regimes and limits the window to 180 dates",()=>{
  const future=trials(12);
  const fit=regimeFit(past,"bull",weights,date(11));
  assert.deepEqual(regimeFit([...past,future],"bull",weights,date(11)),fit);
  assert.equal(fit.threshold,.52);
  assert.ok(fit.weights[1]>fit.weights[2]&&fit.weights[4]===0);
  assert.ok(Math.abs(fit.weights.reduce((s,v)=>s+v,0)-1)<1e-10);
  assert.equal(fit.share,12/52);
  assert.deepEqual(regimeFit(past,"bear",weights,date(12)).weights,weights);
  assert.equal(regimeFit(Array.from({length:205},(_,i)=>trials(i)),"bull",weights,date(201)).dates,180);
});

test("C2 abstains on insufficient support, missing controls, no lift or negative excess",()=>{
  assert.equal(regimeFit(past,"bull",weights,date(10)).threshold,null);
  for(const adverse of [{advantage:0},{advantage:null},{n:2,wins:2},{returns:-.02},{wins:1}]){
    const history=past.map(d=>({...d,trials:d.trials.map(t=>({...t,...adverse}))}));
    assert.equal(regimeFit(history,"bull",weights,date(11)).threshold,null);
  }
});

const sectors=[...new Set(CALIBRATION_UNIVERSE.map(r=>r.industry))].slice(0,6);
const stocks=sectors.flatMap(k=>CALIBRATION_UNIVERSE.filter(r=>r.industry===k).slice(0,3));
const rows=(i:number)=>stocks.map(({symbol},j)=>{
  const p=[.65,.47,.41][j%3];
  return {symbol,date:date(i),target:date(i+3),probs:[p,p,p,.35,.6,.4,1-p],
    excess:j%3===0?.02:-.02,original:.5,momentum:0};
});

test("C2 votes are within-model midranks, with no votes from flat models or labels",()=>{
  const records=rows(0);
  const result=screen(records,weights,.54);
  const picks=result.filter(s=>s.selected);
  assert.equal(picks.length,5);
  assert.equal(new Set(picks.map(r=>r.industry)).size,5);
  assert.ok(picks.every(s=>s.votes===3&&s.edge>0&&s.regimeRank!==null));
  assert.ok(result.some(s=>s.reason==="未进前五"));
  assert.ok(screen(records,weights,null).every(r=>!r.selected));
  assert.deepEqual(screen(records.map(r=>({...r,excess:-r.excess})),weights,.54).map(r=>r.selected),
    result.map(r=>r.selected));
  assert.throws(()=>screen(records,weights.map(()=>0),.5),/权重/);
  assert.throws(()=>screen(records,weights,.51),/门槛/);
  assert.throws(()=>screen(records,weights,.5,new Map()),/行业/);
});

test("C2 walk-forward starts only after 12 complete settlement dates and preserves prior calls",()=>{
  const groups=[...Array.from({length:16},(_,i)=>rows(i)),rows(18).map(s=>({...s,excess:null}))];
  const states=new Map<string,MarketState>(groups.map(g=>[g[0].date,{key:"bull",trend:"偏强",
    month:.05,breadth:.7,policies:0,policyThreshold:2,rotation:0,leaders:[]}]));
  const bars=new Map(["sh000300",...stocks.map(s=>s.symbol)].map(symbol=>[symbol,
    Array.from({length:19},(_,i)=>({date:date(i),open:100,high:102,low:99,close:101,volume:100}))]));
  const current={...allocation([],weights.map(()=>[]),date(18)),weights};
  const input={groups,current,used:groups.slice(0,-1).map(()=>weights)};
  const run=(calls=new Map<string,SelectBatch>())=>selectRace(input,states,calls,3,bars);
  const result=run();
  assert.equal(result.all.dates,16);
  assert.equal(result.all.active,2);
  assert.equal(result.all.models[0].n,10);
  assert.equal(result.all.models[0].rate,1);
  assert.equal(result.all.models[1].rate,0);
  assert.equal(result.all.shadow[0].n,80);
  const locked:SelectBatch={date:date(14),ref:date(17),target:date(17),h:3,key:"bear",threshold:null,
    signals:screen(rows(14),weights,null),weights,recordedAt:date(14)+"T10:00:00Z"};
  const calls=new Map([[locked.date,locked]]);
  const revised=run(calls);
  assert.equal(revised.all.active,1);
  assert.equal(revised.groups.find(g=>g.key==="bear")?.dates,1);
  assert.equal(selectLive(calls,date(16)).settled.dates,0);
  assert.equal(selectLive(calls,date(16)).latest[0].target,null);
  assert.equal(selectLive(calls,date(17)).settled.dates,1);
  assert.equal(selectLive(calls,date(17)).settled.models[0].rate,null);
  locked.target=date(19);
  assert.throws(()=>run(calls),/日期/);
  states.clear();
  assert.throws(()=>run(),/行情/);
});
