import { CALIBRATION_UNIVERSE } from "./calibration-universe.ts";
import type { Point } from "./contest.ts";
import { limitThreshold } from "./trade-study.ts";
import type { Bar } from "./types.ts";

export type CapitalEvent = {
  kind:"flow"|"margin"|"billboard"; symbol:string; date:string; available:string; value:number; history:boolean;
};

export const capitalColumns = [
  ["资金滞后期","最近净占比","近五期观测数","近五期均值","连续净流入","连续净流出","净流入价跌","净流出价涨","五日量比","放量下跌","缩量上涨","收盘位置加权量比"],
  ["疑似涨停","疑似跌停","疑似炸板","连续涨停","连续跌停","五日涨停数","五日炸板数","样本涨停率","样本跌停率","触板未封比例","样本连板率","放量上涨占比"],
  ["融资滞后期","融资净买入占比","融资观测数","融资平均净占比","融资连续净买入","近五期上榜数","近十期上榜数","最近上榜间隔","近五期净额","近十期净额","近十期净买入次数","近十期净卖出次数"],
  ["同行数","五日行业领先","相对同行五日收益","同向同行占比","同行放量占比","同行触板率","同行资金覆盖","同行近五日净占比","同行净流入占比","同行轮动覆盖","同行资金变化","相对同行资金强度"],
] as const;

const industries=new Map(CALIBRATION_UNIVERSE.map(s=>[s.symbol,s.industry]));
const validDate=(s:string)=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const mean=(xs:number[])=>xs.reduce((a,b)=>a+b,0)/(xs.length||1);
const present=(v:number|undefined):v is number=>v!==undefined;
function streak(values:(number|undefined)[],sign:number) {
  let n=0;
  for(const v of values){ if(v===undefined||v*sign<=0) break; n++; }
  return n;
}

// Index by the original trading date. A late release can become usable only
// inside the original window, never as today's flow or as an imputed zero.
function eventIndex(events: CapitalEvent[]) {
  const index=new Map<string,CapitalEvent>();
  for(const e of events){
    const id=e.kind+"/"+e.symbol+"/"+e.date;
    if(!["flow","billboard","margin"].includes(e.kind)||!validDate(e.date)||!validDate(e.available)||
      e.available<e.date||!Number.isFinite(e.value)||typeof e.history!=="boolean"||
      (e.kind==="flow"&&Math.abs(e.value)>1)||
      (e.kind==="margin"?e.symbol!=="market":!industries.has(e.symbol))||index.has(id))
      throw Error("资金事件无效或重复 "+id);
    index.set(id,e);
  }
  return (kind:CapitalEvent["kind"],symbol:string,days:string[])=>days.map(d=>{
    const record=index.get(kind+"/"+symbol+"/"+d);
    return record&&record.available<=days[0]?record.value:undefined;
  });
}

function measure(row:Point,series:Bar[]|undefined,days:string[],read:ReturnType<typeof eventIndex>) {
  const {symbol,t}=row,industry=industries.get(symbol),limit=limitThreshold(symbol);
  if(!industry||!limit||!series||!Number.isInteger(t)||t<10) throw Error("资金行情不足 "+symbol);
  const bars=days.map((date,i)=>{
    const b=series[t-i];
    if(b?.date!==date||![b.open,b.close,b.low,b.high,b.volume].every(v=>v>0&&Number.isFinite(v))
      ||b.low>Math.min(b.close,b.open)||b.high<Math.max(b.close,b.open)) throw Error("资金行情错位 "+symbol+" "+date);
    return b;
  });
  const daily=bars.slice(0,5).map((b,i)=>b.close/bars[i+1].close-1);
  const flags=daily.map(v=>v>=limit-1e-12?1:v<=-limit+1e-12?-1:0);
  const breaks=daily.map((_,i)=>Number(flags[i]!==1&&bars[i].high/bars[i+1].close-1>=limit-1e-12));
  const up=Number(flags[0]===1), down=Number(flags[0]===-1);
  const chain=streak(flags,1);
  const limits=[up,down,breaks[0],chain,streak(flags,-1),flags.filter(v=>v===1).length,breaks.filter(Boolean).length];

  const flow=read("flow",symbol,days);
  const lag=flow.slice(0,2).findIndex(present);
  const share=flow[lag]??0;
  const last=flow.slice(Math.max(0,lag),Math.max(0,lag)+5);
  const observed=last.filter(present);
  const {close,high,low,volume}=bars[0];
  const ratio=volume/mean(bars.slice(1,6).map(b=>b.volume));
  const capital=[lag,share,observed.length,mean(observed),streak(last,1),streak(last,-1),
    Number(share>0&&daily[lag]<0),Number(share<0&&daily[lag]>0),ratio,
    Number(ratio>1&&daily[0]<0),Number(ratio<1&&daily[0]>0),high===low?0:ratio*(2*close-high-low)/(high-low)];
  const bill=read("billboard",symbol,days).slice(0,10);
  const recent=bill.slice(0,5).filter(present),all=bill.filter(present);
  const net=(xs:number[])=>Math.asinh(xs.reduce((s,x)=>s+x,0)/1e6);
  const board=[recent.length,all.length,bill.findIndex(present),net(recent),net(all),
    all.filter(v=>v>0).length,all.filter(v=>v<0).length];
  // Two common non-overlapping windows, both ending before the issue day.
  // Comparing the same five observations per peer prevents coverage shifts
  // from masquerading as a rotation in capital.
  const current=flow.slice(1,6).filter(present),prior=flow.slice(6,11).filter(present);
  return {symbol,industry,capital,limits,board,up,down,broken:breaks[0],chain,ratio,
    day:daily[0],week:close/bars[5].close-1,
    flow:current.length===5?mean(current):undefined,
    shift:current.length===5&&prior.length===5?mean(current)-mean(prior):undefined};
}

