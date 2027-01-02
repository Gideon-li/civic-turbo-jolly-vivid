import {createFileRoute,Link} from "@tanstack/react-router";
import {useQuery} from "@tanstack/react-query";
import {useState} from "react";
import {Button} from "@/components/ui/button";
import {IndividualPanel} from "@/components/individual-panel";
import {BoostPanel} from "@/components/boost-panel";
import {CapitalPanel} from "@/components/capital-panel";
import {JointPanel} from "@/components/joint-panel";
import {ExitPanel} from "@/components/exit-panel";
import {signals} from "@/lib/research/contest";
import {ProfitPanel} from "@/components/profit-panel";
import {SelectPanel} from "@/components/select-panel";
import {CrossPanel} from "@/components/cross-panel";
import {DifferencePanel} from "@/components/difference-panel";
import {RegimePanel} from "@/components/regime-panel";
import {regimeNames} from "@/lib/research/regime-state";
import {cn} from "@/lib/utils";
import {CALIBRATION_UNIVERSE as stocks} from "@/lib/research/calibration-universe";
import {fetchContest} from "@/lib/research/contest-api";
import {names,periods,type Period,type ChartDay} from "@/lib/research/contest";
import report from "@/lib/research/contest-20261218.json";
import fitted from "@/lib/research/contest-weights.json";
import listings from "@/lib/research/listings.json";

const views={history:"模型对比",joint:"市场联合",exit:"退出策略",profit:"盈利竞赛",select:"高置信度精选",cross:"横截面选股",difference:"模型差异",capital:"资金竞赛",boost:"机器学习",intel:"情报竞赛",regime:"分行情竞赛",ranking:"概率排名",factors:"个股排盘",journal:"留存复盘"};
type Search={h?:Period;view?:keyof typeof views;symbol?:string;ml?:boolean|"intel"|"regime"|"capital";high?:boolean};
type Result=typeof report.results[number];
type Weights=typeof fitted.weights[Period];
type Local=Awaited<ReturnType<typeof fetchContest>>;
const title=(h:Period)=>h==="month"?"自然月":h==="year"?"自然年":h+" 日";
const pct=(n:number|null|undefined,d=2)=>n==null?"—":(n*100).toFixed(d)+"%";
const diff=(n:number)=>(n>0?"+":"")+(100*n).toFixed(2);
const panel="grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5";
const row="flex flex-wrap items-center justify-between gap-3";
const note="text-xs leading-relaxed text-steel";
const field="min-h-11 max-w-full rounded-md border border-border-strong bg-surface-2 px-3 text-sm";
const stockMap=new Map(stocks.map(s=>[s.symbol,s]));
const choices=["沪市主板","深市主板","创业板","科创板"];
const table="w-full text-right text-sm tabular [&_th]:font-normal [&_th]:text-steel [&_td]:py-3 [&_th]:pb-3 [&_tr]:border-b [&_tr]:border-border [&_tr>*:first-child]:text-left [&_tr>*:not(:first-child)]:pl-2";
export const Route=createFileRoute("/contest")({
 validateSearch:(s:Record<string,unknown>):Search=>({
   h:periods.find(v=>v===s.h),view:typeof s.view==="string"&&Object.hasOwn(views,s.view)?s.view as keyof typeof views:undefined,
   ml:s.ml===true||s.ml==="intel"||s.ml==="regime"||s.ml==="capital"?s.ml:undefined,high:s.high===true&&(s.ml==="regime"||s.ml==="capital")?true:undefined,
   symbol:typeof s.symbol==="string"&&stockMap.has(s.symbol)?s.symbol:undefined}),
 component:Contest,
});

