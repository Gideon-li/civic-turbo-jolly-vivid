import {profitBook,type ProfitOrder,type Mark,type Plan} from "./profit-book.ts";
import {accountStats,profitEstimate,type ProfitSample} from "./profit-fit.ts";
import {CALIBRATION_UNIVERSE} from "./calibration-universe.ts";
import {projectedDate} from "./contest-panel.ts";
import {orderedPicks,type PickRow} from "./cross-metrics.ts";
import type {Horizon} from "./boost.ts";
import type {RegimeKey,MarketState} from "./regime-state.ts";
import type {Bar} from "./types.ts";

type Book=ReturnType<typeof profitBook>;
type Pick=ProfitOrder&ReturnType<typeof profitEstimate>&{p:number};
type Decision={h:Horizon;date:string;ref:string;key:RegimeKey;winner:number|null;reason:string;candidates:Pick[][];orders:Pick[]};
export type ProfitBatch=Decision&{recordedAt:string};
export type EntryPool={date:string;key:RegimeKey;winner:number|null;orders:Pick[]};
type Archive=Map<string,ProfitBatch>;
const models=[0,1,2,3,4,5,6];
const industries=new Map(CALIBRATION_UNIVERSE.map(s=>[s.symbol,s.industry]));
const warmup=60;
const empty={probability:null,expected:null,downside:null,n:0,days:0};
const total=(orders:ProfitOrder[])=>orders.reduce((a,s)=>a+s.fraction,0);
const blank="无模型通过扣费与回撤检验";
const summary=(book:Book,from:string,cut:string)=>accountStats(book.marks,book.fills,from,cut);

function reserve(group:PickRow[],i:number,h:Horizon):Pick[]{
  const sectors=new Set<string>();
  const picks:Pick[]=[];
  const stop=h===1 ? .025 : h===3 ? .035 : .045;
  for(const row of orderedPicks(group,i)){
    const industry=industries.get(row.symbol);
    if(!industry)throw Error("盈利竞赛缺少行业");
    if(sectors.has(industry))continue;
    sectors.add(industry);
    picks.push({symbol:row.symbol,p:row.probs[i],fraction:.2,stop,take:stop*1.8,...empty});
    if(picks.length===5)break;
  }
  return picks;
}

// Score only fully observed account prefixes. Same-day exits become known
// before the next decision. NAV also reflects the risk in unclosed holdings.
export function grade(base:Book,stress:Book,from:string,date:string){
  const a=summary(base,from,date),hard=summary(stress,from,date);
  const dates=new Set(base.fills.filter(f=>f.exit>=from&&f.exit<=date).map(f=>f.date)).size;
  const payoff=Math.min(3,a.payoff??1);
  const score=(.65*a.net+.35*hard.net-.7*a.drawdown+.04*((a.rate??.5)-.5)+.01*(payoff-1))
    *dates/(dates+12);
  const reason=a.days<warmup||dates<10||a.trades<30?"样本不足":a.net<=0?"扣费亏损":hard.net<=0?"压力测试未通过":
    a.drawdown>.18?"回撤过大":score<=0?"风险调整后未通过":"通过";
  return {...a,dates,score,stress:hard.net,reason,passed:reason==="通过"};
}

export function allocate(candidates:Pick[],key:RegimeKey,drawdown:number,open:number){
  if(open)return {orders:[],reason:"持仓未平，暂停加仓"};
  if(drawdown>=.08)return {orders:[],reason:"近 40 日回撤触发暂停"};
  const eligible=candidates.filter(p=>p.days>=10&&p.n>=30&&p.probability!==null&&p.probability>=.5&&
    p.expected!==null&&p.downside!==null&&p.expected>.15*p.downside);
  if(!eligible.length)return {orders:[],reason:"预期收益或盈利概率未达标"};
  const ceiling=key==="bear" ? .3 : key==="bull" ? .8 : .6;
  const scale=drawdown>=.04 ? .5 : 1;
  const orders=eligible.map(s=>{
    const budget=.006/Math.max(s.stop??1,2*s.downside!);
    return {...s,fraction:Math.min(s.fraction,ceiling/eligible.length,budget)*scale};
  });
  return {orders,reason:scale<1?"回撤减仓，按半仓预算执行":"通过风险与收益筛选"};
}

