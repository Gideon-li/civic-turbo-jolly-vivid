import {useState} from "react";
import {Link} from "@tanstack/react-router";
import {Button} from "@/components/ui/button";
import {CALIBRATION_UNIVERSE} from "@/lib/research/calibration-universe";
import {crossNames,crossColumns} from "@/lib/research/cross-features";
import type {CrossPeriod,CrossSnapshot} from "@/lib/research/cross-race";
import type {fetchIndividual} from "@/lib/research/contest-api";
import {cn} from "@/lib/utils";

const stocks=new Map(CALIBRATION_UNIVERSE.map(s=>[s.symbol,{...s,board:s.board==="沪市"?"沪市主板":s.board}]));
const names=[...crossNames,"独立组合","原上涨排名","20 日动量"];
const methods=["LambdaRank","XGBoost","正则逻辑回归","LightGBM","CatBoost","正则逻辑回归"];
const order=[6,7,8,0,1,2,3,4,5];
const pct=(v:number|null|undefined,d=2)=>v==null?"—":(v*100).toFixed(d)+"%";
const pp=(v:number)=> (v>0?"+":"")+(v*100).toFixed(2);
const rate=(hits:number,n:number)=>pct(n?hits/n:null);
const panel="grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5";
const row="flex flex-wrap items-center justify-between gap-2";
const note="text-xs leading-relaxed text-steel";
const field="h-11 min-w-0 rounded-md border border-border-strong bg-surface-2 px-2 text-sm text-fg";
const table="w-full table-fixed text-right text-xs tabular sm:text-sm [&_th]:pb-2 [&_th]:font-normal [&_th]:text-steel [&_td]:py-3 [&_tr]:border-b [&_tr]:border-border [&_tr>*:first-child]:text-left";
const link="inline-flex min-h-11 items-center text-sm text-steel hover:underline";
function Facts({items}:{items:string[][]}){
  return <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">{items.map(([k,v])=>
    <div key={k}><dt className={note}>{k}</dt><dd className="mt-1 text-lg font-medium tabular sm:text-xl">{v}</dd></div>)}</dl>;
}

function Picks({race}:{race:CrossPeriod}){
  const [board,setBoard]=useState("全部"),[text,setText]=useState(""),[model,setModel]=useState(6);
  const [limit,setLimit]=useState(10),[above,setAbove]=useState(false);
  const pool=race.signals.flatMap(s=>{
    const item=stocks.get(s.symbol),rank=s.ranks[model];
    if(!item||rank===null||board!=="全部"&&item.board!==board||above&&s.probs[model]<.5||
      !(item.name+item.code+item.industry).includes(text.trim()))return [];
    return [{...s,...item,rank}];
  }).sort((a,b)=>a.rank-b.rank);
  return <>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <select className={field} value={model} aria-label="选股模型" onChange={e=>{setModel(+e.target.value);setLimit(10);}}>
        {[6,0,1,2,3,4,5].map(i=><option value={i} key={i}>{names[i]}</option>)}
      </select>
      <select className={field} aria-label="选股板块" value={board} onChange={e=>{setBoard(e.target.value);setLimit(10);}}>
        {["全部","沪市主板","深市主板","创业板","科创板"].map(b=><option key={b} value={b}>{b==="全部"?"全部板块":b}</option>)}
      </select>
      <input aria-label="查找选股股票" className={field} value={text} placeholder="名称 / 代码 / 行业" onChange={e=>{setText(e.target.value);setLimit(10);}}/>
      <Button className="h-11 px-1 text-xs sm:text-sm" variant={above?"default":"outline"} aria-pressed={above}
        onClick={()=>{setAbove(!above);setLimit(10);}}>仅看概率 ≥ 50%</Button>
    </div>
    {pool.length>0?<table className={table} aria-label="跑赢概率排名">
      <thead><tr><th className="w-1/3 sm:w-1/4">全池排名 · 股票</th><th className="w-1/4 sm:w-auto">跑赢概率 ↓</th>
        <th className="hidden sm:table-cell">行业</th><th>原排名</th><th>动量排名</th><th className="hidden lg:table-cell">独立看好</th></tr></thead>
      <tbody>{pool.slice(0,limit).map(s=><tr key={s.symbol}>
        <td><Link className="flex min-h-11 items-center gap-1 sm:gap-3 hover:underline" to="/stock/$code" params={{code:s.code}} hash="individual">
          <span className={cn("w-5 shrink-0 text-right text-xs",s.rank<=10?"text-fg":"text-muted")}>{s.rank}</span>
          <span className="grid gap-1">{s.name}<span className={note}>{s.code}</span></span>
        </Link></td>
        <td className="font-medium">{pct(s.probs[model])}<div className="mt-1 h-1 rounded-full bg-surface-2">
          <div className="h-full rounded-full bg-steel" style={{width:pct(s.probs[model])}}/></div></td>
        <td className="hidden sm:table-cell">{s.industry}</td><td>{s.ranks[7]??"—"}</td><td>{s.ranks[8]??"—"}</td>
        <td className="hidden lg:table-cell">{s.probs.slice(0,6).filter(p=>p>=.5).length} / 6</td>
      </tr>)}</tbody>
    </table>:<p className={note}>{race.signals.every(s=>s.ranks[model]===null)?"该组本期全部同分，暂无有效排序。":"无符合条件的股票，试试其他板块或关闭概率筛选。"}</p>}
    <div className={row}><span className={note}>显示 {Math.min(limit,pool.length)} / {pool.length} 只 · 筛选保留全池名次</span>
      {pool.length>10&&<Button className="h-11" variant="outline" onClick={()=>setLimit(limit<pool.length?limit+20:10)}>
        {limit<pool.length?"查看更多":"收起排名"}</Button>}</div>
    <p className={note}>按未舍入概率排序，同分按代码排列，全组同分不选。名次靠前仍可能低于 50%。原排名按既有机器学习组合的上涨概率排序，动量按个股近 20 个有成交日涨幅排序。独立看好统计六组中预计跑赢概率至少为 50% 的组数。</p>
  </>;
}

