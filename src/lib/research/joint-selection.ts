import {CALIBRATION_UNIVERSE} from "./calibration-universe.ts";
import {adaptiveLimits, type profitBook} from "./profit-book.ts";
import {accountStats} from "./profit-fit.ts";
import type {EntryPool} from "./profit-race.ts";
import type {Bar} from "./types.ts";
import type {Horizon} from "./boost.ts";
import type {ExitDecision} from "./exit-race.ts";
import type {JointDay} from "./joint-fit.ts";

type Book=ReturnType<typeof profitBook>;
type Orders=ExitDecision["orders"];
const sectors=new Map(CALIBRATION_UNIVERSE.map(s=>[s.symbol,s.industry]));
// One control and five challengers. Exit codes retain C4 semantics.
export const policies=[3,3,3,3,4,1] as const;

export function jointOrders(i:number,day:JointDay,pool:EntryPool,bars:Map<string,Bar[]>,h:Horizon):Orders {
  if(pool.date!==day.date||!Number.isInteger(i)||policies[i]===undefined)throw Error("联合策略日期或编号错误");
  if(i===0)return pool.orders.map(o=>{
    if(o.probability===null)throw Error("对照组缺少盈利概率");
    return {symbol:o.symbol,fraction:o.fraction,stop:null,take:null,raw:o.probability,p:o.probability};
  });
  if(day.n<40)return [];
  const relative=i===1;
  const sorted=day.stocks.filter(s=>s.relative>.5&&(relative||s.up>.5&&s.edge>0))
    .sort((a,b)=>(relative?b.relative-a.relative:b.up-a.up||b.edge-a.edge)||a.symbol.localeCompare(b.symbol));
  const budget=pool.key==="bear"?.3:pool.key==="bull"?.8:.6;
  const scale=i===3||i===4?Math.max(.25,Math.min(1,.75+2*(day.market-.5))):1;
  const used=new Set<string>(),orders:Orders=[];
  for(const s of sorted){
    const industry=sectors.get(s.symbol);
    if(!industry)throw Error("联合建模股票缺少行业");
    if(used.has(industry))continue;
    const limits=i===4?adaptiveLimits(bars.get(s.symbol)??[],day.date,h,pool.key):{stop:null,take:null};
    if(!limits)continue;
    used.add(industry);
    const fraction=Math.min(budget*scale/5,limits.stop ? .006/limits.stop : 1);
    orders.push({...limits,symbol:s.symbol,raw:s.up,p:s.up,fraction});
    if(orders.length===5)break;
  }
  return orders;
}

// Evaluate the strategy only on dates when its own entry gate was actually
// open. Use an independent account that keeps trading even during suspension.
export function gateEvidence(shadow:Book,from:string,date:string){
  const {net,drawdown,trades}=accountStats(shadow.marks,shadow.fills,from,date);
  const dates=new Set(shadow.fills.filter(f=>f.exit>=from&&f.exit<=date).map(f=>f.date)).size;
  const enough=dates>=5&&trades>=15;
  const scale=drawdown>=.08||enough&&net<=0?0:enough?1:.25;
  return {net,drawdown,trades,dates,scale};
}

export function jointGrade(i:number,base:Book,hard:Book,from:string,recent:string,date:string){
  const stats=accountStats(base.marks,base.fills,from,date);
  const stress=accountStats(hard.marks,hard.fills,from,date).net;
  const short=accountStats(base.marks,base.fills,recent,date);
  const dates=new Set(base.fills.filter(f=>f.exit>=from&&f.exit<=date).map(f=>f.date)).size;
  // Scale the shorter return to the same horizon, without letting a recent
  // upswing rescue a strategy that failed the full-window cost test.
  const value=.45*stats.net+.35*stress+.20*short.net*stats.days/short.days-.55*stats.drawdown;
  const score=value*dates/(dates+15);
  const reason=stats.days<60||dates<10||stats.trades<30?"样本不足":stats.net<=0?"扣费亏损":
    stress<=0?"加倍成本亏损":stats.drawdown>.15?"回撤超限":score<=0?"风险调整后不足":"通过";
  return {i,dates,score,reason,passed:reason==="通过",stress,recent:short.net,...stats};
}

type Rank=Pick<ReturnType<typeof jointGrade>,"i"|"score"|"passed"> & {available:boolean};
export function elect(board:Rank[],prior:number|null){
  const ranked=board.filter(b=>b.passed&&b.available).sort((a,b)=>b.score-a.score||a.i-b.i);
  const old=ranked.find(t=>t.i===prior);
  const best=ranked[0];
  if(!best)return null;
  // A weak or inactive incumbent never blocks a viable challenger.
  return old&&best.score-old.score<.01?old.i:best.i;
}