function evaluation(book:Book,from:string,cut:string,recent:string){
  const closed=book.fills.filter(f=>f.exit>=from&&f.exit<=cut);
  return {all:summary(book,from,cut),recent:summary(book,recent,cut),pending:book.pending,blocked:book.blocked,
    skipped:book.skipped,positions:book.positions,fills:closed.slice(-12).reverse(),
    stops:closed.filter(f=>f.reason==="stop").length,takes:closed.filter(f=>f.reason==="take").length};
}

function calibration(book:Book,plans:Map<string,Decision>){
  let n=0,loss=0,expected=0,realized=0;
  for(const f of book.fills){
    const pick=plans.get(f.date)?.orders.find(o=>o.symbol===f.symbol);
    if(pick?.probability==null||pick.expected==null)continue;
    n++;
    loss+=(pick.probability-Number(f.net>0))**2;
    expected+=pick.expected;
    realized+=f.net;
  }
  return {n,brier:n?loss/n:null,expected:n?expected/n:null,realized:n?realized/n:null};
}

// The forward-only ledger starts in cash. Missed dates cannot be replaced by
// reconstructed signals. Never inherit a position from a historical backtest.
export function profitLive(first:Archive,bars:Map<string,Bar[]>,h:Horizon,cut:string){
  const calls=[...first.values()].filter(d=>d.date<=cut).sort((a,b)=>a.date.localeCompare(b.date));
  if(!calls.length)return null;
  if(calls.some(c=>c.h!==h))throw Error("盈利首发周期异常");
  const window=new Map([...bars].map(([k,v])=>[k,v.filter(b=>b.date<=cut)]));
  const firstDate=window.get("sh000300")![0].date;
  const kept=calls.filter(d=>d.date>=firstDate);
  if(!kept.length)return null;
  const book=profitBook(kept,window,h,15);
  return {start:kept[0].date,count:kept.length,issued:kept.reduce((s,d)=>s+d.orders.length,0),
    stats:evaluation(book,kept[0].date,cut,kept[0].date),calibration:calibration(book,first),
    latest:kept.slice(-8).reverse().map(d=>({date:d.date,recordedAt:d.recordedAt,winner:d.winner,
      reason:d.reason,orders:d.orders.map(p=>p.symbol),fraction:total(d.orders)}))};
}

