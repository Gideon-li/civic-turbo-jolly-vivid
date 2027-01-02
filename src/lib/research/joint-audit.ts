import {jointTargets,type JointDay} from "./joint-fit.ts";
import type {Bar} from "./types.ts";
import type {Horizon} from "./boost.ts";

function counter(){
  let n=0,hits=0,yes=0,loss=0;
  return {
    add(p:number,event:boolean){
      n++;
      hits+=Number((p>=.5)===event);
      yes+=Number(event);
      loss+=(p-Number(event))**2;
    },
    result:()=>({n,hits,yes,brier:n?loss/n:null}),
  };
}

// Score the market once per day, even if every security is suspended.
// No ranking, exit rule or execution filter is used to discard predictions.
export function jointAudit(days:JointDay[],bars:Map<string,Bar[]>,h:Horizon){
  const target=jointTargets(bars,h);
  const market=counter(),relative=counter(),up=counter(),top=counter();
  const raw=counter(),base=counter();
  const symbols=new Map<string,ReturnType<typeof counter>>();
  const recent=[];
  for(const day of days){
    const index=target(day.date,"sh000300");
    if(!index)continue;
    market.add(day.market,index.index>0);
    if(day.blend){
      raw.add(day.blend.raw,index.index>0);
      base.add(day.blend.base,index.index>0);
    }
    const leaders=new Set([...day.stocks].sort((a,b)=>b.up-a.up||a.symbol.localeCompare(b.symbol))
      .slice(0,10).map(r=>r.symbol));
    let n=0,hits=0,positive=0;
    for(const s of day.stocks){
      const f=target(day.date,s.symbol);
      if(!f)continue;
      const win=f.net>0;
      relative.add(s.relative,f.gross>f.index);
      up.add(s.up,win);
      if(leaders.has(s.symbol))top.add(s.up,win);
      const stock=symbols.get(s.symbol)??counter();
      stock.add(s.up,win);
      symbols.set(s.symbol,stock);
      n++;
      hits+=Number((s.up>=.5)===win);
      positive+=Number(win);
    }
    recent.push({date:day.date,due:index.due,p:day.market,realized:index.index,n,hits,positive});
  }
  return {market:market.result(),raw:raw.result(),base:base.result(),relative:relative.result(),up:up.result(),top:top.result(),
    symbols:Object.fromEntries([...symbols].map(([s,c])=>[s,c.result()])),recent:recent.slice(-8).reverse()};
}