function Contest(){
 const search=Route.useSearch(),{view="history"}=search;
 const experiment=view==="joint"||view==="exit"||view==="boost"||view==="intel"||view==="regime"||view==="capital"||view==="cross"||view==="select"||view==="profit";
 const h=experiment&&typeof search.h!=="number"?1:search.h??1;
 const navigate=Route.useNavigate();
 const q=useQuery({queryKey:["contest",h],queryFn:()=>fetchContest({data:h}),retry:1,
   refetchInterval:q=>q.state.data?.running?4000:60000});
 const local=q.data;
 const r:Result=local?.result??report.results.find(d=>d.h===h)!;
 const w=local?.weights??fitted.weights[h];
 const change=(fields:Search)=>void navigate({search:{...search,...fields},resetScroll:false});
 const open=(symbol:string)=>change({symbol,view:"factors"});
 const daily=typeof h==="number";
 const boost=view==="intel"?local?.intel:local?.boost;
 const intel=local?.intel;
 const regime=local?.regime;
 const capital=local?.capital;
 const fundsAligned=capital?.date===r.date&&capital?.ref===r.ref;
 const current=view==="joint"?local?.joint:view==="exit"?local?.exit:view==="profit"?local?.profit:view==="select"?local?.selection:view==="cross"?local?.cross:view==="capital"?capital:view==="regime"?regime:boost;
 const failed=view==="joint"?local?.jointFailed:view==="exit"||view==="profit"?local?.profitFailed:view==="select"?local?.selectFailed:view==="cross"?local?.crossFailed:view==="capital"?local?.capitalFailed:view==="regime"?local?.regimeFailed:view==="intel"?local?.intelFailed:local?.boostFailed;
 const sameDay=regime?.date===r.date&&regime?.ref===r.ref;
 const aligned=boost?.date===r.date&&boost?.ref===r.ref;
 return <div className="grid min-w-0 gap-4 max-sm:[&_button]:min-h-11">
  <header className="grid gap-2">
   <div className={row}><h1 className="text-2xl font-medium tracking-tight">多模型预测实验</h1>
    <Link className="text-sm text-steel hover:underline" to="/forecast-ranking">返回正式排名 →</Link></div>
   <p className="text-sm leading-relaxed text-steel">比较机器学习、技术模型和个股排盘的实际表现。各组独立验证，正式排名权重保持不变。</p>
  </header>
  <div className={cn(row,"border-b border-border pb-2")}>
   <nav aria-label="模型实验" className="flex flex-wrap gap-x-4">{(Object.keys(views) as (keyof typeof views)[]).map(v=>
    <Link to="/contest" search={{...search,view:v,h:(v==="joint"||v==="exit"||v==="boost"||v==="intel"||v==="regime"||v==="capital"||v==="cross"||v==="select"||v==="profit")&&!daily?1:h,ml:v==="ranking"&&experiment&&view!=="joint"&&view!=="exit"&&view!=="profit"&&view!=="select"&&view!=="cross"?(view==="capital"?"capital":view==="regime"?"regime":view==="intel"?"intel":true):undefined,high:undefined}} key={v} aria-current={view===v?"page":undefined}
     className={cn("inline-flex min-h-11 items-center border-b-2 text-sm",view===v?"border-steel text-fg":"border-transparent text-muted hover:text-fg")}>{views[v]}</Link>)}</nav>
   <div role="group" aria-label="预测周期" className="flex flex-wrap gap-1">{periods.filter(p=>!experiment||typeof p==="number").map(p=>
    <Button className="px-2 sm:px-3" key={p} variant={h===p?"default":"ghost"} onClick={()=>change({h:p})} aria-pressed={h===p}>{title(p)}</Button>)}</div>
  </div>
  {experiment?<div className={cn(row,note)}>
   <span>{current?(local?.local?"本机训练":"固定回测")+" · 行情截至 "+current.date+" · "+("stocks" in current?current.stocks.length+" 只 A 股":"signals" in current?current.signals.length+" 只 A 股":"10 组策略"):q.isPending?"正在读取训练记录…":"当前暂无可用的机器学习训练结果。"}</span>
   <span>{q.isError||local?.failed||failed?"更新未完成，保留已有结果":local?.running?"正在训练，暂用上次结果":current?(view==="joint"||view==="exit"||view==="profit"?"计划到期 ":"预计到期 ")+current.ref:""}</span>
  </div>:<div className={cn(row,note)}><span>{local?.result?"本机训练":"固定回测"} · 行情截至 {r.date} · {r.regime} · {r.signals.length} 只入榜</span>
   <span>{local?.running?"正在重新训练，暂用上次结果":local?.failed||q.isError?"更新未完成，保留已有结果":daily?"排盘参考日 "+r.ref:"基于上期末数据重算，非当时留存"}</span></div>}
  {view==="difference"&&(local?.comparison?.date===r.date&&local.comparison.ref===r.ref?
   <DifferencePanel charts={local.comparison.charts} technical={local.comparison.technical} machine={sameDay?regime?.comparison:undefined} capital={fundsAligned?capital?.comparison:undefined}/>:
   <p className={note}>{q.isPending?"正在对齐各模型的预测记录…":"尚无同日差异统计，等待下一轮核对。"}</p>)}
  {view==="capital"&&capital&&local&&<CapitalPanel race={capital} data={local} aligned={fundsAligned}/>}
  {view==="joint"&&local?.joint&&<JointPanel key={h+"-"+local.joint.date} race={local.joint}/>}
  {view==="exit"&&local?.exit&&<ExitPanel key={h+"-"+local.exit.date} race={local.exit}/>}
  {view==="profit"&&local?.profit&&<ProfitPanel key={h+"-"+local.profit.date} race={local.profit}/>}
  {view==="select"&&local?.selection&&<SelectPanel key={h} race={local.selection}/>}
  {view==="cross"&&local?.cross&&<CrossPanel key={h} race={local.cross} origins={local.crossOrigins}/>}
  {view==="history"&&<Compare key={h} r={r} daily={daily}/>}
  {view==="regime"&&regime&&<RegimePanel race={regime} live={local?.regimeLive??null} aligned={sameDay}/>}
  {(view==="intel"||view==="boost")&&boost&&<BoostPanel key={view} race={boost} live={(view==="intel"?local?.intelLive:local?.boostLive)??null} aligned={aligned} coverage={view==="intel"?local?.coverage:null}/>}
  {view==="ranking"&&<Ranking capital={fundsAligned?capital:null} r={r} open={open} individual={local?.individual} boost={aligned?boost:null} intel={intel?.date===r.date&&intel?.ref===r.ref?intel:null} ml={search.ml} regime={sameDay?regime:null} high={!!search.high} change={change}/>}
  {view==="factors"&&<Factors r={r} w={w} chart={local?.chart} symbol={search.symbol} open={open}/>}
  {view==="journal"&&<Journal local={local} error={q.isError}/>}
  {!experiment&&<details className={panel}>
   <summary className="cursor-pointer text-sm">训练方法、统计口径与局限</summary>
   <div className={cn("mt-3 grid gap-2",note)}>
    <p>每日基准沿用原 WF2 量价模型。月度和年度以过去 12 个月经过平滑的上涨频率作基准。逻辑回归与 4 棵浅树分别在全体、板块和市场环境中学习。仅在结果到期后，才按历史概率误差调整三者占比。日、月、年分别预热 60、24、5 期。</p>
    <p>日线目标为沪深 300 日历的第 1、3、5 个交易日，未来日期按工作日和已配置休市日推算。月度及年度用上期末至目标期末的涨跌，排盘取目标期首个公历日。50% 及以上视作看涨，平盘归非涨。Brier 是概率与实际结果的均方误差，越低越好。</p>
    <p>各期先按上涨概率选前 10 或 20，低于 50% 仍可能入榜。名额不足则跳过该期，缺失结果不补位。日线模拟次日开盘买入、再经过对应交易日收盘卖出，疑似涨停跳过买入、跌停顺延卖出。等权单笔收益可重叠，未限制资金占用。</p>
    <p>固定 120 只股票按当前名单回看，存在幸存者偏差，复权行情可能修订。各期预测有重叠，区间采用 20 期区块配对重采样 2,000 次，未校正多重比较。命理特征的预测价值尚未得到证实，结果仅供研究。</p>
   </div>
  </details>}
 </div>;
}