function Competition({race}:{race:CrossPeriod}){
  const [recent,setRecent]=useState(false),[model,setModel]=useState(6);
  const stats=recent?race.recent:race.all;
  const m=stats.models[6],ci=m.interval;
  const active=stats.models[model];
  const peers=race.all.pairs.filter(p=>p.i===model||p.j===model).map(p=>({...p,peer:p.i===model?p.j:p.i}))
    .sort((a,b)=>(b.corr??-2)-(a.corr??-2));
  const d=race.diagnostics[model];
  return <section className={panel}>
    <div className={row}><h2 className="text-lg font-medium">独立模型竞赛</h2>
      <div className="flex gap-1">{["全部验证期","近 60 期"].map((s,i)=>
        <Button key={s} className="h-11" variant={recent===!!i?"default":"ghost"} aria-pressed={recent===!!i} onClick={()=>setRecent(!!i)}>{s}</Button>)}</div>
    </div>
    <p className={note}>{stats.dates} 期 · {stats.n.toLocaleString("zh-CN")} 条 · 全池跑赢率 {pct(stats.baseRate)} · 全判未跑赢的命中率 {pct(stats.baseRate===null?null:1-stats.baseRate)}</p>
    <table className={table} aria-label="独立模型竞赛"><thead><tr><th className="w-1/4 sm:w-1/5">模型</th><th>前十跑赢</th><th>平均超额</th>
      <th className="hidden md:table-cell">排序相关</th><th className="hidden sm:table-cell">方向命中</th><th className="hidden lg:table-cell">概率误差</th><th>当前权重</th></tr></thead>
      <tbody>{order.map(i=>{
        const a=stats.models[i];
        return <tr key={i} className={i===6?"bg-surface-2 font-medium":""}><td>{names[i]}</td><td>{pct(a.topRate)}</td><td>{pct(a.topMean,3)}</td>
          <td className="hidden md:table-cell">{a.ic?.toFixed(3)??"—"}</td><td className="hidden sm:table-cell">{pct(a.accuracy)}</td>
          <td className="hidden lg:table-cell">{a.brier?.toFixed(5)??"—"}</td><td>{i>5?"—":race.weights[i]?pct(race.weights[i],1):"暂停"}</td></tr>;
      })}</tbody>
    </table>
    <p className={note}>独立组合前十跑赢 {m.topHits} / {m.topN} 次。{ci?"与原排名在 "+m.pairedDates+" 个配对日的跑赢率差，95% 区间为 "+pp(ci.low)+" 至 "+pp(ci.high)+" 个百分点。"+
      (ci.low<=0&&ci.high>=0?"区间包含零，尚未确认稳定优势。":"还需用后续首发核对。"):"可比日期不足，暂无差值区间。"}</p>
    <div className={row}><h3 className="font-medium">模型独立性</h3>
      <select className={field} aria-label="核对独立模型" value={model} onChange={e=>setModel(+e.target.value)}>
        {order.map(i=><option key={i} value={i}>{names[i]}</option>)}</select></div>
    <p className={note}>{names[model]} · {active.topDates} 个有效排名日 · {active.topTies} 日全同分 · 排序相关 {active.ic?.toFixed(3)??"—"} · 方向命中 {pct(active.accuracy)} · 概率误差 {active.brier?.toFixed(5)??"—"}</p>
    {d&&<div className="grid gap-1 rounded-md bg-surface-2 p-3 text-sm leading-relaxed">
      <p>{methods[model]} · {crossColumns[model].length} 项输入</p><p className={note}>{crossColumns[model].join("、")}</p>
      <p className={note}>最近 {race.observations} 个已核对日期中 {d.days} 天有有效前十，相关性惩罚系数 {d.correlationPenalty.toFixed(2)}。权重为零时继续独立训练。</p>
    </div>}
    <details className={note}><summary className="cursor-pointer py-2">查看与其他模型的排序相关和前十重合 · 全部验证期</summary>
      <table className={cn(table,"mt-3")} aria-label="模型相关性"><thead><tr><th>模型</th><th>排序相关</th><th>前十重合</th></tr></thead>
        <tbody>{peers.map(p=><tr key={p.peer}><td>{names[p.peer]}</td><td>{p.corr?.toFixed(3)??"—"}</td><td>{pct(p.overlap)}</td></tr>)}</tbody></table>
    </details>
    <p className={note}>平均超额为前十中已核对股票的收益率减沪深 300 同期收益率的均值。排序相关按日比较预测名次与实际超额名次，越接近 1 越一致。模型间相关则比较两份预测名次。方向以 50% 为界，概率误差用 Brier 分数，越低越好。两种对照只提供排名。</p>
  </section>;
}

