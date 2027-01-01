import {useState} from "react";
import {Link} from "@tanstack/react-router";
import {Button} from "@/components/ui/button";
import type {ExitPeriod} from "@/lib/research/exit-race";
import {regimeNames} from "@/lib/research/regime-state";
import {CALIBRATION_UNIVERSE} from "@/lib/research/calibration-universe";
import type {fetchIndividual} from "@/lib/research/contest-api";

const panel="grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5";
const row="flex flex-wrap items-center justify-between gap-2";
const note="text-xs leading-relaxed text-steel";
const table="w-full table-fixed text-right text-xs tabular sm:text-sm [&_th]:pb-2 [&_th]:font-normal [&_th]:text-steel [&_td]:py-3 [&_tr]:border-b [&_tr]:border-border [&_tr>*:first-child]:text-left";
const modes=["固定止盈止损","持有到期","自适应","模型卖出","自适应＋模型"];
const stockMap=new Map(CALIBRATION_UNIVERSE.map(s=>[s.symbol,s]));
const pct=(n:number|null,d=2)=>n===null?"—":(100*n).toFixed(d)+"%";
const fmt=(n:number|null)=>n===null?"—":n.toFixed(4);
const label=(i:number|null)=>i===null?"暂无":i<0?"动态切换":modes[i%5]+(i>=5?" · 减半":"");
const reasons={due:"到期",stop:"止损",take:"止盈",model:"模型卖出"};
type Props={race:ExitPeriod};
function Stock({symbol}:{symbol:string}){
 const s=stockMap.get(symbol);
 return s?<Link className="inline-grid min-h-11 content-center hover:underline" to="/stock/$code" params={{code:s.code}} hash="individual">
  {s.name}<span className={note}>{s.code}</span></Link>:<span>{symbol}</span>;
}
function Fields({items}:{items:string[][]}){
 return <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{items.map(([k,v])=>
  <div key={k}><dt className={note}>{k}</dt><dd className="mt-1 text-lg font-medium tabular sm:text-xl">{v}</dd></div>)}</dl>;
}

function Today({race:r}:Props){
 const d=r.decision;
 const allocation=d.orders.reduce((s,o)=>s+o.fraction,0);
 const invested=r.positions.reduce((s,o)=>s+o.fraction,0);
 const qualified=r.trials.filter(t=>t.rank.passed).length;
 const reason=!qualified&&r.trials.every(t=>t.rank.reason==="样本不足")?"所有策略近期平仓样本不足":d.reason;
 return <section className={panel}>
  <div className={row}><h2 className="text-lg font-medium">退出策略 · {r.h} 日持有期</h2>
   <span className={note}>{regimeNames[r.key]} · {r.frozen?"首发已锁定":r.actual===undefined?"固定回测":"未留档试算"}</span></div>
  <Fields items={[["本期入选",label(d.choice)],["通过筛选",qualified+" / 10"],["模拟持仓",pct(invested,1)],["计划新增",pct(allocation,1)]]}/>
  <div className="grid gap-1 border-l-2 border-steel bg-surface-2 p-3 text-sm leading-relaxed">
   <p>{r.positions.length?"持仓复核":d.orders.length?"计划开仓":"计划空仓"} · {r.positions.length||d.choice!==null?d.reason:reason}</p>
   <p className={note}>下一交易日 {r.next} · 近 40 日模拟账户回撤 {pct(r.drawdown)}。独立模拟资金，不连接券商。</p>
   <p>动态切换全期扣费收益 {pct(r.stats.net)} · {r.stats.trades} 笔平仓{r.stats.net<0?"，尚未实现盈利。":r.stats.trades?"，历史表现不代表未来收益。":"，暂无有效成交。"} </p>
  </div>
  {!!d.orders.length&&<table className={table} aria-label="模拟新开仓"><thead><tr><th>股票</th><th>原概率</th><th>校准后</th><th>仓位</th><th>止损 / 止盈</th></tr></thead>
   <tbody>{d.orders.map(o=><tr key={o.symbol}><td><Stock symbol={o.symbol}/></td><td>{pct(o.raw,1)}</td><td>{pct(o.p,1)}</td>
    <td>{pct(o.fraction,1)}</td><td>{o.stop===null?"—":pct(o.stop,1)+" / "+pct(o.take,1)}</td></tr>)}</tbody></table>}
  {!!r.positions.length&&<table className={table} aria-label="持仓卖出判断"><thead><tr><th>持仓</th><th>浮动收益</th><th>卖出占优概率</th><th>预计优势</th><th>动作</th></tr></thead>
   <tbody>{r.positions.map(o=>{const s=d.reviews.find(v=>v.symbol===o.symbol);
    return <tr key={o.symbol}><td><Stock symbol={o.symbol}/></td><td>{pct(o.returnNow)}</td><td>{pct(s?.probability??null,1)}</td>
     <td>{pct(s?.edge??null)}</td><td>{s?.sell||o.sellNext?"开盘卖出":"按原策略"}</td></tr>;})}</tbody></table>}
 </section>;
}

