import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Link} from "@tanstack/react-router";
import {Button} from "@/components/ui/button";
import {StockBoost} from "@/components/boost-panel";
import {StockRegime} from "@/components/regime-panel";
import {StockCapital} from "@/components/capital-panel";
import {StockProfit} from "@/components/profit-panel";
import {StockSelect} from "@/components/select-panel";
import {StockCross} from "@/components/cross-panel";
import {DifferencePanel} from "@/components/difference-panel";
import {cn} from "@/lib/utils";
import {periods,type Period} from "@/lib/research/contest";
import {modelNames,calendarNames,hourNames,type Totals,type Individual} from "@/lib/research/individual";
import {fetchIndividual} from "@/lib/research/contest-api";

type Data=Awaited<ReturnType<typeof fetchIndividual>>;
const pct=(v:number|null)=>v===null?"—":(v*100).toFixed(2)+"%";
const rate=(v?:Totals)=>v?.n?pct(v.hits/v.n):"—";
const count=(v?:Totals)=>v?.n?v.hits+" / "+v.n:"暂无样本";
const time=(v:Period)=>v==="year"?"自然年":v==="month"?"自然月":v+" 日";
const row="flex flex-wrap items-center justify-between gap-2";
const small="text-xs leading-relaxed text-steel";
const cell="text-xs text-steel";
const grid="grid grid-cols-[1.15fr_1fr_1fr_1fr] items-center gap-x-1 py-3 text-right text-sm tabular lg:grid-cols-[1.3fr_repeat(5,1fr)]";
const wrap="grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5";

export function IndividualPanel({symbol,period}:{symbol:string;period?:Period}){
 const [selected,setSelected]=useState<Period|0>(1);
 const h=period??selected;
 const q=useQuery({queryKey:["individual-research",symbol],queryFn:()=>fetchIndividual({data:symbol}),
   retry:1,refetchInterval:q=>q.state.data?.running?4000:60000});
 const d=q.data;
 const item=d?.panel?.periods.find(x=>x.h===h);
 return <section className={wrap} aria-label="个股模型跟踪" id="individual">
  <div className={row}>
   <h2 className="text-lg font-medium">个股模型跟踪</h2>
   {d&&<span className={small}>{d.local?"本机训练":"固定回测"} · 行情截至 {d.latest}</span>}
  </div>
  {!period&&<div className="flex flex-wrap gap-1" role="group" aria-label="个股预测周期">{[...periods,0 as const].map(v=>
   <Button className="h-11 px-2 sm:px-3" key={v} aria-pressed={h===v} variant={h===v?"default":"ghost"} onClick={()=>setSelected(v)}>
    {v?time(v):"分时"}</Button>)}</div>}
  {q.isPending&&<p className={small} role="status">正在读取个股预测…</p>}
  {q.isError&&<p className={small} role="alert">训练结果暂时无法更新。<button className="ml-2 underline" onClick={()=>void q.refetch()}>重新读取</button></p>}
  {d?.running&&<p className={small} role="status">正在更新，暂时展示上次训练结果。</p>}
  {d?.failed&&<p role="alert" className={small}>上次训练未完成，已保留原结果。</p>}
  {d&&(h===0?<Intervals data={d}/>:item?<Models data={d} item={item}/>:<p className={small}>该股票缺少本期可对齐的历史行情，暂无预测。</p>)}
  {d&&<div className={cn(row,small,"border-t border-border pt-3")}>
    <span>{d.updated?"最近训练 "+new Date(d.updated).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false}):"固定版本仅展示历史验证，实际留存仅在本机可见。"}</span>
    {!period&&<Link to="/contest" search={{symbol,view:"factors",h:h||1}} className="inline-flex min-h-10 items-center hover:underline">排盘明细与全市场模型 →</Link>}
  </div>}
 </section>;
}

