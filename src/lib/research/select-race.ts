import {capitalRisk} from "./capital-risk.ts";
import {crossMetrics,ranks as midranks,type PickRow} from "./cross-metrics.ts";
import {neutralize,selectDiversified} from "./select-sector.ts";
import {poolMetrics,poolOrders,type PoolRow} from "./select-metrics.ts";
import {regimeNames,type MarketState,type RegimeKey} from "./regime-state.ts";
import {CALIBRATION_UNIVERSE} from "./calibration-universe.ts";
import type {crossReplay} from "./cross-race.ts";
import type {Horizon} from "./boost.ts";
import type {Bar} from "./types.ts";

const keys=Object.keys(regimeNames) as RegimeKey[];
const sectors=new Map(CALIBRATION_UNIVERSE.map(s=>[s.symbol,s.industry]));
const gates=[.50,.52,.54,.56];
const models=[0,1,2,3,4,5];
const sum=(v:number[])=>v.reduce((s,x)=>s+x,0);
const mean=(v:number[])=>v.length?sum(v)/v.length:0;
type Signal=PoolRow&{probs:number[];base:number;p:number;edge:number;peers:number;peerRank:number;
  peerMean:number|null;votes:number;reason:string};
type Day={date:string;target:string;key:RegimeKey;rows:Signal[]};
export type SelectBatch={date:string;ref:string;target?:string;h:Horizon;key:RegimeKey;weights:number[];
  threshold:number|null;signals:Signal[];recordedAt:string};
type Prior=Map<string,SelectBatch>;
type Trial={n:number;wins:number;returns:number;advantage:number|null};
type Evidence={key:RegimeKey;target:string;trials:Trial[];skills:(number|null)[]};

function ranks(rows:{symbol:string}[],scores:number[]){
  if(scores.some(x=>!Number.isFinite(x)||x<0||x>1))throw Error("精选概率错误");
  if(scores.every(x=>x===scores[0]))return new Map<string,number>();
  return new Map(rows.map((r,i)=>({symbol:r.symbol,p:scores[i]}))
    .sort((a,b)=>b.p-a.p||a.symbol.localeCompare(b.symbol)).map((r,i)=>[r.symbol,i+1]));
}

// A candidate gets one vote per resolved day, irrespective of pool size.
// Sparse regimes shrink towards C1. A paused model may earn its way back.
export function regimeFit(history:Evidence[],key:RegimeKey,base:number[],cut:string){
  const days=history.filter(d=>d.target<=cut).slice(-180);
  const same=days.filter(day=>day.key===key);
  const candidates=models.map(i=>{
    const values=same.flatMap(d=>d.skills[i]??[]);
    return {days:values.length,score:values.length?mean(values):null};
  });
  const local=candidates.map(c=>c.score===null?0:Math.exp(4*c.score*c.days/(c.days+20)));
  const total=sum(local);
  const share=total?same.length/(same.length+40):0;
  const weights=base.map((w,i)=>w*(1-share)+share*local[i]/(total||1));
  const options=gates.map((gate,j)=>{
    const valid=days.filter(d=>d.trials[j].n>0);
    const active=valid.filter(d=>d.key===key);
    const samples=sum(valid.map(d=>d.trials[j].n));
    const wins=sum(valid.map(d=>d.trials[j].wins));
    const dayRate=(d:Evidence)=>d.trials[j].wins/d.trials[j].n;
    const global=(sum(valid.map(dayRate))+10)/(valid.length+20);
    const estimate=(sum(active.map(dayRate))+20*global)/(active.length+20);
    const advantage=valid.flatMap(d=>d.trials[j].advantage??[]);
    const lift=advantage.length?mean(advantage):null;
    const excess=valid.length?mean(valid.map(d=>d.trials[j].returns/d.trials[j].n)):null;
    // Gates are evaluated even on dates when the live policy abstains.
    const passed=valid.length>=12&&samples>=35&&advantage.length>=12&&estimate>=.52&&
      lift!==null&&lift>0&&excess!==null&&excess>0;
    return {gate,days:valid.length,same:active.length,samples,wins,estimate,lift,excess,passed};
  });
  const winner=options.filter(o=>o.passed).sort((a,b)=>b.estimate-a.estimate||a.gate-b.gate)[0];
  return {weights,base,share,same:same.length,dates:days.length,candidates,options,threshold:winner?.gate??null};
}