function Ranking({race:r}:Props){
 return <section className={panel}>
  <div className={row}><h2 className="text-lg font-medium">策略资格与淘汰</h2><span className={note}>{r.from} 至 {r.date} · 滚动评估</span></div>
  <p className={note}>五种退出方式分别使用原预算和减半预算。按资格、风险调整得分排序，暂停的策略继续模拟，达标后可重新参加。</p>
  <table className={table} aria-label="退出策略排名"><thead><tr><th className="w-1/4">策略</th><th>净收益</th><th className="hidden sm:table-cell">双倍成本</th>
   <th>回撤</th><th className="hidden sm:table-cell">建仓日</th><th>平仓</th><th className="hidden md:table-cell">得分</th><th>资格</th></tr></thead>
   <tbody>{r.trials.map(({rank:t})=><tr key={t.i} className={t.i===r.decision.choice?"bg-surface-2 font-medium":""}>
    <td>{label(t.i)}</td><td>{pct(t.net,1)}</td><td className="hidden sm:table-cell">{pct(t.stress,1)}</td><td>{pct(t.drawdown,1)}</td>
    <td className="hidden sm:table-cell">{t.dates}</td><td>{t.trades}</td><td className="hidden md:table-cell">{t.score.toFixed(3)}</td><td>{t.reason}</td>
   </tr>)}</tbody></table>
  <details className={note}><summary className="cursor-pointer py-2 text-sm">筛选、仓位和退出规则</summary>
   <div className="mt-2 grid gap-2">
    <p>使用盈利竞赛中达到买入条件的候选。近 120 个交易日至少有 60 日记录、10 个产生平仓的信号日与 30 笔平仓。往返 0.15% 和 0.30% 两档成本下均须盈利，最大回撤不超过 18%。风险调整得分结合收益、回撤、胜率、盈亏比和样本天数，须大于零。</p>
    <p>动态账户仅在空仓且校准后盈利概率达到 50% 时建仓。沿用单股上限 20% 与市场环境限额，近 40 日回撤达 4% 时新仓减半，达 8% 暂停。持仓沿用建仓时的退出策略。</p>
    <p>固定止损按 1、3、5 日分别为 2.5%、3.5%、4.5%，止盈为其 1.8 倍。自适应策略以信号日前 14 个交易日的平均真实波幅为基础，按周期和行情调整，止损距离限定为 1.5% 至 7.5%，止盈为其 1.35 至 2 倍。下单前锁定比例，以模拟买入价为基准。</p>
    <p>次日开盘模拟买入，买入当日不卖。未提前退出时，买入后再过 {r.h} 个交易日收盘退出。日内同时触及止盈止损先计止损，跳空按开盘。疑似涨停跳过买入，停牌或疑似跌停顺延卖出。按比例试算，未模拟整手、最低佣金、排队和冲击成本。</p>
   </div>
  </details>
 </section>;
}

