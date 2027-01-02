import type {Bar} from "./types.ts";
import type {Horizon} from "./boost.ts";
import {adaptiveLimits,profitBook,type ExitContext,type ProfitOrder,type Mark} from "./profit-book.ts";
import {grade,type EntryPool} from "./profit-race.ts";
import {accountStats} from "./profit-fit.ts";
import {calibrateProfit,calibrationAudit,type CalibrationRow} from "./exit-calibration.ts";
import {fitExits,type ExitForecast} from "./exit-model.ts";
import {projectedDate} from "./contest-panel.ts";

type Order=ProfitOrder & {raw:number;p:number};
type Review=ExitForecast & {symbol:string;entry:string;issue:string;sell:boolean};
export type ExitDecision={h:Horizon;date:string;ref:string;choice:number|null;reason:string;orders:Order[];reviews:Review[]};
export type ExitCall=ExitDecision & {recordedAt:string};
type Archive=Map<string,ExitCall>;
type Book=ReturnType<typeof profitBook>;
type AuditRow=CalibrationRow & {p:number};
const ids=Array.from({length:10},(_,i)=>i);
const usesModel=(i:number)=>i%5>=3;
const weigh=(items:Order[])=>items.reduce((s,o)=>s+o.fraction,0);
export const wantsSale=(f:ExitForecast)=>f.probability!==null && f.edge!==null && f.probability>=.55 && f.edge>=.002;


function audit(book:Book,lookup:(date:string,symbol:string)=>Order|undefined,from:string){
  const rows:AuditRow[]=[];
  for(const f of book.fills){
    if(f.date<from)continue;
    const o=lookup(f.date,f.symbol);
    if(!o)throw Error("策略盈利核对缺少首发概率");
    rows.push({date:f.date,exit:f.exit,raw:o.raw,p:o.p,net:f.net});
  }
  return calibrationAudit(rows);
}

function report(book:Book,from:string,cut:string){
  const fills=book.fills.filter(f=>f.exit>=from && f.exit<=cut);
  return {...accountStats(book.marks,book.fills,from,cut),
    stop:fills.filter(f=>f.reason==="stop").length,take:fills.filter(f=>f.reason==="take").length,
    sold:fills.filter(f=>f.reason==="model").length,blocked:book.blocked,pending:book.pending,
    fills:fills.slice(-8).reverse()};
}

// A close forecast compares two prices. Keep this measurement separate from
// account performance because the next open can be untradeable.
function saleAudit(reviews:(Review & {date:string})[],bars:Map<string,Bar[]>,h:Horizon){
  const market=bars.get("sh000300")!,calendar=new Map(market.map((b,i)=>[b.date,i]));
  let n=0,hits=0,loss=0,signals=0,edge=0;
  const latest=[];
  for(const r of reviews){
    if(r.probability===null)continue;
    const date=calendar.get(r.date)!,due=calendar.get(r.entry)!+h;
    if(!market[due]||!market[date+1])continue;
    const series=bars.get(r.symbol)!;
    const close=series.find(b=>b.date===r.date);
    const next=series.find(b=>b.date===market[date+1].date);
    const end=series.find(b=>b.date===market[due].date);
    if(!close||!next||!end||!(next.open>0&&next.volume>0&&end.close>0&&end.volume>0))continue;
    const realized=(next.open-end.close)/close.close;
    n++;
    hits+=Number((r.probability>=.5)===(realized>0));
    loss+=(r.probability-Number(realized>0))**2;
    if(r.sell){signals++;edge+=realized;}
    latest.push({...r,due:end.date,realized});
  }
  return {n,hits,signals,edge:signals?edge/signals:null,brier:n?loss/n:null,latest:latest.slice(-8).reverse()};
}

function candidates(pool:EntryPool,i:number,bars:Map<string,Bar[]>,h:Horizon):Order[]{
  const mode=i%5;
  return pool.orders.flatMap(o=>{
    if(o.probability===null)throw Error("买入候选缺少基础盈利概率");
    const limits=mode===0?{stop:o.stop,take:o.take}:mode===1||mode===3?{stop:null,take:null}:
      adaptiveLimits(bars.get(o.symbol)??[],pool.date,h,pool.key);
    if(!limits)return [];
    const fraction=Math.min(o.fraction,limits.stop ? .006/limits.stop : 1)*(i<5?1:.5);
    return [{symbol:o.symbol,...limits,fraction,raw:o.probability,p:o.probability}];
  });
}