function Compare({r,daily}:{r:Result;daily:boolean}){
 const [key,setKey]=useState("全部"),[k,setK]=useState<"top10"|"top20">("top10"),[cost,setCost]=useState(false);
 const g=r.ranges.find(v=>v.key===key)??r.ranges[0];
 const base=g.models[0],tech=g.models[3],all=g.models[6],ci=g.intervals[6];
 const top=k==="top10"?"前 10":"前 20";
 const net=(m:typeof all)=>cost?m[k].net30:m[k].net;
 return <>
 <div className={row}>
  <select aria-label="回测分组" className={field} value={g.key} onChange={e=>setKey(e.target.value)}>
   {r.ranges.map(v=><option key={v.key}>{v.key}</option>)}</select>
  <div className="flex flex-wrap gap-2">{(["top10","top20"] as const).map(n=>
   <Button key={n} variant={k===n?"default":"outline"} aria-pressed={k===n} onClick={()=>setK(n)}>{n==="top10"?"前 10":"前 20"}</Button>)}
   {daily&&<Button variant="outline" aria-pressed={cost} onClick={()=>setCost(!cost)}>成本 {cost?"0.30%":"0.15%"}</Button>}</div>
 </div>
 <section className={panel}>
  <div className={row}><h2 className="font-medium">{top} 名实际上涨率</h2><span className={note}>预测日 {g.from} 至 {g.to}</span></div>
  <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
   {[["基准",base[k].rate],["动态组合",tech[k].rate],["加入全部因子",all[k].rate],["全组自然上涨率",g.baseRate]].map(([label,value])=>
    <div key={label}><p className={note}>{label}</p><p className="mt-1 text-xl font-medium tabular">{pct(value as number|null)}</p></div>)}
  </div>
  <div className={cn(note,"grid gap-1 border-t border-border pt-3")}>
   <p>{g.dates} 个预测期 · {g.n.toLocaleString("zh-CN")} 条已核对预测 · 动态组合榜内已核对 {tech[k].n} / {tech[k].signals} 条{daily?" · 成交 "+tech[k].trades+" 笔":""}</p>
   {!tech[k].signals?<p>该分组内股票不足 {top.slice(2)} 只，无法组成完整榜单。</p>:
    k==="top10"&&ci?<p>加入全部因子后，上涨率变化的 95% 区间为 {diff(ci.low)} 至 {diff(ci.high)} 个百分点。{ci.low<=0&&ci.high>=0?"区间跨过零，未验证稳定改善。":"仅为组内历史观察，需独立样本验证。"}</p>:null}
   {g.dates<60&&<p>不足 60 期，结果容易受个别年份或市场环境影响。</p>}
  </div>
 </section>
 <section className={panel}>
  <h2 className="font-medium">七组模型同场对照</h2>
  <table className={table} aria-label="模型回测"><thead><tr><th>模型</th><th>方向命中</th><th className="hidden sm:table-cell">看涨命中</th><th className="hidden sm:table-cell">Brier</th><th>{top} 上涨</th>{daily&&<th className="hidden md:table-cell">每笔净收益</th>}</tr></thead>
   <tbody>{g.models.map((m,i)=><tr key={names[i]} className={i===3?"bg-surface-2":""}>
    <td>{names[i]}</td><td>{pct(m.accuracy)}</td><td className="hidden sm:table-cell">{pct(m.precision)}</td>
    <td className="hidden sm:table-cell">{m.brier?.toFixed(5)??"—"}</td><td>{pct(m[k].rate)}</td>{daily&&<td className="hidden md:table-cell">{pct(net(m),3)}</td>}
   </tr>)}</tbody></table>
  <details><summary className="cursor-pointer text-sm text-steel">各模型样本量与{daily?"扣费收益":"概率误差"}</summary>
   <div className={cn("mt-3 grid gap-3",note)}>{g.models.map((m,i)=><p key={i}><strong className="text-fg">{names[i]}</strong> · 看涨 {m.bullish} 条，命中 {pct(m.precision)} · Brier {m.brier?.toFixed(5)} · 榜内核对 {m[k].n}/{m[k].signals} {daily&&"· "+m[k].trades+" 笔成交，平均净收益 "+pct(net(m),3)}</p>)}</div></details>
 </section>
 </>;
}

