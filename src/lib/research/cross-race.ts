import {capitalRisk} from "./capital-risk.ts";
import {crossMetrics,orderedPicks,type PickRow} from "./cross-metrics.ts";
import type {CrossRow} from "./cross-features.ts";
import type {Horizon} from "./boost.ts";
import type {Bar} from "./types.ts";

type Fold={h:Horizon;from:string;to:string;through:string;n:number;dates:number;calibration:number};
type Worker={h:Horizon;folds:Fold[];scores:(number[]|null)[]};
type First={ref:string;probs:number[];weights:number[];selected:boolean;original:number;momentum:number;
  target?:string;excess?:number};
type Calls=Map<string,First>;
type Metrics=ReturnType<typeof crossMetrics>;
type Close={date:string;nav:number};
const idx=[0,1,2,3,4,5];
const avg=(xs:number[])=>xs.length?xs.reduce((t,x)=>t+x,0)/xs.length:0;
const finite=(x:number)=>Number.isFinite(x)&&x>=0&&x<=1;
const valid=(v:number[],n:number)=>Array.isArray(v)&&v.length===n&&Array.from(v).every(finite);
const clamp=(x:number,cap=1)=>Math.max(-cap,Math.min(cap,x));
const key=(r:{date:string;symbol:string})=>r.date+"/"+r.symbol;
const order=(rows:PickRow[],i:number)=>({date:rows[0].date,symbols:orderedPicks(rows,i).slice(0,10).map(r=>r.symbol)});
const weightSum=(p:number[],w:number[])=>w.reduce((v,x,i)=>v+x*p[i],0);
const compact=(m:Metrics)=>({n:m.n,dates:m.dates,baseRate:m.baseRate,models:m.models});

function riskWindow(points:Close[],from:string,cut:string) {
  let peak=1,initial=1,nav=1,drawdown=0;
  for(const p of points){
    if(p.date>cut)break;
    if(p.date<=from){nav=peak=initial=p.nav;continue;}
    nav=p.nav;peak=Math.max(peak,nav);
    drawdown=Math.max(drawdown,1-nav/peak);
  }
  return {net:nav/initial-1,drawdown};
}

type Feedback={date:string;stats:Metrics;live:boolean};
// The adaptive rule is fixed before the walk-forward pass. Returns/drawdowns
// are only read from precomputed *prefix* NAV through the decision close.
export function allocation(history:Feedback[],paths:Close[][],cut:string) {
  const window=history.filter(day=>day.date<=cut).slice(-120),from=window[0]?.date??cut;
  const liveDays=window.filter(d=>d.live).length;
  const diagnostics=idx.map(i=>{
    const active=window.filter(d=>d.stats.models[i].topN>0);
    const ic=avg(active.flatMap(d=>d.stats.models[i].ic??[]));
    const edge=avg(active.map(d=>d.stats.models[i].topRate!-d.stats.baseRate!));
    const brier=avg(active.map(d=>d.stats.models[i].brier!));
    const {net,drawdown}=riskWindow(paths[i],from,cut);
    const evidence=active.length/(60+active.length);
    const score=evidence*(4*clamp(ic,.2)+3*clamp(edge,.2)-40*clamp(brier-.25,.03)
      +clamp(net,.4)-clamp(drawdown,.4));
    return {ic,edge,brier:active.length?brier:null,net,drawdown,score,days:active.length};
  });
  const penalties=idx.map(i=>idx.map(j=>{
    if(i===j)return 0;
    const k=Math.min(i,j),l=Math.max(i,j);
    const correlations=window.flatMap(d=>d.stats.pairs.find(p=>p.i===k&&p.j===l)?.corr??[]);
    return correlations.length>=20?Math.max(0,(avg(correlations)-.65)/.35):0;
  }));
  const best=Math.max(...diagnostics.map(d=>d.score));
  const discounts=diagnostics.map((d,i)=>penalties[i].reduce((s,v,j)=>s+(diagnostics[j].score>=d.score?v:0),0));
  const raw=diagnostics.map((d,i)=>{
    const pause=window.length>=40&&(d.days<10||d.score<best-.55);
    return pause?0:Math.exp(3*(d.score-best))/(1+discounts[i]);
  });
  const total=raw.reduce((s,v)=>s+v,0);
  const weights=raw.map(v=>total?v/total:1/6);
  return {weights,liveDays,observations:window.length,
    diagnostics:diagnostics.map((d,i)=>({...d,correlationPenalty:discounts[i]}))};
}

