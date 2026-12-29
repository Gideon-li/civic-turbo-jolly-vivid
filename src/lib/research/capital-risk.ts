import { limitThreshold } from "./trade-study.ts";
import type { Bar } from "./types.ts";

type Book = {symbol:string; units:number; mark:number; due:number; limit:number};
const positive=(v:number|undefined):v is number=>v!==undefined&&v>0&&Number.isFinite(v);

/** One portfolio, no borrowing. An unfilled allocation stays in cash.
 * Reserve the full round-trip cost up front, including for open positions.
 * End-of-day NAV includes unsold shares at their last eligible close.
 */
export function capitalRisk(days:{date:string;symbols:string[]}[],bars:Map<string,Bar[]>,h:1|3|5,costBps:number,
  onClose?:(date:string,nav:number)=>void) {
  const index=bars.get("sh000300");
  if(!index?.length||![1,3,5].includes(h)||!Number.isFinite(costBps)||costBps<0||costBps>=10000)
    throw Error("资金模拟参数异常");
  const calendar=new Map(index.map((d,i)=>[d.date,i]));
  const series=new Map<string,Map<string,Bar>>();
  const orders=new Map<string,string[]>();
  let last="";
  for(const {date,symbols} of days) {
    if(!calendar.has(date)||date<=last||symbols.length>10||new Set(symbols).size!==symbols.length)
      throw Error("资金模拟信号日期或证券异常");
    last=date;
    orders.set(date,symbols);
    for(const symbol of symbols) {
      if(!limitThreshold(symbol)) throw Error("资金模拟未知板块 "+symbol);
      if(!series.has(symbol)) {
        const rows=bars.get(symbol)??[];
        if(rows.some((b,i)=>i&&rows[i-1].date>=b.date)) throw Error("资金模拟日线错位 "+symbol);
        series.set(symbol,new Map(rows.map(b=>[b.date,b])));
      }
    }
  }

  let cash=1, high=1, drawdown=0, value=1;
  let trades=0, skipped=0, pending=0;
  let positions:Book[]=[];
  const cost=costBps/10000;
  for(let i=0;i<index.length;i++){
    const date=index[i].date, previous=index[i-1]?.date;
    if(!date||date<=previous) throw Error("资金模拟交易日历乱序");
    const signals=orders.get(previous);
    if(signals?.length) {
      // Orders must have been actionable at today's open. Today's close
      // can free capital only for the following session.
      if(positions.length) skipped+=signals.length;
      else {
        const budget=cash/signals.length;
        for(const symbol of signals){
          const limit=limitThreshold(symbol)!;
          const history=series.get(symbol)!;
          const start=history.get(previous), entry=history.get(date);
          if(!start||!entry||!positive(start.close)||!positive(start.volume)||!positive(entry.open)||
            !positive(entry.volume)||entry.open/start.close-1>=limit-1e-12) {
            skipped++;
            continue;
          }
          cash-=budget;
          positions.push({symbol,units:budget/((1+cost)*entry.open),mark:entry.open,due:i+h,limit});
        }
      }
    }

    positions=positions.filter(position=>{
      const bar=series.get(position.symbol)!.get(date);
      if(!bar||!positive(bar.close)||!positive(bar.volume)) return true;
      const blocked=bar.close/position.mark-1<=-position.limit+1e-12;
      position.mark=bar.close;
      if(i<position.due||blocked) return true;
      cash+=position.units*bar.close;
      trades++;
      return false;
    });
    value=positions.reduce((nav,p)=>nav+p.units*p.mark,cash);
    if(!positive(value)) throw Error("资金模拟净值异常");
    onClose?.(date,value);
    high=Math.max(high,value);
    drawdown=Math.max(drawdown,1-value/high);
  }
  const lastOrders=orders.get(index.at(-1)!.date)?.length??0;
  if(positions.length) skipped+=lastOrders;
  else pending+=lastOrders;
  pending+=positions.length;
  const invested=trades+positions.length>0;
  return {net:invested?value-1:null,drawdown:invested?drawdown:null,trades,skipped,pending};
}