type Open=(symbol:string)=>void;
function Ranking({capital,r,open,individual,boost,intel,ml,regime,high,change}:{capital?:Local["capital"];r:Result;open:Open;individual?:Local["individual"];boost?:Local["boost"];intel?:Local["intel"];ml?:Search["ml"];regime?:Local["regime"];high:boolean;change:(s:Search)=>void}){
 const [board,setBoard]=useState("全部"),[selected,setModel]=useState(ml==="capital"?22:ml==="regime"?21:ml==="intel"?15:ml?11:3),[text,setText]=useState(""),[limit,setLimit]=useState(20);
 const model=selected>=11&&typeof r.h!=="number"?3:selected;
 const labels=[...names,"紫微参照","八字参照","八字紫微＋奇门","个股组合","竞赛组合","XGBoost","LightGBM","CatBoost","情报组合","政策增强","新闻增强","行业热度","公告增强","全部情报","分行情组合","资金组合"];
 const separate=new Map(individual?.map(v=>[v.symbol,v.scores]));
 const source=model>=15?intel:boost;
 const machine=new Map(source?.signals.map(v=>[v.symbol,v]));
 const cash=new Map(capital?.signals.map(v=>[v.symbol,v]));
 const ranked=new Map(regime?.signals.map(v=>[v.symbol,v]));
 const entries=r.signals.flatMap(v=>{
  if(model===22){
   const s=cash.get(v.symbol);
   if(!s||(high&&!s.selected))return [];
   const stat={p:s.probs[5],n:s.n,hits:s.hits[5]};
   return [{...v,prob:stat.p,stat}];
  }
  const pick=ranked.get(v.symbol);
  if(model===21){
    if(!pick||(high&&!pick.selected))return [];
    const stat={p:pick.probs[10],n:pick.n,hits:pick.hits};
    return [{...v,prob:stat.p,stat}];
  }
  const mlStock=machine.get(v.symbol), i=model>=15?[5,0,1,2,3,4][model-15]:[5,2,3,4][model-11];
  const score=model>=11?(mlStock?{p:mlStock.probs[i],n:mlStock.n,hits:mlStock.hits[i]}:undefined):separate.get(v.symbol)?.[model-names.length];
  if(model>=names.length&&!score)return [];
  return [{...v,prob:score?.p??v.scores[model],stat:score}];
 }).filter(v=>{
  const s=stockMap.get(v.symbol)!;
  return (board==="全部"||board===(s.board==="沪市"?"沪市主板":s.board))&&(s.symbol+s.name+s.industry).includes(text.trim().toLowerCase());
 }).sort((a,b)=>b.prob-a.prob||a.symbol.localeCompare(b.symbol));
 return <section className={panel}>
  <div className={row}>
   <select aria-label="排名模型" className={field} value={model} onChange={e=>setModel(+e.target.value)}>{labels.map((n,i)=><option key={n} value={i} disabled={i===22?!capital:i===21?!regime:i>=15?!intel:i>=11?!boost:i>=names.length&&!individual?.length}>{n}</option>)}</select>
   <select aria-label="上市板块" className={field} value={board} onChange={e=>setBoard(e.target.value)}>{["全部",...choices].map(n=><option key={n}>{n}</option>)}</select>
   <input className={cn(field,"w-44")} aria-label="搜索股票" placeholder="代码、简称、行业" value={text} onChange={e=>setText(e.target.value)}/>
   <select aria-label="排名数量" className={field} value={limit} onChange={e=>setLimit(+e.target.value)}>{[10,20,120].map(n=><option key={n} value={n}>{n===120?"全部":"前 "+n}</option>)}</select>
  </div>
  {model===22&&capital&&<div className={row}>
   <Button className="h-11" variant={high?"default":"outline"} aria-pressed={high} onClick={()=>change({ml:"capital",high:high?undefined:true})}>仅看校准入选</Button>
   <Link to="/contest" search={{view:"capital",h:capital.h}} className="inline-flex min-h-11 items-center text-sm text-steel hover:underline">{capital.threshold===null?"本期暂停筛选":"入选门槛 "+pct(capital.threshold)} · 查看资金回测 →</Link>
  </div>}
  {model===21&&regime&&<div className={row}>
   <Button className="h-11" variant={high?"default":"outline"} aria-pressed={high} onClick={()=>change({ml:"regime",high:high?undefined:true})}>仅看高置信度</Button>
   <Link to="/contest" search={{view:"regime",h:regime.h}} className="inline-flex min-h-11 items-center text-sm text-steel hover:underline">{regimeNames[regime.state.key]} · 查看筛选条件与回测 →</Link>
  </div>}
  <p className={note}>{entries.length} 只匹配，按上涨概率降序排列。点股票名称查看排盘，点代码查看个股。{model===22?"资金组合按已到期样本学习筛选门槛。":model===21?"命中率按个股全部历史方向统计，高置信度只筛选看涨信号。":"紫微、八字仅供参照，合成模型即使暂停投票也会继续预测和计分。"}</p>
  {model>=11&&!(model===22?capital:model===21?regime:source)?<p>正在等待同一交易日的机器学习结果。</p>:entries.length?<table className={table} aria-label="概率排名"><thead><tr><th>股票</th><th>上涨概率 ↓</th><th className="hidden sm:table-cell">基准</th><th className="hidden sm:table-cell">动态组合</th><th>{model===22?"校准筛选":model===21?"看涨票数":"全部因子"}</th></tr></thead>
   <tbody>{entries.slice(0,limit).map(({symbol,scores,stat,prob},i)=><tr key={symbol}>
    <td><button className="text-left hover:underline" onClick={()=>open(symbol)}>{i+1}. {stockMap.get(symbol)?.name}</button>
     <Link className="block w-fit py-1 text-xs text-steel hover:underline" to="/stock/$code" params={{code:symbol.slice(2)}} hash="individual"><span>{symbol.slice(2)}</span> · 个股 →</Link></td>
    <td className="font-medium"><span>{pct(prob)}</span>{stat&&<div className={note}>命中 {pct(stat.n?stat.hits/stat.n:null)} · {stat.n} 期</div>}</td><td className="hidden sm:table-cell">{pct(scores[0])}</td>
    <td className="hidden sm:table-cell">{pct(scores[3])}</td><td>{model===22?(cash.get(symbol)?.selected?"入选":"未入选"):model===21?<>{ranked.get(symbol)?.votes} / 10<div className={note}>{ranked.get(symbol)?.selected?"入选":"未入选"}</div></>:pct(scores[6])}</td></tr>)}</tbody></table>:
    <p>{model===22&&high&&!capital?.names.length?"本期没有符合校准条件的股票。关闭筛选可查看全部概率。":model===21&&high&&!regime?.signals.some(s=>s.selected)?"本期无符合条件的股票，暂不推荐。关闭「仅看高置信度」可查看全部概率。":"没有匹配股票，请修改筛选条件。"}</p>}
 </section>;
}