function Compare({race:r}:Props){
 const [stress,setStress]=useState(false);
 const sorted=r.trials.slice().sort((a,b)=>a.rank.i-b.rank.i);
 const rows=[{i:-1,book:stress?r.hard:r.stats,chosen:null},...sorted.map(t=>({i:t.rank.i,book:stress?t.hard:t.stats,chosen:t.chosen}))];
 const active=rows[0].book;
 return <section className={panel}>
  <div className={row}><h2 className="text-lg font-medium">同期收益对照</h2>
   <div>{[false,true].map(v=><Button key={String(v)} className="h-11 px-3" aria-pressed={v===stress}
    variant={v===stress?"default":"ghost"} onClick={()=>setStress(v)}>往返 {v?"0.30%":"0.15%"}</Button>)}</div>
  </div>
  <Fields items={[["动态累计净收益",pct(active.net)],["最大回撤",pct(active.drawdown)],["已平仓胜率",pct(active.rate)],["空仓收盘日",active.flat+" 日"]]}/>
  <p className={note}>{r.start} 至 {r.date} · 预热后各账户从现金开始，使用同一买入候选，独立计算实际资金占用。入选日统计动态账户择优的天数，包含没有下单的日期。</p>
  <table className={table} aria-label="同期收益对照"><thead><tr><th className="w-1/4">策略</th><th>净收益</th><th>回撤</th><th>胜率</th>
   <th className="hidden sm:table-cell">平均仓位</th><th>平仓</th><th className="hidden sm:table-cell">入选日</th></tr></thead>
   <tbody>{rows.map(({i,book:b,chosen})=><tr key={i} className={i<0?"bg-surface-2 font-medium":""}>
    <td>{label(i)}</td><td>{pct(b.net,1)}</td><td>{pct(b.drawdown,1)}</td><td>{pct(b.rate,1)}</td>
    <td className="hidden sm:table-cell">{pct(b.exposure,1)}</td><td>{b.trades}</td><td className="hidden sm:table-cell">{chosen??"—"}</td></tr>)}</tbody></table>
  <p className={note}>滚动资格会使用预热段内已知的平仓记录。同期对照从上述日期重新建账，保留所有符合上游条件的候选。动态账户还受到资格、校准和回撤筛选的影响。</p>
 </section>;
}

function Calibrate({race:r}:Props){
 const [choice,setChoice]=useState(-1);
 const t=r.trials.find(t=>t.rank.i===choice)??r;
 const a=t.audit,b=t.stats;
 return <section className={panel} aria-label="盈利概率校准">
  <div className={row}><h2 className="text-lg font-medium">盈利概率校准</h2>
   <select aria-label="核对策略" className="h-11 min-w-0 rounded-md border border-border-strong bg-surface-2 px-2 text-sm"
    value={choice} onChange={e=>setChoice(Number(e.target.value))}>
    {Array.from({length:11},(_,i)=><option key={i} value={i-1}>{label(i-1)}</option>)}</select></div>
  <Fields items={[["校准前误差",fmt(a.raw)],["校准后误差",fmt(a.calibrated)],["平均预测",pct(a.average)],["实际盈利占比",pct(a.rate)]]}/>
  <p className={note}>{a.days} 个信号日 · {a.n} 笔已平仓。仅使用此前已平仓样本校准，在同批成交上比较概率均方误差，越低越好。固定预测 50% 的误差为 0.2500。</p>
  {!!a.n&&<table className={table} aria-label="盈利概率分组"><thead><tr><th>校准区间</th><th>笔数</th><th>原概率</th><th>校准后</th><th>实际盈利</th></tr></thead>
   <tbody>{a.bins.filter(v=>v.n).map(v=><tr key={v.from}><td>{Math.round(v.from*100)}–{Math.round(v.to*100)}%</td><td>{v.n}</td>
    <td>{pct(v.raw,1)}</td><td>{pct(v.average,1)}</td><td>{pct(v.rate,1)}</td></tr>)}</tbody></table>}
  {"orders" in t&&t.orders.length>0&&<table className={table} aria-label="当期策略试算"><thead><tr><th>候选试算</th><th>原概率</th><th>校准后</th><th>止损</th><th>止盈</th></tr></thead>
   <tbody>{t.orders.map(o=><tr key={o.symbol}><td><Stock symbol={o.symbol}/></td><td>{pct(o.raw,1)}</td><td>{pct(o.p,1)}</td>
    <td>{pct(o.stop,1)}</td><td>{pct(o.take,1)}</td></tr>)}</tbody></table>}
  <h3 className="font-medium">近期模拟成交 · 往返 0.15%</h3>
  <p className={note}>止盈 {b.take} 笔 · 止损 {b.stop} 笔 · 模型卖出 {b.sold} 笔 · 剩余持仓 {b.pending} 笔</p>
  {b.fills.length?<table className={table} aria-label="退出模拟成交"><thead><tr><th>股票</th><th>买入</th><th>卖出</th><th>原因</th><th>净收益</th></tr></thead>
   <tbody>{b.fills.map(f=><tr key={f.entry+f.symbol}><td><Stock symbol={f.symbol}/></td><td>{f.entry.slice(2)}</td>
    <td>{f.exit.slice(2)}</td><td>{reasons[f.reason]}</td><td>{pct(f.net)}</td></tr>)}</tbody></table>:<p className={note}>暂无已平仓交易，可切换到候选策略查看。</p>}
 </section>;
}