function eligible(row:Signal,gate:number){
  return row.neutralRank!==null&&row.edge>0&&row.p>=gate&&row.votes>=3;
}
function basket(rows:Signal[],gate:number){
  return new Set(selectDiversified(rows.filter(r=>eligible(r,gate)),5,1));
}

export function screen(rows:PickRow[],weights:number[],gate:number|null,industries:ReadonlyMap<string,string>=sectors):Signal[]{
  if(weights.length!==6||!weights.every(v=>v>=0&&v<=1)||Math.abs(sum(weights)-1)>1e-7||
    (gate!==null&&!gates.includes(gate)))throw Error("精选权重或门槛异常");
  const values=rows.map(r=>{
    const industry=industries.get(r.symbol);
    if(!industry||r.probs.length!==7||!r.probs.every(v=>v>=0&&v<=1))throw Error("缺少独立模型或行业");
    const probs=r.probs.slice(0,6);
    const p=Math.min(1,sum(probs.map((v,i)=>v*weights[i])));
    return {symbol:r.symbol,industry,p,probs,base:r.probs[6],excess:r.excess,votes:0};
  });
  // The six models use different probability scales. Compare each name to
  // that model's own issue-day universe, using midranks for tied forecasts.
  for(const i of models){
    const order=midranks(values.map(r=>r.probs[i]));
    values.forEach((r,j)=>{if(order[j]>rows.length-Math.floor(rows.length/3))r.votes++;});
  }
  const scores=neutralize(values);
  const base=ranks(rows,values.map(v=>v.base)),regime=ranks(rows,values.map(v=>v.p));
  const signals=values.map(v=>({...v,...scores.get(v.symbol)!,baseRank:base.get(v.symbol)??null,
    regimeRank:regime.get(v.symbol)??null,selected:false,reason:""}));
  const picks=gate===null?new Set<string>():basket(signals,gate);
  const chosen=new Set(signals.filter(r=>picks.has(r.symbol)).map(r=>r.industry));
  return signals.map(r=>({...r,selected:picks.has(r.symbol),
    reason:picks.has(r.symbol)?"已入选":gate===null?"历史验证未过关":r.peers<2?"同行不足":r.neutralRank===null?"行业内同分":
      r.edge<=0?"未高于行业均值":r.votes<3?"支持票不足":r.p<gate?"未达概率门槛":chosen.has(r.industry)?"同行已有入选":"未进前五"}));
}

function observe(day:Day):Evidence{
  const {rows,target,key}=day;
  const reference=rows.filter(r=>r.baseRank!==null).sort((a,b)=>a.baseRank!-b.baseRank!);
  const trials=gates.map(gate=>{
    const picks=basket(rows,gate);
    const actual=rows.filter(r=>picks.has(r.symbol)).flatMap(r=>r.excess??[]);
    const control=reference.slice(0,picks.size).flatMap(r=>r.excess??[]);
    const wins=actual.filter(v=>v>0).length;
    return {n:actual.length,wins,returns:sum(actual),advantage:actual.length&&control.length?
      wins/actual.length-control.filter(v=>v>0).length/control.length:null};
  });
  const stats=crossMetrics([rows.map(r=>({date:day.date,target,symbol:r.symbol,excess:r.excess,
    probs:[...r.probs,r.p],original:r.base,momentum:r.edge}))]);
  const skills=models.map(i=>{
    const m=stats.models[i];
    if(m.topRate===null||m.ic===null||m.brier===null||stats.baseRate===null)return null;
    return 2*m.ic+2*(m.topRate-stats.baseRate)-10*(m.brier-.25);
  });
  return {key,target,trials,skills};
}

function bySymbol(history:Day[]){
  const stats=new Map<string,{selected:number;n:number;hits:number;sum:number}>();
  for(const day of history)for(const row of day.rows){
    if(!row.selected)continue;
    const record=stats.get(row.symbol)??{selected:0,n:0,hits:0,sum:0};
    record.selected++;
    if(row.excess!==null){record.n++;record.hits+=Number(row.excess>0);record.sum+=row.excess;}
    stats.set(row.symbol,record);
  }
  return Object.fromEntries(stats);
}

