import type {Bar} from "./types.ts";
import type {Horizon} from "./boost.ts";
import type {EntryPool} from "./profit-race.ts";
import {profitBook,type ExitContext,type Mark} from "./profit-book.ts";
import {accountStats} from "./profit-fit.ts";
import {projectedDate} from "./contest-panel.ts";
import {exitLedger,wantsSale,type ExitDecision,type ExitReplay} from "./exit-race.ts";
import type {JointDay} from "./joint-fit.ts";
import {jointAudit} from "./joint-audit.ts";
import {explainExits} from "./joint-attribution.ts";
import {elect,gateEvidence,jointGrade,jointOrders,policies} from "./joint-selection.ts";

type Frozen=JointDay & {h:Horizon;ref:string;recordedAt:string;leader:number|null;decision:ExitDecision};
type Archive=Map<string,Frozen>;
type Reviews=ExitDecision["reviews"];
const dd=(track:number[])=>1-track.at(-1)!/Math.max(...track.slice(-40));
const issued=(first:Archive)=>new Map([...first].map(([date,d])=>[date,{...d.decision,recordedAt:d.recordedAt}]));
const queued=(d:ExitDecision|undefined,c:ExitContext)=>d?.reviews.some(
  r=>r.symbol===c.symbol&&r.entry===c.entry&&r.issue===c.issue&&r.sell)??false;

export function jointLedger(first:Archive,bars:Map<string,Bar[]>,h:Horizon){
  const ledger=exitLedger(issued(first),bars,h);
  const plans=[...first.values()].sort((a,b)=>a.date.localeCompare(b.date));
  return ledger.actual?{account:ledger.actual,audit:jointAudit(plans,bars,h)}:null;
}

