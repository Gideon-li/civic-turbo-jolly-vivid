import {limitThreshold} from "./trade-study.ts";
import type {Bar} from "./types.ts";

export type ProfitOrder={symbol:string;fraction:number;stop:number|null;take:number|null};
export type Plan={date:string;orders:ProfitOrder[]};
export type Fill={symbol:string;date:string;entry:string;exit:string;reason:"stop"|"take"|"due";
  net:number;fraction:number};
export type Mark={date:string;nav:number;exposure:number;open:number};
type Position={
  symbol:string;date:string;entry:string;fraction:number;limit:number;basis:number;
  stop:number|null;take:number|null;units:number;mark:number;due:number;deferred:Fill["reason"]|null;
};
type Sale={reason:Fill["reason"];price:number};
const positive=(v:number)=>Number.isFinite(v)&&v>0;
const traded=(bar:Bar|undefined):bar is Bar=>!!bar&&positive(bar.volume)&&positive(bar.close)&&positive(bar.open);
const eps=1e-12;

function validate(orders:ProfitOrder[]){
  if(!Array.isArray(orders))throw Error("盈利模拟买入指令异常");
  let total=0;
  const seen=new Set<string>();
  for(const {symbol,fraction,stop,take} of orders){
    if(!limitThreshold(symbol)||seen.has(symbol)||!positive(fraction)||fraction>1||
      (stop!==null&&(!positive(stop)||stop>=1))||(take!==null&&!positive(take)))
      throw Error("盈利模拟证券、仓位或止盈止损异常");
    seen.add(symbol);
    total+=fraction;
  }
  if(total>1+eps)throw Error("盈利模拟仓位超过本金");
}

// A previously deferred sale has priority. A gap executes at the open.
// Intraday ordering is unknown with daily bars, so ambiguous bars stop first.
function sale(p:Position,b:Bar,i:number):Sale|null{
  if(p.deferred)return {reason:p.deferred,price:b.open};
  if(p.stop!==null&&b.open<=p.stop*(1+eps))return {reason:"stop",price:b.open};
  if(p.take!==null&&b.open>=p.take*(1-eps))return {reason:"take",price:b.open};
  if(p.stop!==null&&positive(b.low)&&b.low<=p.stop*(1+eps))return {reason:"stop",price:p.stop};
  if(p.take!==null&&positive(b.high)&&b.high>=p.take*(1-eps))return {reason:"take",price:p.take};
  return i>=p.due?{reason:"due",price:b.close}:null;
}

/**
 * One unlevered account. An issue is decided at the close and executed at
 * the next benchmark open only if flat. Round-trip costs are funded up front.
 * A zero-order plan stays in cash when flat, leaving existing exits intact.
 * Blocked counts unsuccessful sale attempts, pending counts open holdings.
 */
export function profitBook(plans:Plan[],bars:Map<string,Bar[]>,h:1|3|5,costBps:number,
    decide?:(mark:Mark)=>ProfitOrder[]){
  const index=bars.get("sh000300");
  if(!index?.length||![1,3,5].includes(h)||!Number.isFinite(costBps)||costBps<0||costBps>=10000||
    (decide&&plans.length))throw Error("盈利模拟参数异常");
  const calendar=new Set<string>();
  let last="";
  for(const b of index){
    if(!b.date||b.date<=last)throw Error("盈利模拟交易日历乱序");
    calendar.add(b.date);
    last=b.date;
  }
  const orders=new Map<string,ProfitOrder[]>();
  last="";
  for(const plan of plans){
    if(!calendar.has(plan.date)||plan.date<=last)throw Error("盈利模拟指令日期错位");
    validate(plan.orders);
    orders.set(plan.date,plan.orders);
    last=plan.date;
  }
  const histories=new Map<string,Map<string,Bar>>();
  function history(symbol:string){
    let series=histories.get(symbol);
    if(!series){
      const rows=bars.get(symbol)??[];
      if(rows.some((b,i)=>!b.date||i>0&&rows[i-1].date>=b.date))throw Error("盈利模拟行情乱序 "+symbol);
      series=new Map(rows.map(b=>[b.date,b]));
      histories.set(symbol,series);
    }
    return series;
  }

  const marks:Mark[]=[],fills:Fill[]=[];
  let positions:Position[]=[],next:ProfitOrder[]=[];
  let cash=1,nav=1,blocked=0,skipped=0;
  for(let i=0;i<index.length;i++){
    const date=index[i].date;
    if(positions.length)skipped+=next.length;
    else for(const order of next){
      const {symbol,fraction,stop,take}=order;
      const issue=index[i-1].date,series=history(symbol),start=series.get(issue),entry=series.get(date);
      const limit=limitThreshold(symbol)!;
      if(!traded(start)||!traded(entry)||entry.open/start.close-1>=limit-eps){
        skipped++;
        continue;
      }
      const budget=Math.min(cash,nav*fraction),basis=entry.open*(1+costBps/10000);
      cash-=budget;
      positions.push({symbol,date:issue,entry:date,fraction,limit,basis,units:budget/basis,
        stop:stop===null?null:entry.open*(1-stop),take:take===null?null:entry.open*(1+take),
        mark:entry.open,due:i+h,deferred:null});
    }

    positions=positions.filter(p=>{
      const bar=history(p.symbol).get(date);
      if(!traded(bar)){
        if(p.deferred||i>=p.due){
          p.deferred??="due";
          blocked++;
        }
        return true;
      }
      const previous=p.mark;
      p.mark=bar.close;
      if(date===p.entry)return true;
      const exit=sale(p,bar,i);
      if(!exit)return true;
      // Assess the price at the attempted execution, never a later close.
      if(exit.price/previous-1<=-p.limit+eps){
        blocked++;
        p.deferred=exit.reason;
        return true;
      }
      fills.push({symbol:p.symbol,date:p.date,entry:p.entry,exit:date,reason:exit.reason,
        net:exit.price/p.basis-1,fraction:p.fraction});
      cash+=p.units*exit.price;
      return false;
    });
    const invested=positions.reduce((sum,p)=>sum+p.units*p.mark,0);
    nav=cash+invested;
    if(!positive(nav))throw Error("盈利模拟净值异常");
    const mark={date,nav,exposure:invested/nav,open:positions.length};
    marks.push(mark);
    if(decide){
      const proposed=decide({...mark});
      validate(proposed);
      next=proposed.map(order=>({...order}));
    }else next=orders.get(date)??[];
  }
  return {marks,fills,skipped,blocked,pending:positions.length,positions:positions.map(p=>({
    symbol:p.symbol,entry:p.entry,due:index[p.due]?.date??null,returnNow:p.mark/p.basis-1,
    fraction:p.mark*p.units/nav,
  }))};
}