// Forward ledger: replay only decisions actually saved, including the explicit
// instruction to sell. A missed day cannot retroactively create a model sale.
export function exitLedger(calls:Archive,bars:Map<string,Bar[]>,h:Horizon){
  const calendar=new Set(bars.get("sh000300")!.map(b=>b.date));
  const plans=[...calls.values()].filter(d=>calendar.has(d.date)).sort((a,b)=>a.date.localeCompare(b.date));
  if(plans.some(d=>d.h!==h))throw Error("策略首发周期错误");
  const book=profitBook(plans,bars,h,15,undefined,c=>calls.get(c.date)?.reviews.some(
    r=>r.symbol===c.symbol&&r.entry===c.entry&&r.issue===c.issue&&r.sell)??false);
  const from=plans[0]?.date,cut=book.marks.at(-1)!.date;
  const actual=!from?null:{
    from,count:plans.length,stats:report(book,from,cut),
    audit:audit(book,(d,s)=>calls.get(d)?.orders.find(o=>o.symbol===s),from),
    recent:plans.slice(-8).reverse().map(d=>({date:d.date,reason:d.reason,choice:d.choice,
      buys:d.orders.length,sells:d.reviews.filter(r=>r.sell).length,exposure:weigh(d.orders)})),
  };
  return {book,actual};
}

