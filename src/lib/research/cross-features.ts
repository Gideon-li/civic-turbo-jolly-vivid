import type { Calendar, Point } from "./contest.ts";
import { chartLayers } from "./chart-layers.ts";
import { ranks } from "./cross-metrics.ts";
import type { Bar } from "./types.ts";

export type CrossRow = {
  symbol:string; date:string; target:string; groups:number[][]; excess:number|null; momentum:number;
};

export const crossNames = ["价量趋势","短线反转","风险防御","资金行为","政策与新闻","分层排盘"];
export const crossColumns = [
  ["二十日动量","十日动量","前十五日动量","五日均线相对二十日","五日量能相对前十五日","二十日上涨占比"],
  ["单日反转","三日反转","跳空回补","日内反转","收盘距日高","收盘距五日高"],
  ["二十日波动","下行波动","最大回撤","最差单日收益","市场贝塔","非系统性波动"],
  ["主力滞后期","主力净占比","主力覆盖","五期均值","连续流入","连续流出","近五期上榜数","近十期上榜数",
    "近五期机构净额","近十期机构净额","同行资金覆盖","同行资金均值","同行资金变化","相对同行强度","融资与主力交互","融资净占比","融资可用"],
  ["行业政策数","行业政策倾向","行业新闻数","行业新闻倾向","个股新闻数","个股新闻倾向","行业热度","公告数",
    "公告倾向","行业政策与全国交互","行业新闻与市场交互","政策热度","政策倾向","全市场新闻倾向"],
  ["内外合成","合成与底分强度","合成与流年强度","合成与八字强度","合成与紫微强度","合成与外部强度"],
];

// Ranking would amplify even a tiny joint score back to a full +/-1.
// Keep every chart interaction bounded by the joint signal's magnitude.
const unranked = [0,0,0,2,3,6];
const mean = (xs:number[])=>xs.reduce((a,b)=>a+b,0)/xs.length;
const rms = (xs:number[])=>Math.sqrt(mean(xs.map(x=>x*x)));
const positive = (v:number)=>Number.isFinite(v)&&v>0;
const traded = (b:Bar|undefined)=>!!b&&positive(b.close)&&positive(b.volume);
const day = (s:string)=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&
  new Date(s).toISOString().slice(0,10)===s;

function checked(map:Map<string,number[][]>,key:string,widths:number[]){
  const groups=map.get(key);
  if(!groups||groups.length!==widths.length||widths.some((n,i)=>
    groups[i]?.length!==n||!Array.from(groups[i]).every(Number.isFinite))) throw Error("横截面因子错位 "+key);
  return groups;
}

// Only the label may inspect a later price. A suspension in the window
// leaves an unknown outcome, never a return to a substituted later date.
function outcome(series:Bar[],t:number,index:Bar[],start:number,end:number|undefined){
  if(end===undefined)return null;
  for(let j=start+1;j<=end;j++){
    const b=series[t+j-start];
    if(b?.date!==index[j].date||!traded(b)||!traded(index[j]))return null;
  }
  return series[t+end-start].close/series[t].close-index[end].close/index[start].close;
}

function priceGroups(series:Bar[],t:number,index:Bar[],at:Map<string,number>){
  // Momentum uses the last 20 traded stock periods. Beta and residual risk
  // require consecutive market sessions on both sides of each observation.
  const history=series.slice(t-20,t+1);
  const closes=history.map(b=>b.close), volumes=history.slice(1).map(b=>b.volume);
  const stock:number[]=[],market:number[]=[],returns:number[]=[];
  let peak=closes[0],drawdown=0;
  for(let i=0;i<history.length;i++){
    const b=history[i],j=at.get(b.date);
    if(j===undefined||!traded(b)||!positive(b.high)||b.high<b.close||(i&&history[i-1].date>=b.date))
      throw Error("横截面历史行情错位");
    if(!i)continue;
    const ret=b.close/closes[i-1]-1;
    returns.push(ret);
    peak=Math.max(peak,b.close);
    drawdown=Math.max(drawdown,1-b.close/peak);
    if(index[j-1]?.date===history[i-1].date){
      market.push(index[j].close/index[j-1].close-1);
      stock.push(ret);
    }
  }
  const {open,close,high,low}=history[20];
  if(!positive(open)||!positive(low)||high<open||low>Math.min(open,close)||stock.length<2)
    throw Error("横截面价格或风险观测不足");
  const mu=mean(returns),mx=mean(market),my=mean(stock);
  const variance=mean(market.map(x=>(x-mx)**2));
  const beta=variance>1e-14?mean(market.map((x,i)=>(x-mx)*(stock[i]-my)))/variance:0;
  return [
    [close/closes[0]-1,close/closes[10]-1,closes[15]/closes[0]-1,mean(closes.slice(-5))/mean(closes.slice(1))-1,
      mean(volumes.slice(-5))/mean(volumes.slice(0,15)),returns.filter(x=>x>0).length/20],
    [1-close/closes[19],1-close/closes[17],1-open/closes[19],1-close/open,high===low?.5:(high-close)/(high-low),
      1-close/Math.max(...history.slice(-5).map(b=>b.high))],
    [rms(returns.map(x=>x-mu)),rms(returns.map(x=>Math.min(x,0))),drawdown,Math.min(...returns),beta,
      rms(market.map((x,i)=>stock[i]-my-beta*(x-mx)))],
  ];
}