export function profitRace(groups:PickRow[][],states:Map<string,MarketState>,bars:Map<string,Bar[]>,
    h:Horizon,first:Archive,closed:string[]=[],onEntry?:(pool:EntryPool)=>void){
  const market=bars.get("sh000300")!;
  const cut=market.at(-1)!.date;
  const sessions=market.map(m=>m.date);
  const calendar=new Map(sessions.map((d,i)=>[d,i]));
  const begin=calendar.get(groups[0]?.[0].date);
  if(begin===undefined||groups.length<=warmup||groups.at(-1)?.[0].date!==cut)throw Error("盈利竞赛预热不足");
  const days=groups.map((group,j)=>{
    const {date,target}=group[0],prior=first.get(date);
    const key=prior?.key??states.get(date)?.key;
    if(!key||!calendar.has(date)||target<=date||j&&groups[j-1][0].date>=date||
      group.some(r=>r.date!==date||r.target!==target)||prior&&prior.h!==h)throw Error("盈利竞赛日期或行情异常");
    const candidates=prior?.candidates??models.map(i=>reserve(group,i,h));
    const raw=orderedPicks(group,6).slice(0,5).map(r=>({symbol:r.symbol,stop:null,take:null,fraction:.2}));
    return {date,key,candidates,raw,prior};
  });
  const byDate=new Map(days.map(d=>[d.date,d]));
  const plan=(i:number)=>days.map(d=>({date:d.date,orders:d.candidates[i]}));
  // Shadow books never stop learning when the actual strategy holds cash.
  const shadow=models.map(i=>{
    const base=profitBook(plan(i),bars,h,15),stress=profitBook(plan(i),bars,h,30);
    const samples:ProfitSample[]=base.fills.map(f=>{
      const day=byDate.get(f.date)!;
      return {date:f.date,exit:f.exit,net:f.net,key:day.key,p:day.candidates[i].find(p=>p.symbol===f.symbol)!.p};
    });
    return {base,stress,samples};
  });
  const start=days[warmup].date;
  const recent=sessions[Math.max(calendar.get(start)!,sessions.length-60)];
  const rolling=(date:string)=>sessions[Math.max(begin,calendar.get(date)!-119)];
  function assess(date:string){
    return shadow.map(({base,stress},i)=>({...grade(base,stress,rolling(date),date),i}));
  }
  function signal(day:typeof days[number],mark:Mark,dd:number):Decision{
    const {date,key}=day;
    const from=rolling(date);
    const leader=assess(date).filter((v,i)=>v.passed&&day.candidates[i].length).sort((a,b)=>b.score-a.score||a.i-b.i)[0];
    const winner=leader?.i??null;
    const candidates=day.candidates.map((rows,i)=>{
      if(date!==cut&&i!==winner)return rows;
      const past=shadow[i].samples.filter(t=>t.exit>=from&&t.exit<=date);
      return rows.map(s=>({...s,...profitEstimate(past,date,key,s.p)}));
    });
    const result=winner===null?{orders:[],reason:mark.open?"持仓未平，暂停加仓":blank}:
      allocate(candidates[winner],key,dd,mark.open);
    const ref=projectedDate(projectedDate(date,1,closed),h,closed);
    return {h,date,ref,key,winner,candidates,...result};
  }
  const history=new Map<string,Decision>();
  const track:number[]=[];
  const strategy=profitBook([],bars,h,15,mark=>{
    track.push(mark.nav);
    const day=byDate.get(mark.date);
    if(!day||mark.date<start)return [];
    const d=day.prior??signal(day,mark,1-mark.nav/Math.max(...track.slice(-40)));
    // C4 consumes the same qualified candidates before applying its own
    // account's drawdown and holding constraints. C3 orders remain untouched.
    if(onEntry){
      const {winner,key,date}=d;
      onEntry({date,key,winner,orders:winner===null?[]:allocate(d.candidates[winner],key,0,0).orders});
    }
    history.set(mark.date,d);
    return d.orders;
  });
  const latest=byDate.get(cut)!;
  const actualPlans=[...first.values()].filter(p=>p.date<cut&&calendar.has(p.date)).sort((a,b)=>a.date.localeCompare(b.date));
  const live=profitBook(actualPlans,bars,h,15);
  const mark=live.marks.at(-1)!;
  const liveDD=1-mark.nav/Math.max(...live.marks.slice(-40).map(m=>m.nav));
  const current=latest.prior??signal(latest,mark,liveDD);
  const plans=[...history.values()];
  const control=days.filter(d=>d.date>=start).map(d=>({date:d.date,orders:d.raw}));
  const matched=plans.map(d=>({date:d.date,orders:byDate.get(d.date)!.raw.slice(0,d.orders.length)
    .map((r,i)=>({...r,fraction:d.orders[i].fraction}))}));
  const plain:Plan[]=plans.map(d=>({date:d.date,orders:d.orders.map(o=>({...o,take:null,stop:null}))}));
  const reports=[15,30].map(cost=>{
    const books=[cost===15?strategy:profitBook(plans,bars,h,cost),profitBook(control,bars,h,cost),
      profitBook(matched,bars,h,cost),profitBook(plain,bars,h,cost)];
    return {cost,books:books.map(b=>evaluation(b,start,cut,recent)),
      curve:books[0].marks.flatMap((m,i)=>m.date>=start?[{date:m.date,nav:m.nav,base:books[1].marks[i].nav}]:[])};
  });
  return {...current,first:start,recent,from:rolling(cut),ranks:assess(cut),signals:groups.at(-1)!.map(r=>r.symbol),
    next:projectedDate(cut,1,closed),reports,drawdown:liveDD,exposure:mark.exposure,positions:live.positions,
    calibration:calibration(strategy,history),history:plans.slice(-10).reverse().map(d=>({date:d.date,
      winner:d.winner,reason:d.reason,orders:d.orders.map(p=>p.symbol),fraction:total(d.orders)})),
    frozen:!!latest.prior};
}

export type ProfitPeriod=ReturnType<typeof profitRace>&{actual?:ReturnType<typeof profitLive>;legacy?:ReturnType<typeof profitLive>};
export type ProfitSnapshot={version:"C3";asOf:string;periods:ProfitPeriod[]};