export function ExitPanel({race:r}:Props){
 const s=r.sale,a=r.actual;
 return <>
  <Today race={r}/><Ranking race={r}/><Compare race={r}/><Calibrate race={r}/>
  <section className={panel} aria-label="卖出时机验证">
   <h2 className="text-lg font-medium">卖出时机验证</h2>
   <Fields items={[["判断次数",String(s.n)],["方向命中",pct(s.n?s.hits/s.n:null)],["触发提前卖出",String(s.signals)],["触发后平均优势",pct(s.edge)]]}/>
   <p className={note}>独立卖出模型按剩余持有期训练，比较下一开盘与到期收盘。预测占优概率至少 55% 且价格优势至少 0.20% 时，次日开盘尝试卖出。判断样本来自原预算的模型卖出账户，含同一持仓的多日判断，到期后再核对。优势按判断日收盘价折算，未考虑能否成交。</p>
   {s.latest.length>0&&<table className={table} aria-label="卖出模型复核"><thead><tr><th>股票</th><th>判断日</th><th>占优概率</th><th>预期优势</th><th>实际优势</th></tr></thead>
    <tbody>{s.latest.map(v=><tr key={v.date+v.symbol}><td><Stock symbol={v.symbol}/></td><td>{v.date.slice(2)}</td><td>{pct(v.probability,1)}</td>
     <td>{pct(v.edge)}</td><td>{pct(v.realized)}</td></tr>)}</tbody></table>}
  </section>
  <section className={panel}><h2 className="text-lg font-medium">首发计划核对</h2>
   {a?<><Fields items={[["已留档",String(a.count)],["已平仓",String(a.stats.trades)],["累计净收益",pct(a.stats.net)],["平仓胜率",pct(a.stats.rate)]]}/>
    {a.recent.map(d=><p key={d.date} className={note}>{d.date} · {d.reason} · 新开 {d.buys} 只 · 卖出 {d.sells} 只</p>)}</>:
    <p className={note}>{a===null?"暂无符合留档时间的计划，错过的日期不会补发。":"公开版展示固定回测，首发记录仅在本机保存。"}</p>}
   <p className={note}>仅按锁定的买入、持有和卖出决定逐日模拟。固定股票池和参数筛选可能带来偏差，无法据此确认实盘收益。</p>
  </section>
 </>;
}

type Detail=Awaited<ReturnType<typeof fetchIndividual>>["exit"][number];
export function StockExit({detail:d}:{detail:Detail}){
 return <section className="grid gap-2 border-t border-border pt-4">
  <div className={row}><h3 className="font-medium">退出策略 · {label(d.choice)}</h3>
   <Link className="inline-flex min-h-11 items-center text-sm text-steel hover:underline" to="/contest" search={{view:"exit",h:d.h}}>查看卖出时机验证 →</Link></div>
  <p className={note}>{d.order?"模拟新仓 "+pct(d.order.fraction)+" · 校准后盈利概率 "+pct(d.order.p):
    d.holding?"当前模拟仓位 "+pct(d.holding.fraction)+" · "+(d.holding.sellNext||d.review?.sell?"次日开盘尝试卖出":"按建仓策略管理"):
    "该股暂无模拟仓位或买入计划"}。账户状态为{d.reason}。</p>
  {d.review&&<p className={note}>提前卖出占优概率 {pct(d.review.probability)} · 预计价格优势 {pct(d.review.edge)}</p>}
 </section>;
}