function watch(rows:Signal[]){
  return selectDiversified(rows.filter(r=>r.edge>0),5,1);
}
function shadowDay(d:Day){
  const picked=new Set(watch(d.rows));
  return {...d,rows:d.rows.map(r=>({...r,selected:picked.has(r.symbol)}))};
}
function summarize(days:Day[]){
  // Daily diagnostic orders are separate from confidence-gated selections.
  const shadow=poolMetrics(days.map(shadowDay));
  return {...poolMetrics(days),shadow:shadow.models,shadowInterval:shadow.interval};
}

export function selectLive(first:Prior,cut:string){
  const issued=[...first.values()].filter(d=>d.date<=cut).sort((a,b)=>a.date.localeCompare(b.date));
  const days=issued.flatMap(d=>d.target&&d.target<=cut?[{date:d.date,target:d.target,key:d.key,rows:d.signals}]:[]);
  const latest=issued.slice(-10).reverse().map(d=>{
    const picks=d.signals.filter(s=>s.selected);
    return {date:d.date,ref:d.ref,recordedAt:d.recordedAt,target:d.target&&d.target<=cut?d.target:null,key:d.key,
      picks:picks.map(r=>({symbol:r.symbol,p:r.p,excess:d.target&&d.target<=cut?r.excess:null}))};
  });
  return {dates:issued.length,issued:sum(issued.map(d=>d.signals.filter(r=>r.selected).length)),
    settled:summarize(days),bySymbol:bySymbol(days),latest};
}

export function selectRace(input:ReturnType<typeof crossReplay>,states:Map<string,MarketState>,
    first:Prior,h:Horizon,bars:Map<string,Bar[]>){
  const {groups,used,current}=input;
  const latest=groups.at(-1)![0].date;
  const history:Day[]=[],feedback:Evidence[]=[],waiting:Day[]=[];
  for(const [index,group] of groups.entries()){
    const {date,target}=group[0];
    const frozen=first.get(date);
    const key=frozen?.key??states.get(date)?.key;
    if(!key||target<=date||group.some(r=>r.date!==date||r.target!==target)||
      frozen&&(frozen.h!==h||frozen.target&&frozen.target!==target))throw Error("精选行情或目标日期不齐");
    while(waiting.length&&waiting[0].target<=date){
      const day=waiting.shift()!;
      if(day.rows.some(r=>r.excess!==null))feedback.push(observe(day));
    }
    const fit=regimeFit(feedback,key,date===latest?current.weights:used[index],date);
    const weights=frozen?.weights??fit.weights,threshold=frozen?frozen.threshold:fit.threshold;
    const rows=frozen?.signals??screen(group,weights,threshold);
    if(date===latest){
      if(waiting.length||!history.length||rows.some(r=>r.excess!==null))throw Error("精选结果尚未对齐");
      const orders=history.map(day=>({date:day.date,sets:poolOrders(day),watch:poolOrders(shadowDay(day))}));
      const simulate=(cost:number,field:"sets"|"watch")=>[0,1,2,3].map(i=>
        capitalRisk(orders.map(d=>({date:d.date,symbols:d[field][i]})),bars,h,cost));
      const risk=[15,30].map(cost=>({cost,models:simulate(cost,"sets"),shadow:simulate(cost,"watch")}));
      const regimes=keys.map(k=>{
        const past=history.filter(d=>d.key===k);
        const local=regimeFit(feedback,k,current.weights,date);
        const stats=summarize(past);
        return {key:k,dates:past.length,active:stats.active,picked:stats.models[0],reference:stats.models[1],
          shadow:stats.shadow,weights:k===key?weights:local.weights,share:local.share,same:local.same};
      });
      return {h,date,ref:frozen?.ref??target,key,...fit,weights,threshold,signals:rows,
        history:bySymbol(history),all:summarize(history),recent:summarize(history.slice(-60)),risk,groups:regimes,
        watch:watch(rows),frozen:!!frozen,first:history[0].date};
    }
    const day={date,target,key,rows};
    history.push(day);
    waiting.push(day);
  }
  throw Error("精选样本为空");
}

export type SelectPeriod=ReturnType<typeof selectRace>&{actual?:ReturnType<typeof selectLive>};
export type SelectSnapshot={version:"C2";asOf:string;periods:SelectPeriod[]};