function Models({data,item}:{data:Data;item:Individual}){
 const [mode,setMode]=useState<"history"|"actual">("history");
 const {models,h,ref,date}=item;
 const actual=data.actual?.[h];
 const mix=models[6];
 const intel=data.intel.find(s=>s.h===h&&s.date===date&&s.ref===ref);
 const regime=data.regime.find(s=>s.h===h&&s.date===date&&s.ref===ref);
 const capital=data.capital.find(s=>s.h===h&&s.date===date&&s.ref===ref);
 const profit=data.profit.find(s=>s.h===h&&s.date===date);
 const selection=data.selection.find(s=>s.h===h&&s.date===date&&s.ref===ref);
 const cross=data.cross.find(s=>s.h===h&&s.date===date&&s.ref===ref);
 const differences=data.comparison.find(s=>s.h===h&&s.date===date&&s.ref===ref);
 const stock=data.boost.find(s=>s.h===h&&s.date===date&&s.ref===ref);
 const section=(mode==="actual");
 return <>
  <div className="grid gap-3 rounded-md bg-surface-2 p-4 sm:grid-cols-3">
    <div><div className={small}>个股组合 · 上涨概率</div><div className="mt-1 text-2xl font-medium tabular">{pct(mix.p)}</div></div>
    <div><div className={small}>滚动方向命中率</div><p className="mt-1 tabular">{rate(mix)} <span className={small}>（{count(mix)}）</span></p></div>
    <div><div className={small}>预测区间</div><p className="mt-1 tabular">{typeof h==="number"?date+" → "+ref:h==="year"?ref.slice(0,4)+" 年":ref.slice(0,7)+" 月"}</p></div>
  </div>
  <div className={row}>
   <span className={small}>每项独立训练。暂停参与组合后，预测与验证继续更新。</span>
   <div role="group" aria-label="准确率口径" className="flex gap-1">
    <Button className="h-11 px-3" variant={!section?"outline":"ghost"} aria-pressed={!section} onClick={()=>setMode("history")}>历史回测</Button>
    <Button className="h-11 px-3" variant={section?"outline":"ghost"} aria-pressed={section} onClick={()=>setMode("actual")}>真实留存</Button>
   </div>
  </div>
  <div aria-label="各模型独立预测" className="divide-y divide-border">
   <div className={cn(grid,"pt-0 text-xs text-steel")}>
    <span className="text-left">模型</span><span>上涨概率</span><span>{section?"留存命中":"方向命中"}</span>
    <span className="hidden lg:block">近期命中</span><span className="hidden lg:block">看涨命中</span><span>组合占比</span>
   </div>
   {[3,4,5,0,1,2,6].map(i=>{
    const m=models[i],stats=section?actual?.[i]:m;
    return <div key={i} data-forecaster={i} className={grid}>
     <div className="text-left"><div>{modelNames[i]}</div><div className={cell}>{i===6?"独立实验":m.status==="暂停"?"暂停组合":m.status==="观察"?"样本积累":"参与组合"}</div></div>
     <div><span className="font-medium">{pct(m.p)}</span><div className={cell}>{m.p>=.5?"看涨":"非涨"}</div></div>
     <div>{rate(stats)}<div className={cell}>{count(stats)}</div></div>
     <div className="hidden lg:block">{section?"—":rate({n:m.recent,hits:m.recentHits})}<div className={cell}>{section?"":m.recent+" 期"}</div></div>
     <div className="hidden lg:block">{section?"—":rate({n:m.bullish,hits:m.correct})}<div className={cell}>{section?"":m.bullish+" 次看涨"}</div></div>
     <div>{i===6?"—":pct(m.weight)}{i!==6&&<div className="mt-2 h-1 rounded-full bg-border"><div className="h-full rounded-full bg-steel" style={{width:pct(m.weight)}}/></div>}</div>
    </div>;
   })}
  </div>
  {differences&&!section&&<DifferencePanel charts={differences.charts} stock/>}
  {profit&&<StockProfit stock={profit}/>}
  {selection&&<StockSelect stock={selection} actual={section}/>}
  {cross&&<StockCross stock={cross} actual={section}/>}
  {capital&&<StockCapital stock={capital} actual={section}/>}
  {regime&&<StockRegime stock={regime} actual={section}/>}
  {intel&&<StockBoost stock={intel} actual={section}/>}
  {stock&&<StockBoost stock={stock} actual={section}/>}
  <div className={cn("grid gap-1",small)}>
   {section?<p>{!data.local?"真实记录仅保存在本机部署版。":!actual?.[6]?.n?"尚无到期的首次预测，不计入历史回测结果。":"命中率只统计首次留存且已到期的预测，概率与占比为最新一期。"}</p>:
    <p>方向命中按到期收盘价判断，平盘归非涨。50% 起记看涨，括号或分数为命中次数与已核对次数。{mix.n<60&&"可用期数较少，结果容易波动。"}</p>}
   <p>{time(h)} · 输入截至 {date} · 最近核对 {item.through??"暂无"} · 已训练 {item.trained} 期，含 {item.usedCalls} 次首发反馈。</p>
   {typeof h!=="number"&&<p>按上期末行情重算。历史重算不会补录为实时预测。</p>}
  </div>
  <details><summary className="cursor-pointer text-sm">为什么暂停或恢复参与</summary>
   <div className={cn("mt-3 grid gap-2",small)}>
    <p>累计 40 次可核对预测后，按最近最多 80 次的概率均方误差复评，越低越好。此前仅用技术模型。技术模型误差超过同组最佳值 0.015 时暂停。</p>
    <p>紫微、八字和奇门的误差必须比最佳技术模型和固定 50% 概率都低至少 0.003，才参与组合，三者合计最高占 20%。每次训练重新判断，暂停时仍按真实涨跌更新参数。以上均为实验阈值，尚无证据证明能稳定改善表现。</p>
    {models.slice(0,6).map((m,i)=><div key={i}>{modelNames[i]} · 近期误差 {m.loss?.toFixed(5)??"—"} · 方向命中 {count({n:m.recent,hits:m.recentHits})} · 看涨命中 {count({n:m.bullish,hits:m.correct})}</div>)}
   </div>
  </details>
  {models[3].beta.length>0&&<details>
   <summary className="cursor-pointer text-sm">查看本期排盘信号与训练系数</summary>
   <p className={cn(small,"mt-2")}>排盘参考日 {ref}。每个信号乘以训练系数并加上截距，再由逻辑回归换算为上涨概率。组合占比单独计算。</p>
   <div className="mt-3 grid gap-3 md:grid-cols-3">{[3,4,5].map(i=><div className="rounded-md border border-border p-3" key={i}>
    <h3 className="text-sm">{modelNames[i]}</h3>
    <div className={cn("mt-2 grid grid-cols-3 gap-y-2 text-right tabular",small)}>
     <span className="text-left">项目</span><span>信号</span><span>系数</span>
     {models[i].beta.map((v,k)=><div className="contents" key={k}><span className="text-left">{k===0?"截距":(i===5?[...hourNames,"交互项"]:calendarNames)[k-1]}</span>
      <span>{models[i].values[k].toFixed(3)}</span><span>{v.toFixed(4)}</span></div>)}
    </div>
   </div>)}</div>
  </details>}
 </>;
}