function buildRows(data:CrossRow[][],tree:Worker,original:Map<string,number>,calls:Calls,keepPending:boolean){
  const latest=data.at(-1)?.[0]?.date;
  const {folds,scores,h}=tree;
  if(!latest||!folds.length||folds.at(-1)!.from!==latest||folds.at(-1)!.to!==latest||
    folds.some((f,i)=>f.h!==h||f.through>f.from||f.from>f.to||f.dates<120||f.n<f.dates||
    (i>0&&folds[i-1].to>=f.from)))throw Error("横截面训练日期错位");
  const groups:PickRow[][]=[];
  const frozenDates=new Map<string,PickRow[]>();
  for(const [id,c] of calls){
    const [date,symbol]=id.split("/");
    if(!frozenDates.has(date))frozenDates.set(date,[]);
    frozenDates.get(date)!.push({date,symbol,probs:c.probs.slice(),original:c.original,momentum:c.momentum,
      target:c.target??c.ref,excess:c.excess??null});
  }
  let offset=0,last="",due="";
  for(const batch of data){
    const {date,target}=batch[0];
    if(date<=last||target<=due||target<=date||batch.some(r=>r.date!==date||r.target!==target))
      throw Error("横截面日期不齐");
    last=date;due=target;
    const fold=folds.find(f=>f.from<=date&&date<=f.to);
    const rows:PickRow[]=[];
    for(const r of batch){
      const model=scores[offset++];
      if(date<folds[0].from&&model===null)continue;
      if(!fold||!model||!valid(model,6))throw Error("横截面输出错位 "+key(r));
      // Unsettled intermediate dates have no B1 replay yet.
      if(target>latest&&date!==latest&&!keepPending)continue;
      if(frozenDates.has(date))continue;
      // C3 uses only the six independent scores and C1 weights. The B1
      // diagnostic is unavailable on open dates and is never traded by C3.
      const base=keepPending ? .5 : original.get(key(r));
      if(base===undefined||!finite(base))throw Error("缺少同期原竞赛对照 "+key(r));
      const excess=r.excess;
      if(target>latest&&excess!==null)throw Error("横截面未到期结果提前可见");
      rows.push({date,target,symbol:r.symbol,probs:[...model,.5],excess,momentum:r.momentum,original:base});
    }
    // Keep the entire original universe together. Never promote a newcomer
    // or delete a suspended member after an issue has been frozen.
    const locked=frozenDates.get(date);
    if(locked&&fold&&(keepPending||target<=latest||date===latest)){
      for(const row of locked){
        if(row.excess!==null&&(row.target!==target||target>latest))throw Error("已结算的横截面目标错位");
        rows.push({...row,target});
      }
    }
    if(rows.length)groups.push(rows);
  }
  if(offset!==scores.length||groups.length<2||groups.at(-1)?.[0].date!==latest)throw Error("横截面预热不足");
  return groups;
}

function perStock(days:PickRow[][]){
  const symbols=new Map<string,{n:number;hits:number;wins:number;picks:number;won:number}>();
  for(const rows of days){
    const top=new Set(orderedPicks(rows,6).slice(0,10));
    for(const row of rows){
      if(row.excess===null)continue;
      const record=symbols.get(row.symbol)??{n:0,hits:0,wins:0,picks:0,won:0};
      const win=row.excess>0;
      record.n++;
      record.hits+=Number((row.probs[6]>=.5)===win);
      record.wins+=Number(win);
      if(top.has(row)){record.picks++;record.won+=Number(win);}
      symbols.set(row.symbol,record);
    }
  }
  return symbols;
}

export function crossLive(calls:Calls,asOf:string){
  const byDate=new Map<string,PickRow[]>();
  const settled=new Map<string,string>();
  for(const [id,c] of calls)if(c.target)settled.set(id.split("/")[0],c.target);
  let issued=0;
  for(const [id,c] of calls){
    const [date,symbol]=id.split("/");
    if(date>asOf)continue;
    issued++;
    const target=settled.get(date);
    if(!target||target>asOf)continue;
    if(!byDate.has(date))byDate.set(date,[]);
    byDate.get(date)!.push({date,symbol,target,excess:c.excess??null,original:c.original,momentum:c.momentum,probs:c.probs});
  }
  const groups=[...byDate.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([,rows])=>rows);
  return {...compact(crossMetrics(groups)),issued,bySymbol:Object.fromEntries(perStock(groups))};
}

