import {capitalRisk} from "./capital-risk.ts";
import {differences,type Difference} from "./model-difference.ts";
import {pairedInterval} from "./contest-metrics.ts";
import type {Horizon,Race,RaceRow,LiveBoost} from "./boost.ts";
import type {Bar} from "./types.ts";
import type {RegimeKey,MarketState} from "./regime-state.ts";

export const capitalNames=["主力与量价","涨停与情绪","两融与龙虎榜","板块联动","全部资金因子","资金组合","原竞赛组合"];
type Frozen={key:RegimeKey;threshold:number|null;selected:boolean};
type Observation={date:string;target:string;key:RegimeKey;rows:RaceRow[]};
const cutoffs=[.52,.55,.58];
const ratio=(x:number,n:number)=>n?x/n:null;
const order=(i:number)=>(a:RaceRow,b:RaceRow)=>b.probs[i]-a.probs[i]||a.symbol.localeCompare(b.symbol);

// No search on the evaluation date. Each prior date has one vote, even if
// an unusually bullish session produced dozens of correlated predictions.
export function learnCutoff(history:Observation[],key:RegimeKey) {
  const recent=history.slice(-120);
  const options=cutoffs.map(cutoff=>{
    let total=0,dates=0,same=0,score=0,local=0;
    for(const day of recent){
      const subset=day.rows.filter(r=>r.probs[5]>=cutoff&&r.up!==null);
      if(!subset.length)continue;
      const rate=subset.filter(r=>r.up).length/subset.length;
      total+=subset.length;dates++;score+=rate;
      if(day.key===key){same++;local+=rate;}
    }
    const pooled=(score+10)/(dates+20);
    const estimate=(local+20*pooled)/(same+20);
    return {cutoff,dates,same,total,estimate,eligible:dates>=10&&total>=40&&estimate>=.52};
  });
  const winner=options.filter(o=>o.eligible).sort((a,b)=>b.estimate-a.estimate||a.cutoff-b.cutoff)[0];
  return {options,threshold:winner?.cutoff??null};
}

export function evaluateCapital(rows:RaceRow[],states:Map<string,MarketState>,first:Map<string,Frozen>,
    h:Horizon,bars:Map<string,Bar[]>) {
  const groups=new Map<string,RaceRow[]>();
  for(const row of rows){
    if(!groups.has(row.date))groups.set(row.date,[]);
    groups.get(row.date)!.push(row);
  }
  const history:Observation[]=[], waiting:Observation[]=[];
  const picks:{date:string;symbols:string[]}[]=[],control:typeof picks=[],top:typeof picks=[];
  const chosen:{n:number;hits:number}[]=[],base:typeof chosen=[];
  let issued=0,selected=0,checked=0,rises=0,refN=0,refHits=0,active=0;
  let last="",due="";
  const latest=rows.at(-1)?.date;
  for(const [date,group] of groups){
    const target=group[0].target;
    const archived=group.map(r=>first.get(date+"/"+r.symbol)).find(Boolean);
    const key=archived?.key??states.get(date)?.key;
    if(!key||date<=last||target<=date||target<=due||group.some(r=>r.target!==target))throw Error("资金验证日期不齐");
    last=date;due=target;
    while(waiting.length&&waiting[0].target<=date)history.push(waiting.shift()!);
    const fit=learnCutoff(history,key);
    const threshold=archived?archived.threshold:fit.threshold;
    const ranked=group.slice().sort(order(5));
    const names=ranked.filter(r=>first.get(date+"/"+r.symbol)?.selected??(threshold!==null&&r.probs[5]>=threshold))
      .map(r=>r.symbol);
    if(date===latest){
      if(waiting.length||!history.length)throw Error("资金模型缺少完整验证期");
      const risk=[15,30].map(cost=>({cost,filtered:capitalRisk(picks,bars,h,cost),all:capitalRisk(top,bars,h,cost),
        reference:capitalRisk(control,bars,h,cost)}));
      return {key,threshold,options:fit.options,names,risk,validated:{issued,selected,checked,rises,active,refN,
        precision:ratio(rises,checked),coverage:ratio(selected,issued),control:ratio(refHits,refN),interval:pairedInterval(chosen,base)},
        comparison:differences(capitalNames,history.flatMap(d=>d.rows))};
    }
    waiting.push({date,target,key,rows:group});
    const k=names.length;
    const peer=group.slice().sort(order(6)).slice(0,k);
    picks.push({date,symbols:names.slice(0,10)});
    top.push({date,symbols:ranked.slice(0,10).map(r=>r.symbol)});
    control.push({date,symbols:peer.slice(0,10).map(r=>r.symbol)});
    const count=(rs:RaceRow[])=>({n:rs.filter(r=>r.up!==null).length,hits:rs.filter(r=>r.up).length});
    const picksToday=new Set(names);
    const a=count(group.filter(r=>picksToday.has(r.symbol))),b=count(peer);
    issued+=group.length;selected+=k;active+=Number(k>0);
    checked+=a.n;rises+=a.hits;refN+=b.n;refHits+=b.hits;
    chosen.push(a);base.push(b);
  }
  throw Error("资金回放为空");
}
export type CapitalPeriod=Omit<Race,"signals">&ReturnType<typeof evaluateCapital>&{
  signals:(Race["signals"][number]&{selected:boolean;flow:number|null;lag:number;streak:number;limit:number;
    broken:boolean;institutions:number;leader:boolean})[];comparison:Difference;
};
export type CapitalSnapshot={version:"B4";asOf:string;periods:CapitalPeriod[];warnings:string[];
  sources:{kind:string;count:number;stocks:number;first:string;latest:string;history:number}[];
  actual?:Record<Horizon,LiveBoost&{selected:number;checked:number;rises:number}>};