type Member=ReturnType<typeof measure>;
function sector(m:Member,group:Member[]) {
  const peers=group.filter(p=>p!==m&&p.industry===m.industry);
  const flows=peers.map(p=>p.flow).filter(present),shifts=peers.map(p=>p.shift).filter(present);
  const pct=(fn:(p:Member)=>boolean)=>peers.filter(fn).length/(peers.length||1);
  return [peers.length,Number(peers.length>0&&peers.every(p=>m.week>=p.week)),
    peers.length?m.week-mean(peers.map(p=>p.week)):0,pct(p=>Math.sign(p.day)===Math.sign(m.day)),
    pct(p=>p.ratio>1),pct(p=>!!(p.up||p.broken)),flows.length,mean(flows),
    flows.filter(x=>x>0).length/(flows.length||1),shifts.length,mean(shifts),
    m.flow!==undefined&&flows.length?m.flow-mean(flows):0];
}

export function capitalFeatures(batches:Point[][],bars:Map<string,Bar[]>,events:CapitalEvent[]):Map<string,number[][]> {
  const index=bars.get("sh000300");
  if(!index||!batches.length) throw Error("缺少资金特征交易日历");
  const at=new Map(index.map((b,i)=>[b.date,i]));
  const result=new Map<string,number[][]>(),read=eventIndex(events);
  let previous="";
  for(const batch of batches){
    const date=batch[0]?.date,k=at.get(date);
    if(k===undefined||k<10||date<=previous||!validDate(date)||batch.some(p=>p.date!==date)||
      new Set(batch.map(r=>r.symbol)).size!==batch.length) throw Error("资金横截面重复或日期错位");
    previous=date;
    const days=index.slice(k-10,k+1).reverse().map(b=>b.date);
    if(days.some((d,i)=>!validDate(d)||(i&&d>=days[i-1]))) throw Error("交易日历错位");
    const credit=read("margin","market",days),lag=credit.slice(0,3).findIndex(present);
    const last=credit.slice(Math.max(0,lag),Math.max(0,lag)+5),observed=last.filter(present);
    const margin=[lag,credit[lag]??0,observed.length,mean(observed),streak(last,1)];
    const members=batch.map(p=>measure(p,bars.get(p.symbol),days,read));
    const ordered=members.slice().sort((a,b)=>a.symbol.localeCompare(b.symbol));
    const n=members.length,up=members.filter(p=>p.up).length,broken=members.filter(p=>p.broken).length;
    const mood=[up/n,members.filter(p=>p.down).length/n,broken/(up+broken||1),
      members.filter(p=>p.chain>=2).length/n,members.filter(p=>p.day>0&&p.ratio>1).length/n];
    for(const m of members){
      const groups=[m.capital,[...m.limits,...mood],[...margin,...m.board],sector(m,ordered)];
      if(groups.some((g,i)=>g.length!==capitalColumns[i].length||!g.every(Number.isFinite))) throw Error("资金特征异常");
      result.set(date+"/"+m.symbol,groups);
    }
  }
  return result;
}