function Factors({r,w,chart,symbol,open}:{r:Result;w:Weights;chart?:ChartDay|null;symbol?:string;open:Open}){
 const entry=r.signals.find(v=>v.symbol===symbol)??r.signals[0];
 const own=entry.symbol, listing=listings[own as keyof typeof listings];
 const values=chart?.companies[own];
 return <>
 <section className={panel}>
  <div className={row}><select aria-label="选择排盘股票" className={field} value={own} onChange={e=>open(e.target.value)}>
    {r.signals.map(s=><option key={s.symbol} value={s.symbol}>{stockMap.get(s.symbol)?.name} · {s.symbol.slice(2)}</option>)}</select>
    <span className={note}>排盘参考日 {r.ref}</span></div>
  {symbol&&symbol!==own&&<p className={note}>原选股票本期行情不足，已展示本期第一只可用股票。</p>}
  <div className={row}><p className="text-sm">{listing.city}上市 · {listing.listingDate} · 北京时间 {listing.listingTime}（估计）</p>
   <Link className="text-sm text-steel hover:underline" to="/stock/$code" params={{code:own.slice(2)}} hash="individual">查看个股与分时预测 →</Link></div>
  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[0,1,2,3].map(i=><div key={i}><p className={note}>{names[i]}</p>
   <p className="my-1 text-lg tabular">{pct(entry.scores[i])}</p><p className={note}>{i===3?"加入全部因子 "+pct(entry.scores[6]):"组合占比 "+pct(entry.mix[i])}</p></div>)}</div>
  <p className={note}>公司按男女两盘各半计算，以上市交易所城市校正太阳时。大运、流年、流月和流日权重依次为 20%、55%、15%、10%。八字和紫微共同给出个股内部趋势，奇门提供全市场共用的外部趋势。原人物权重独立保留。</p>
 </section>
 <IndividualPanel key={own} symbol={own} period={r.h as Period}/>
 <section className={panel}>
  <div className={row}><h2 className="font-medium">全市场实验 · 股票专用系数</h2><span className={note}>训练至 {w.through} · {w.dates} 期 · {w.samples.toLocaleString("zh-CN")} 条</span></div>
  <table className={table}><thead><tr><th>因子</th><th>信号</th><th>系数</th><th>贡献</th></tr></thead>
   <tbody>{[w.bazi,w.ziwei,w.market,w.interaction].map((v,i)=>{
    const x=values&&chart?signals(chart,own)[i]:null;
    return <tr key={i}><td>{["八字 · 内部对照","紫微 · 内部对照","内外合成","合成 × 内部强度"][i]}</td><td>{x?.toFixed(4)??"—"}</td><td>{v.toFixed(5)}</td><td>{x===null?"—":(x*v).toFixed(5)}</td></tr>;
   })}</tbody></table>
  <p className={note}>前两项仅在内部趋势对照组使用，后两项用于分层交互组。各组分别调整技术模型的对数几率，四行不可直接相加。</p>
  {values?<table aria-label="财运分层" className={table}><thead><tr><th>财运分层</th><th>八字</th><th>紫微</th></tr></thead>
   <tbody>{["十年大运","流年","流月","流日"].map((label,i)=><tr key={label}><td>{label}</td><td>{values[2+2*i].toFixed(4)}</td><td>{values[3+2*i].toFixed(4)}</td></tr>)}</tbody></table>:
   <p className={note}>完整排盘明细保存在本机，当前仅展示回测系数与预测结果。</p>}
 </section>
 {chart&&<section className={panel}><h2 className="font-medium">奇门十二时辰 · 外部市场分 {chart.market.toFixed(4)}</h2>
  <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">{chart.hours.map(s=><div key={s.name} className={cn("rounded-md border p-2",s.minutes?"border-steel bg-surface-2":"border-border")}>
   <div className={note}>{s.name} {s.pillar}</div><div className="py-1 text-lg tabular">{s.score}</div>
   <p className={note}>{s.minutes?s.minutes+" 分钟":"不计入"}</p></div>)}</div>
   <p className={note}>按各时辰覆盖的交易分钟加权后除以 100。月、年使用期首日的同一时段模板，仅配合期末涨跌训练，未使用分时行情验证。</p></section>}
 </>;
}