function Intervals({data}:{data:Data}){
 const slots=data.panel?.slots;
 return <>
  <div className={row}><h3 className="font-medium">奇门与 5 分钟行情</h3><span className={small}>预计交易日 {data.next}</span></div>
  {slots?.length?<div className="grid gap-3 lg:grid-cols-3">{slots.map((s,i)=>{
   const market=data.index[i], live=data.actual?.slots?.[i];
   return <div data-slot={s.name} key={s.name} className="grid gap-3 rounded-md border border-border bg-surface-2 p-4">
    <div className={row}><span>{s.name} · {s.period}</span><span className={small}>奇门分 {s.score}</span></div>
    <div className="grid grid-cols-2 gap-2 text-sm tabular">
     <div><span className={cell}>个股上涨概率</span><div className="mt-1 text-xl">{pct(s.p)}</div></div>
     <div><span className={cell}>沪深 300 上涨概率</span><div className="mt-1 text-xl">{pct(market?.p??null)}</div></div>
    </div>
    <div className={cn("grid gap-2",small)}>
     <div className={row}><span>个股回测命中</span><span>{rate(s)} · {count(s)}</span></div>
     <div className={row}><span>指数回测命中</span><span>{rate(market)} · {count(market)}</span></div>
     <div className={row}><span>个股留存命中</span><span>{rate(live)} · {count(live)}</span></div>
    </div>
   </div>;
  })}</div>:<p className={small}>暂无可用的完整分钟行情。</p>}
  <p className={small}>分钟行情截至 {data.minuteAsOf??"未知"}。三个时段在开盘前分别预测，使用上个交易日的分时走势与波动、时辰排盘，个股另加入紫微八字。按各段开收价格比较，午后从 13:00 起算。每段前 5 期预热，数据过期或不足时不报概率，短样本仅供研究。</p>
 </>;
}