export function crossReplay(data:CrossRow[][],tree:Worker,original:Map<string,number>,calls:Calls,bars:Map<string,Bar[]>,keepPending=false) {
  const groups=buildRows(data,tree,original,calls,keepPending),latest=groups.at(-1)!;
  const {h}=tree;
  const history=groups.slice(0,-1);
  const paths=idx.map(i=>{
    const path:Close[]=[];
    capitalRisk(history.map(rows=>order(rows,i)),bars,h,15,(date,nav)=>path.push({date,nav}));
    return path;
  });
  const feedback:Feedback[]=[],queue:Feedback[]=[];
  const used:number[][]=[];
  let current:ReturnType<typeof allocation>|undefined;
  for(const rows of groups){
    const at=rows[0].date;
    while(queue.length&&queue[0].date<=at)feedback.push(queue.shift()!);
    const fit=allocation(feedback,paths,at);
    const frozen=rows.map(r=>calls.get(key(r))).find(Boolean);
    const weights=frozen?.weights??fit.weights;
    if(!valid(weights,6)||Math.abs(weights.reduce((x,y)=>x+y,0)-1)>1e-6)throw Error("横截面权重无效");
    for(const row of rows)if(!calls.has(key(row)))row.probs[6]=weightSum(row.probs,weights);
    if(rows===latest){
      current={...fit,weights};
      break;
    }
    used.push(weights);
    const stats=crossMetrics([rows]);
    if(stats.n)queue.push({date:rows[0].target,stats,live:!!frozen});
  }
  if(!current||queue.length)throw Error("横截面验证期未对齐");
  return {groups,used,current};
}

export function crossRace(data:CrossRow[][],tree:Worker,original:Map<string,number>,calls:Calls,bars:Map<string,Bar[]>) {
  const {groups,used,current}=crossReplay(data,tree,original,calls,bars);
  const history=groups.slice(0,-1),latest=groups.at(-1)!;
  const {date,target:ref}=latest[0],{h}=tree;
  const own=perStock(history);
  const ranks=Array.from({length:9},(_,i)=>new Map(orderedPicks(latest,i).map((r,j)=>[r.symbol,j+1])));
  const signals=latest.map(({symbol,probs,momentum,original})=>({
    symbol,probs,momentum,original,ranks:ranks.map(r=>r.get(symbol)??null),stats:own.get(symbol)??null,
    selected:(ranks[6].get(symbol)??Infinity)<=10,
  }));
  const risk=[15,30].map(cost=>({cost,models:Array.from({length:9},(_,i)=>
    capitalRisk(history.map(rows=>order(rows,i)),bars,h,cost))}));
  const all=crossMetrics(history);
  // Remove one block at a time, holding every other contemporaneous weight
  // fixed except for renormalization. Never search on the held out labels.
  const omitted=idx.map(i=>{
    const drop=history.map((rows,j)=>{
      const w=used[j];
      const remaining=1-w[i];
      return rows.map(r=>{
        const sum=w.reduce((s,v,j)=>i===j?s:s+v*r.probs[j],0);
        return {...r,probs:[...r.probs.slice(0,6),remaining<1e-9?.5:Math.max(0,Math.min(1,sum/remaining))]};
      });
    });
    const m=crossMetrics(drop).models[6];
    return {topRate:m.topRate,topN:m.topN,topMean:m.topMean};
  });
  return {date,ref,h,...current,signals,all,omitted,risk,recent:compact(crossMetrics(history.slice(-60))),
    first:history[0][0].date,through:tree.folds.at(-1)!.through,trainingN:tree.folds.at(-1)!.n,
    feedback:history.flat().filter(r=>r.excess!==null&&calls.has(key(r))).length};
}

export type CrossPeriod=ReturnType<typeof crossRace>&{actual?:ReturnType<typeof crossLive>};
export type CrossSnapshot={version:"C1";asOf:string;periods:CrossPeriod[];
  origins:{intel:{kind:string;n:number;observed:number;latest:string;dates:number}[];capital:number;observed:number;flowStart:string}};