export function crossFeatures(batches:Point[][],bars:Map<string,Bar[]>,capital:Map<string,number[][]>,
    intel:Map<string,number[][]>,calendar:Calendar):CrossRow[][]{
  const index=bars.get("sh000300");
  if(!index?.length||!batches.length||index.some((b,i)=>!day(b.date)||!positive(b.close)||(i&&index[i-1].date>=b.date)))
    throw Error("横截面沪深300日历异常");
  const at=new Map(index.map((b,i)=>[b.date,i]));
  let previous="",due="";
  return batches.map(batch=>{
    const date=batch[0]?.date,target=batch[0]?.target,ref=batch[0]?.ref;
    const start=at.get(date),end=at.get(target);
    if(start===undefined||!traded(index[start])||date<=previous||!day(target)||target<=date||target<=due||
       !day(ref)||ref<=date||(end===undefined&&target<=index[index.length-1].date)||
       new Set(batch.map(p=>p.symbol)).size!==batch.length)throw Error("横截面批次或目标日期异常");
    previous=date;due=target;
    const rows=batch.map(p=>{
      const {symbol,t}=p,series=bars.get(symbol),key=date+"/"+symbol;
      if(p.date!==date||p.target!==target||p.ref!==ref||!series||!Number.isInteger(t)||t<20||
         series[t]?.date!==date||symbol==="sh000300")throw Error("横截面证券日期错位 "+key);
      const groups=priceGroups(series,t,index,at),momentum=groups[0][0];
      // Omit all price/volume flags from B4 and B2's price-dependent heat
      // interactions. Each alternative model has its own information set.
      const [flow,,credit,peers]=checked(capital,key,[12,12,12,12]);
      const [policy,news,heat,ann]=checked(intel,key,[12,15,6,5]);
      const financing=Math.tanh(credit[1]*100);
      const {b,z,annual,base,q,combined}=chartLayers(calendar[ref],symbol);
      groups.push(
        [...flow.slice(0,6),credit[5],credit[6],credit[8],credit[9],peers[6],peers[7],peers[10],peers[11],
          financing*flow[1],financing,Number(credit[0]>=0)],
        [policy[5],policy[7],news[5],news[7],news[10],news[12],heat[3],ann[0],ann[2],
          policy[7]*policy[2],news[7]*news[2],Math.tanh(policy[1]/10),Math.tanh(policy[2]),Math.tanh(news[2])],
        [combined,...[base,annual,b,z,q].map(v=>combined*Math.abs(v))],
      );
      if(groups.some((g,i)=>g.length!==crossColumns[i].length||!g.every(Number.isFinite)))
        throw Error("横截面特征异常 "+key);
      return {date,target,symbol,groups,momentum,excess:outcome(series,t,index,start,end)};
    });
    for(let g=0;g<crossColumns.length;g++){
      for(let j=0;j<crossColumns[g].length-unranked[g];j++){
        const order=ranks(rows.map(r=>r.groups[g][j]));
        rows.forEach((r,i)=>{r.groups[g][j]=(2*order[i]-rows.length-1)/Math.max(1,rows.length-1);});
      }
    }
    return rows;
  });
}