export function jointRace(pools:EntryPool[],days:JointDay[],bars:Map<string,Bar[]>,h:Horizon,
    replay:ExitReplay,first:Archive,closed:string[]=[]){
  const market=bars.get("sh000300")!,date=market.at(-1)!.date;
  const calendar=new Map(market.map((d,i)=>[d.date,i]));
  const byDate=new Map(days.map(d=>[d.date,d]));
  if(pools.length<62||pools.at(-1)?.date!==date||pools.some((d,i)=>!byDate.has(d.date)||!calendar.has(d.date)||
    i>0&&d.date<=pools[i-1].date)||days.some((d,i)=>i>0&&d.date<=days[i-1].date||d.through&&d.through>d.date))
    throw Error("联合建模样本日期错位");
  const {predict,dynamic,model,tape}=replay;
  const attribution=explainExits(pools,bars,h,tape,dynamic,model,predict);
  const start=pools[60].date;
  const stats=(b:ExitReplay["model"])=>accountStats(b.marks,b.fills,start,date);
  const windowStart=(cut:string,n:number)=>market[Math.max(calendar.get(pools[0].date)!,calendar.get(cut)!-n+1)].date;
  const review=(c:ExitContext,choice:number|null)=>{
    const f=predict(c.symbol,c.date,c.entry);
    return {...f,symbol:c.symbol,issue:c.issue,entry:c.entry,sell:(choice===3||choice===4)&&wantsSale(f)};
  };
  const trials=policies.map((choice,i)=>{
    const plans=pools.map(p=>({date:p.date,orders:jointOrders(i,byDate.get(p.date)!,p,bars,h)}));
    const orders=new Map(plans.map(d=>[d.date,d.orders]));
    const test=plans.filter(d=>d.date>=start);
    const sell=choice===1?undefined:(c:ExitContext)=>review(c,choice).sell;
    // Warm-up accounts for selection. Separate flat starts for fair reporting.
    return {i,orders,base:profitBook(plans,bars,h,15,undefined,sell),hard:profitBook(plans,bars,h,30,undefined,sell),
      stats:stats(profitBook(test,bars,h,15,undefined,sell)),stress:stats(profitBook(test,bars,h,30,undefined,sell)).net};
  });
  if(Math.abs(trials[0].stats.net-stats(model).net)>1e-10)throw Error("独立卖出对照组不一致");
  const eligible=pools.slice(60).map(p=>p.date);
  const boards=new Map(eligible.map(cut=>[cut,trials.map(t=>({
    ...jointGrade(t.i,t.base,t.hard,windowStart(cut,180),windowStart(cut,60),cut),
    available:!!t.orders.get(cut)?.length,
  }))]));
  const shadows=trials.map(t=>{
    const chosen=eligible.filter(d=>boards.get(d)![t.i].passed).map(d=>({date:d,orders:t.orders.get(d)!}));
    return profitBook(chosen,bars,h,30,undefined,c=>review(c,policies[t.i]).sell);
  });
  const rank=(cut:string,guard=true)=>boards.get(cut)!.map(r=>{
    const gate=gateEvidence(shadows[r.i],windowStart(cut,180),cut);
    const scale=guard?gate.scale:1;
    const reason=!r.passed?r.reason:!scale?"准入后暂停":!r.available?"今日无候选":scale<1?"试运行":"通过";
    return {...r,passed:r.passed&&scale>0,reason,gate,scale};
  }).sort((a,b)=>Number(b.passed)-Number(a.passed)||b.score-a.score||a.i-b.i);
  function plan(mark:Mark,drawdown:number,prior:number|null,reviews:Reviews,guard=true){
    const cut=mark.date,board=rank(cut,guard);
    const leader=elect(board,prior);
    const scale=board.find(t=>t.i===leader)?.scale??0;
    const choice=leader===null?null:policies[leader];
    const reason=mark.open?(reviews.some(r=>r.sell)?"下个开盘模拟卖出":"继续管理持仓"):
      drawdown>=.08?"回撤暂停":leader===null?(board.some(t=>t.passed)?"合格策略暂无候选":"暂无合格策略"):
      drawdown>=.04?"回撤减半仓位":scale<1?"试运行 · 四分之一预算":"通过开仓条件";
    const orders=mark.open||leader===null||drawdown>=.08?[]:trials[leader].orders.get(cut)!
      .map(o=>({...o,fraction:o.fraction*scale*(drawdown>=.04 ? .5 : 1)}));
    const ref=projectedDate(projectedDate(cut,1,closed),h,closed);
    return {leader,decision:{h,date:cut,ref,choice,reason,orders,reviews}};
  }
  function simulate(guard:boolean){
    const history=new Map<string,ReturnType<typeof plan>>();
    const track:number[]=[],pending:Reviews=[];
    let prior:number|null=null;
    const book=profitBook([],bars,h,15,m=>{
      track.push(m.nav);
      const reviews=pending.splice(0);
      if(!boards.has(m.date))return [];
      const d=plan(m,dd(track),prior,reviews,guard);
      history.set(m.date,d);
      prior=d.leader;
      return d.decision.orders;
    },c=>{
      if(!boards.has(c.date))return false;
      const r=review(c,history.get(c.issue)!.decision.choice);
      pending.push(r);
      return r.sell;
    });
    return {history,book};
  }
  const {history,book}=simulate(true);
  const unchecked=stats(simulate(false).book);
  const plans=[...history.values()];
  const stress=profitBook(plans.map(p=>p.decision),bars,h,30,undefined,c=>queued(history.get(c.date)?.decision,c));
  // Forward calls never inherit positions or the incumbent of the simulated account.
  const calls=[...first.values()].filter(d=>calendar.has(d.date)&&d.date<date).sort((a,b)=>a.date.localeCompare(b.date));
  const locked=first.get(date);
  const reviews:Reviews=[];
  const paper=profitBook(calls.map(p=>p.decision),bars,h,15,undefined,c=>{
    if(c.date!==date||locked)return queued(first.get(c.date)?.decision,c);
    const r=review(c,first.get(c.issue)!.decision.choice);
    reviews.push(r);
    return r.sell;
  });
  const today=locked??byDate.get(date)!;
  const {leader,decision}=locked??plan(paper.marks.at(-1)!,dd(paper.marks.map(m=>m.nav)),calls.at(-1)?.leader??null,reviews);
  return {h,date,start,from:windowStart(date,180),ref:decision.ref,decision,leader,frozen:!!locked,
    stocks:today.stocks,market:today.market,blend:today.blend,n:today.n,through:today.through,positions:paper.positions,
    attribution,stats:stats(book),unchecked,stress:stats(stress).net,previous:stats(dynamic),
    audit:jointAudit(days.filter(d=>d.date>=start),bars,h),
    trials:rank(date).map(r=>{
      const t=trials[r.i];
      return {rank:r,stats:t.stats,stress:t.stress,entries:plans.filter(p=>p.leader===r.i&&p.decision.orders.length).length};
    }),
    history:plans.slice(-10).reverse().map(p=>({date:p.decision.date,leader:p.leader,reason:p.decision.reason,
      orders:p.decision.orders.length})),
  };
}

export type JointPeriod=ReturnType<typeof jointRace>&{actual?:ReturnType<typeof jointLedger>};
export type JointSnapshot={version:"C5";asOf:string;periods:JointPeriod[]};
