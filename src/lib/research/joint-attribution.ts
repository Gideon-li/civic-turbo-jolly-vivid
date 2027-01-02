import type {Bar} from "./types.ts";
import type {Horizon} from "./boost.ts";
import {wantsSale,type ExitDecision} from "./exit-race.ts";
import type {fitExits} from "./exit-model.ts";
import {adaptiveLimits,profitBook,type ExitContext,type Fill} from "./profit-book.ts";
import {grade,type EntryPool} from "./profit-race.ts";

type Book=ReturnType<typeof profitBook>;

// Match by actual entry session and symbol. The previous benchmark session
// is the unique issue date. An open trade is an entry, never a missed fill.
function entries(book:Book){
  return new Set([...book.fills,...book.positions].map(p=>p.entry+"/"+p.symbol));
}

/** Compare C4's independent sell account with its dynamic account. This is
 * an ordered, retrospective attribution, never a feature for strategy choice.
 * Replaying the issued orders preserves capacity, blocked sales, terminal
 * marks and compounding. Different exits can free cash for different entries.
 */
export function explainExits(pools:EntryPool[],bars:Map<string,Bar[]>,h:Horizon,
    tape:Map<string,ExitDecision>,dynamic:Book,model:Book,predict:ReturnType<typeof fitExits>){
  const market=bars.get("sh000300")!;
  const calendar=new Map(market.map((b,i)=>[b.date,i]));
  const byDate=new Map(pools.map(p=>[p.date,p]));
  const decisions=[...tape.values()].sort((a,b)=>a.date.localeCompare(b.date));
  const sell=(c:ExitContext)=>wantsSale(predict(c.symbol,c.date,c.entry));
  const flat=(symbol:string,fraction:number)=>({symbol,fraction,stop:null,take:null});
  const replay=(resize:boolean)=>profitBook(decisions.map(d=>{
    const pool=byDate.get(d.date);
    if(!pool||d.h!==h)throw Error("归因缺少对应周期的候选");
    return {date:d.date,orders:d.orders.map(o=>{
      const pick=pool.orders.find(p=>p.symbol===o.symbol);
      if(!pick)throw Error("归因指令与候选不符");
      return flat(o.symbol,resize?o.fraction:pick.fraction);
    })};
  }),bars,h,15,undefined,sell);

  const accounts=[model,replay(false),replay(true),dynamic];
  const labels=["独立卖出","仅保留动态选股","改用动态仓位","改用动态退出"];
  const steps=accounts.map((book,i)=>{
    const end=book.marks.at(-1)!.nav;
    return {label:labels[i],net:end-1,delta:i?end-accounts[i-1].marks.at(-1)!.nav:0,trades:book.fills.length};
  });

  // The i3 eligibility test uses the full shadow history (including warmup),
  // whereas the four test accounts above start flat on the comparison date.
  const plans=pools.map(p=>({date:p.date,orders:p.orders.map(o=>flat(o.symbol,o.fraction))}));
  const base=profitBook(plans,bars,h,15,undefined,sell);
  const stress=profitBook(plans,bars,h,30,undefined,sell);
  const grades=new Map<string,string>();
  function cause({date,symbol}:Fill){
    const d=tape.get(date);
    if(!d)throw Error("归因缺少动态决策");
    if(d.orders.some(o=>o.symbol===symbol))return "已发指令但未成交";
    const i=calendar.get(date)!;
    if(dynamic.marks[i].open)return "已有持仓";
    if(d.reason==="回撤触发暂停")return d.reason;
    if(d.choice===null){
      if(!grades.has(date)){
        const from=market[Math.max(calendar.get(pools[0].date)!,i-119)].date;
        grades.set(date,grade(base,stress,from,date).reason);
      }
      return "无策略通过 · 独立卖出"+grades.get(date);
    }
    const mode=d.choice%5;
    if((mode===2||mode===4)&&!adaptiveLimits(bars.get(symbol)??[],date,h,byDate.get(date)!.key))
      return "自适应止损数据不足";
    // A single rejected stock can coexist with accepted names on the same day.
    return "校准后盈利概率不足";
  }
  const issued=entries(dynamic),reference=entries(model);
  const missed=model.fills.filter(f=>!issued.has(f.entry+"/"+f.symbol)).map(f=>({
    date:f.date,symbol:f.symbol,entry:f.entry,exit:f.exit,net:f.net,reason:cause(f),
  }));
  const extra=dynamic.fills.filter(f=>!reference.has(f.entry+"/"+f.symbol)).length;
  const groups=new Map<string,{count:number;wins:number;losses:number;sum:number}>();
  for(const {reason,net} of missed){
    const group=groups.get(reason)??{count:0,wins:0,losses:0,sum:0};
    group.count++;
    group.wins+=Number(net>0);
    group.losses+=Number(net<0);
    group.sum+=net;
    groups.set(reason,group);
  }
  const reasons=[...groups].map(([reason,{count,wins,losses,sum}])=>({reason,count,wins,losses,mean:sum/count}))
    .sort((a,b)=>b.count-a.count);
  const examples=missed.filter(f=>f.net>0).sort((a,b)=>b.net-a.net).slice(0,5);
  return {gap:steps[3].net-steps[0].net,steps,paired:model.fills.length-missed.length,missed:missed.length,
    extra,reasons,examples};
}
