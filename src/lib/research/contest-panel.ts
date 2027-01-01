import {CALIBRATION_UNIVERSE as stocks} from "./calibration-universe.ts";
import {contestBaseline} from "./forecast.ts";
import {marketSessions} from "./market-study.ts";
import type {Point,Period} from "./contest.ts";
import type {Bar} from "./types.ts";

const bound=(v:number)=>Math.max(-1,Math.min(1,v));
type Price=Pick<Bar,"date"|"close"|"volume">;
export type Months=Record<string,Price[]>;
const boardName=(name:string)=>name==="沪市"?"沪市主板":name;
const change=(a:number,b:number)=>a/b-1;
// SSE notice of 2026-12-23. Only projected dates use this list. Settlement
// always follows the actual benchmark bars, including unscheduled closures.
// https://www.sse.com.cn/disclosure/announcement/general/c/c_20261223_10841920.shtml
const holidays2027 = new Set(["01-01","02-05","02-08","02-09","02-10","02-11","02-12",
  "04-05","05-03","05-04","05-05","06-09","09-15","10-01","10-04","10-05","10-06","10-07"].map(d=>"2027-"+d));

export function projectedDate(date:string,h:number,closed:string[]=[]){
  let stamp=Date.parse(date);
  if(!Number.isFinite(stamp)||![1,2,3,4,5].includes(h)) throw Error("预测日期无效");
  while(h>0){
    stamp+=86400000;
    const d=new Date(stamp);
    const day=d.toISOString().slice(0,10);
    if(![0,6].includes(d.getUTCDay())&&!closed.includes(day)&&!(date>="2026-12-23"&&holidays2027.has(day))) h--;
  }
  return new Date(stamp).toISOString().slice(0,10);
}

export function dailyPanel(series:Map<string,Bar[]>,closed:string[]=[]){
  const index=series.get("sh000300")!;
  const universe=stocks.flatMap(stock=>{
    const bars=series.get(stock.symbol);
    const bench=series.get(stock.board==="创业板"?"sz399006":stock.board==="科创板"?"sh000688":"sh000300");
    if(!bars||!bench||bars.length<165) return [];
    const baseline=contestBaseline(bars,bench);
    return [{...stock,bars,baseline,at:new Map(bars.map((b,i)=>[b.date,i]))}];
  });
  const sessions=marketSessions(index,universe,stocks.length);
  const lookup=new Map(universe.map(s=>[s.symbol,s]));
  const days=new Map(index.map((b,i)=>[b.date,i]));
  const result=new Map<Period,Point[][]>();
  for(const h of [1,3,5] as const) {
    const batches:Point[][]=[];
    for(const [date,s] of sessions) {
      const idx=days.get(date)!+h;
      const ref=index[idx]?.date??projectedDate(index.at(-1)!.date,idx-index.length+1,closed);
      const batch:Point[]=[];
      for(const m of s.members){
        const stock=lookup.get(m.symbol)!;
        const t=stock.at.get(date)!;
        const baseline=stock.baseline.find(b=>b.h===h)!.daily[t];
        if(!baseline) continue;
        const bars=stock.bars,close=bars[t].close,day=bars[t],future=bars[t+h];
        const x=[1,(baseline-.5)*8,m.day*20,(m.week-s.week)*12,m.volume-1,
          2*s.breadth-1,s.month*8,(close-day.open)/day.open*25].map(bound);
        batch.push({date,ref,target:ref,symbol:m.symbol,board:boardName(stock.board),regime:s.regime,t,
          baseline,x,up:future?.date===ref?future.close>close:null,
          move:future?.date===ref?change(future.close,close):null});
      }
      if(batch.length>=stocks.length*.8) batches.push(batch);
    }
    result.set(h,batches);
  }
  return result;
}

function key(d:string){return d.slice(0,7);}
function firstNext(d:string){
  return new Date(Date.UTC(+d.slice(0,4),+d.slice(5,7),1)).toISOString().slice(0,10);
}

export function longPanel(series:Months,h:"month"|"year",listings:Record<string,{listingDate:string}>) {
  const index=series.sh000300;
  const pool=stocks.map(s=>{
    const bars=series[s.symbol];
    return {...s,bars,at:new Map(bars.map((b,i)=>[key(b.date),i]))};
  });
  const batches:Point[][]=[];
  const annual=h==="year";
  for(let i=12;i<index.length;i++){
    const date=index[i].date;
    if(annual&&date.slice(5,7)!=="12") continue;
    const ref=firstNext(date);
    const due=annual?ref.slice(0,4)+"-12":key(ref);
    const target=index.find(b=>key(b.date)===due)?.date??
      new Date(Date.UTC(+due.slice(0,4),+due.slice(5,7),0)).toISOString().slice(0,10);
    const market=change(index[i].close,index[i-3].close);
    const regime=market>.05?"偏强":market<-.05?"偏弱":"震荡";
    const group:Point[]=[];
    for(const {symbol,board,bars,at} of pool){
      const t=at.get(key(date));
      if(t===undefined||t<12||bars[t].date!==date||bars[t-12].date<listings[symbol].listingDate||
         key(bars[t-12].date)!==key(index[i-12].date)) continue;
      const close=bars[t].close;
      const move=(n:number)=>change(close,bars[t-n].close);
      let increases=0;
      for(let k=t-11;k<=t;k++) increases+=Number(bars[k].close>bars[k-1].close);
      const baseline=(increases+6)/24;
      const volume=bars.slice(t-6,t).reduce((s,v)=>s+v.volume,0)/6;
      const x=[1,(baseline-.5)*4,move(1)*6,(move(3)-market)*4,bars[t].volume/volume-1,
        move(12)*2,market*4,move(6)*3].map(bound);
      const j=at.get(due);
      group.push({symbol,board:boardName(board),regime,t,date,ref,target,baseline,x,
        up:j!==undefined&&bars[j].date===target?bars[j].close>close:null,
        move:j!==undefined&&bars[j].date===target?change(bars[j].close,close):null});
    }
    batches.push(group);
  }
  return batches;
}