function Journal({local,error}:{local?:Local;error:boolean}){
 return <section className={panel}><h2 className="font-medium">首次预测与真实行情</h2>
  <p className={note}>本机运行时在启动和工作日收盘后核对，保存首次完整排名。仅统计目标日已核对的结果，缺失不补位。历史回测不计入留存。</p>
  {!local?<p>{error?"暂时无法读取记录。":"正在读取记录…"}</p>:!local.local?<p>留存记录仅在本机部署版可见。</p>:!local.records.length?<p>本周期暂无有效留存。</p>:
   local.records.map(d=><div key={d.date} className="grid gap-3 border-t border-border pt-3">
    <div className={row}><strong className="font-medium">{d.date} 收盘 · 参考日 {d.ref}</strong><span className={note}>核对 {d.resolved} / {d.count}</span></div>
    <p className={note}>首次记录 {new Date(d.recordedAt).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"})}（北京时间）</p>
    {!d.resolved?<p className="text-sm">等待到期行情</p>:<table className={table}><thead><tr><th>模型</th><th>方向命中</th><th>前 10 上涨</th><th>前 20 上涨</th></tr></thead>
     <tbody>{names.map((n,i)=><tr key={n}><td>{n}</td><td>{pct(d.accuracy[i])}</td><td>{pct(d.top10[i])}</td><td>{pct(d.top20[i])}</td></tr>)}</tbody></table>}
   </div>)}
  {!!local?.legacy.length&&<div className="grid gap-3 border-t border-border pt-3">
   <h3 className="font-medium">旧版排盘 · 历史留存</h3>
   <p className={note}>沿用旧版当时的预测与已结算结果，单独统计。新版仅训练八字紫微与奇门的合成判断。</p>
   {local.legacy.map(d=><details key={d.date}>
    <summary className="cursor-pointer py-3 text-sm">{d.date} · 核对 {d.resolved} / {d.count}</summary>
    {d.resolved?<table className={table}><thead><tr><th>旧模型</th><th>方向命中</th><th>前 10 上涨</th></tr></thead>
     <tbody>{[...names.slice(0,5),"动态 + 奇门","动态 + 全部因子"].map((n,i)=><tr key={n}>
      <td>{n}</td><td>{pct(d.accuracy[i])}</td><td>{pct(d.top10[i])}</td></tr>)}</tbody></table>:
      <p className={note}>旧版未留存到期结果。</p>}
   </details>)}
  </div>}
 </section>;
}