export type ExitReplay={tape:Map<string,ExitDecision>;dynamic:Book;model:Book;predict:ReturnType<typeof fitExits>};
export function exitRace(pools:EntryPool[],bars:Map<string,Bar[]>,h:Horizon,first:Archive,closed:string[]=[],
    onReplay?:(replay:ExitReplay)=>void){
  const market=bars.get("sh000300")!,cut=market.at(-1)!.date;
  const at=new Map(market.map((b,i)=>[b.date,i]));
  if(pools.length<62||pools.at(-1)?.date!==cut||pools.some((d,i)=>!at.has(d.date)||i&&d.date<=pools[i-1].date))
    throw Error("退出竞赛信号或预热异常");
  const start=pools[60].date;
  const from=(date:string)=>market[Math.max(at.get(pools[0].date)!,at.get(date)!-119)].date;
  const predict=fitExits(bars,h);
  const review=(c:ExitContext,active:boolean):Review=>{
    const forecast=predict(c.symbol,c.date,c.entry);
    return {symbol:c.symbol,entry:c.entry,issue:c.issue,...forecast,sell:active&&wantsSale(forecast)};
  };
  const checks:(Review & {date:string})[]=[];
  // Shadow accounts keep collecting outcomes while ineligible. Only settled
  // labels before each signal close can adjust that day's entry probability.
  const trials=ids.map(i=>{
    const plans=pools.map(d=>({date:d.date,orders:candidates(d,i,bars,h)}));
    const byDate=new Map(plans.map(d=>[d.date,d.orders]));
    const lookup=(date:string,symbol:string)=>byDate.get(date)?.find(o=>o.symbol===symbol);
    const hook=usesModel(i)?(c:ExitContext)=>review(c,true).sell:undefined;
    const base=profitBook(plans,bars,h,15,undefined,hook);
    const stress=profitBook(plans,bars,h,30,undefined,hook);
    const samples=base.fills.map(f=>({date:f.date,exit:f.exit,net:f.net,raw:lookup(f.date,f.symbol)!.raw}));
    for(const d of plans){
      if(!d.orders.length)continue;
      const min=from(d.date);
      const past=samples.filter(f=>f.exit>=min&&f.exit<=d.date);
      for(const o of d.orders)o.p=calibrateProfit(past,d.date,o.raw).p;
    }
    const test=plans.filter(p=>p.date>=start);
    const compare=profitBook(test,bars,h,15,undefined,i!==3?hook:c=>{
      const r=review(c,true);
      checks.push({...r,date:c.date});
      return r.sell;
    });
    const hard=profitBook(test,bars,h,30,undefined,hook);
    return {i,base,stress,byDate,compare,stats:report(compare,start,cut),hard:report(hard,start,cut),
      audit:audit(compare,lookup,start)};
  });
  // Do not select an exit policy from end-of-test results. Re-run the
  // eligibility gates daily and bind each position to its own entry policy.
  const rank=(date:string)=>trials.map(t=>({i:t.i,...grade(t.base,t.stress,from(date),date)}))
    .sort((a,b)=>Number(b.passed)-Number(a.passed)||b.score-a.score||a.i-b.i);
  const tape=new Map<string,ExitDecision>();
  const drawdown=(track:number[])=>1-track.at(-1)!/Math.max(...track.slice(-40));
  const poolDates=new Set(pools.map(p=>p.date));
  const decisions=new Map<string,ReturnType<typeof rank>>();
  function decide(mark:Mark,dd:number,reviews:Review[]):ExitDecision{
    const {date}=mark;
    const board=decisions.get(date)??rank(date);
    decisions.set(date,board);
    const choice=board.find(r=>r.passed)?.i??null;
    const orders=choice===null||mark.open||dd>=.08?[]:(trials[choice].byDate.get(date)??[])
      .filter(o=>o.p>=.5).map(o=>({...o,fraction:o.fraction*(dd>=.04 ? .5 : 1)}));
    const reason=mark.open?(reviews.some(r=>r.sell)?"已排队，次日开盘模拟卖出":"继续管理已有持仓"):
      dd>=.08?"回撤触发暂停":choice===null?"无策略通过收益与回撤检验":
      !trials[choice].byDate.get(date)?.length?"上游无合格候选":!orders.length?"校准后盈利概率不足":
      dd>=.04?"回撤触发减仓":"通过开仓条件";
    return {h,date,ref:projectedDate(projectedDate(date,1,closed),h,closed),choice,reason,orders,reviews};
  }
  const track:number[]=[],pending:Review[]=[];
  const dynamic=profitBook([],bars,h,15,mark=>{
    track.push(mark.nav);
    const reviews=pending.splice(0);
    if(mark.date<start||!poolDates.has(mark.date))return [];
    const d=decide(mark,drawdown(track),reviews);
    tape.set(mark.date,d);
    return d.orders;
  },c=>{
    if(!poolDates.has(c.date))return false;
    const r=review(c,usesModel(tape.get(c.issue)!.choice!));
    pending.push(r);
    return r.sell;
  });
  const plans=[...tape.values()];
  const hard=profitBook(plans,bars,h,30,undefined,c=>tape.get(c.date)?.reviews.some(
    r=>r.symbol===c.symbol&&r.issue===c.issue&&r.sell)??false);
  const lookup=(date:string,symbol:string)=>tape.get(date)?.orders.find(o=>o.symbol===symbol);
  const ledger=exitLedger(first,bars,h);
  const reviews:Review[]=[];
  const locked=first.get(cut);
  // Ask the execution engine which positions are still actionable tonight;
  // previously queued sales cannot be queued a second time.
  const paper=profitBook([...first.values()].filter(d=>d.date<cut&&at.has(d.date)).sort((a,b)=>a.date.localeCompare(b.date)),
    bars,h,15,undefined,c=>{
      if(c.date===cut){
        const r=review(c,usesModel(first.get(c.issue)!.choice!));
        reviews.push(r);
        return r.sell;
      }
      return first.get(c.date)?.reviews.some(r=>r.symbol===c.symbol&&r.issue===c.issue&&r.entry===c.entry&&r.sell)??false;
    });
  const decision=locked??decide(paper.marks.at(-1)!,drawdown(paper.marks.map(m=>m.nav)),reviews);
  const standings=rank(cut);
  const history=plans.map(d=>({date:d.date,choice:d.choice,reason:d.reason,buys:d.orders.length,
    sells:d.reviews.filter(r=>r.sell).length,exposure:weigh(d.orders)}));
  onReplay?.({tape,dynamic,model:trials[3].compare,predict});
  return {h,date:cut,ref:decision.ref,next:projectedDate(cut,1,closed),start,from:from(cut),key:pools.at(-1)!.key,
    decision,frozen:!!locked,positions:ledger.book.positions,drawdown:drawdown(ledger.book.marks.map(m=>m.nav)),
    history:history.slice(-12).reverse(),sale:saleAudit(checks,bars,h),
    stats:report(dynamic,start,cut),hard:report(hard,start,cut),audit:audit(dynamic,lookup,start),
    trials:standings.map(r=>{
      const t=trials[r.i];
      const picked=history.filter(d=>d.choice===r.i);
      return {rank:r,stats:t.stats,hard:t.hard,audit:t.audit,chosen:picked.length,
        orders:t.byDate.get(cut)!,entries:picked.filter(d=>d.buys).length};
    })};
}

export type ExitPeriod=ReturnType<typeof exitRace>&{actual?:ReturnType<typeof exitLedger>["actual"]};
export type ExitSnapshot={version:"C4";asOf:string;periods:ExitPeriod[]};