export function CrossPanel({race,origins}:{race:CrossPeriod;origins:CrossSnapshot["origins"]|null}){
  const [stress,setStress]=useState(false);
  const all=race.all.models,live=race.actual,book=race.risk[Number(stress)];
  return <>
    <section className={panel} aria-label="横截面选股">
      <div className={row}><h2 className="text-lg font-medium">横截面选股 · 跑赢沪深 300</h2><span className={note}>{race.h} 个交易日 · 组合前十历史验证</span></div>
      <Facts items={[["组合前十跑赢率",pct(all[6].topRate)],["原排名前十跑赢率",pct(all[7].topRate)],["动量前十跑赢率",pct(all[8].topRate)],["组合前十平均超额",pct(all[6].topMean,3)]]}/>
      <p className={note}>按股票与指数同期收盘收益之差判断，超过零才算跑赢。股票跌 1%、指数跌 2% 也算跑赢。下方是本期相对胜出的估计概率，与股价上涨概率不同。</p>
      <Picks race={race}/>
    </section>
    <Competition race={race}/>
    <section className={panel}>
      <div className={row}><h2 className="text-lg font-medium">逐组剔除</h2><span className={note}>全部验证期 · 固定其他组的相对权重</span></div>
      <table className={table} aria-label="逐组剔除"><thead><tr><th>移除模型</th><th>前十跑赢</th><th>平均超额</th><th>跑赢率变化</th></tr></thead>
        <tbody>{race.omitted.map((a,i)=><tr key={i}><td>{names[i]}</td><td>{pct(a.topRate)}</td><td>{pct(a.topMean,3)}</td>
          <td>{a.topRate===null||all[6].topRate===null?"—":pp(a.topRate-all[6].topRate)+" 点"}</td></tr>)}</tbody></table>
      <p className={note}>逐日去掉一组并重新分配剩余权重。变化单位为百分点，正值说明去掉该组后跑赢率提高。无剩余权重的日期跳过。各组历史相关，差异仅供诊断。</p>
    </section>
    <section className={panel}>
      <div className={row}><h2 className="text-lg font-medium">前十扣费模拟</h2><Button className="h-11" variant="outline" onClick={()=>setStress(!stress)}>成本 {stress?"0.30%":"0.15%"}</Button></div>
      <table className={table} aria-label="前十扣费模拟"><thead><tr><th>模型</th><th>累计净收益</th><th>最大回撤</th><th>平仓笔数</th></tr></thead>
        <tbody>{order.map(i=>{const a=book.models[i];return <tr key={i}><td>{names[i]}</td><td>{pct(a.net)}</td><td>{pct(a.drawdown)}</td><td>{a.trades}</td></tr>;})}</tbody></table>
      <p className={note}>每组单独等额买入前十。次日开盘买入，买入后第 {race.h} 个交易日收盘卖出，预扣往返成本。清仓前不加仓，疑似涨停跳过，跌停或停牌推迟卖出，未卖出按收盘估值。组合跳过 {book.models[6].skipped} 笔、待结 {book.models[6].pending} 笔。这里统计绝对收益，交易时点与超额预测不同。</p>
    </section>
    <section className={panel}>
      <h2 className="text-lg font-medium">首发与训练记录</h2>
      {live?.issued?<Facts items={[["累计首发",String(live.issued)],["已核对",String(live.n)],["实际前十跑赢率",pct(live.models[6].topRate)],["前十已核对",String(live.models[6].topN)]]}/>:
        <p className={note}>{live?"尚无真实首发，等待下一个收盘预测窗口。":"公开版仅展示固定回测，真实首发单独保存在本机。"}</p>}
      <p className={note}>{race.first} 起验证，本次训练使用截至 {race.through} 已到期的 {race.trainingN.toLocaleString("zh-CN")} 条记录。滚动验证沿用 {race.feedback} 条已核对首发。每次只用已到期记录调权，综合前十表现、排序相关、概率误差、模拟净收益和回撤，并对高度同向的模型降权。</p>
      {origins&&<p className={note}>资金数据 {origins.capital.toLocaleString("zh-CN")} 条，其中增量观测 {origins.observed} 条，主力数据始于 {origins.flowStart}。政策、新闻、公告共 {origins.intel.reduce((a,b)=>a+b.n,0).toLocaleString("zh-CN")} 条，其中增量观测 {origins.intel.reduce((a,b)=>a+b.observed,0)} 条。</p>}
      <p className={note}>固定股票池回看有幸存者偏差，历史补采时间和复权行情可能有误差。到期缺少成交记录时不补位。排盘组的增益仍待验证。按 20 期区块重采样 2,000 次，区间未经多重比较校正。正式排名保持独立。</p>
    </section>
  </>;
}

type Stock=Awaited<ReturnType<typeof fetchIndividual>>["cross"][number];
export function StockCross({stock:s,actual}:{stock:Stock;actual:boolean}){
  const v=actual?s.live:s.stats;
  return <section className="grid gap-3 border-t border-border pt-4" aria-label="个股超额预测">
    <div className={row}><h3 className="font-medium">跑赢沪深 300 · {s.h} 日</h3><Link className={link} to="/contest" search={{view:"cross",h:s.h}}>横截面选股 →</Link></div>
    <Facts items={[["预计跑赢概率",pct(s.probs[6])],["全池排名",String(s.ranks[6]??"—")],[actual?"首发方向命中":"历史方向命中",v?rate(v.hits,v.n):"—"],["入选后跑赢",v?.picks?v.won+" / "+v.picks:"—"]]}/>
    <p className={note}>{s.selected?"入选组合前十":"未入选组合前十"} · {crossNames.map((name,i)=>name+" "+pct(s.probs[i])).join(" · ")}</p>
  </section>;
}
