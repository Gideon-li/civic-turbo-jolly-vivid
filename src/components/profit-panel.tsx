import {useState} from "react";
import {Link} from "@tanstack/react-router";
import {Button} from "@/components/ui/button";
import {crossNames} from "@/lib/research/cross-features";
import {regimeNames} from "@/lib/research/regime-state";
import {CALIBRATION_UNIVERSE} from "@/lib/research/calibration-universe";
import type {ProfitPeriod} from "@/lib/research/profit-race";
import type {fetchIndividual} from "@/lib/research/contest-api";
import {cn} from "@/lib/utils";

const stocks=new Map(CALIBRATION_UNIVERSE.map(s=>[s.symbol,s]));
const names=[...crossNames,"原组合 C1"];
const labels=["动态竞赛","原组前五","同仓原组","取消止盈止损"];
const pct=(v?:number|null,d=2)=>v==null?"—":(100*v).toFixed(d)+"%";
const panel="grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5";
const row="flex flex-wrap items-center justify-between gap-2";
const note="text-xs leading-relaxed text-steel";
const field="h-11 min-w-0 rounded-md border border-border-strong bg-surface-2 px-2 text-sm text-fg";
const table="w-full table-fixed text-right text-xs tabular sm:text-sm [&_th]:pb-2 [&_th]:font-normal [&_th]:text-steel [&_td]:py-3 [&_tr]:border-b [&_tr]:border-border [&_tr>*:first-child]:text-left";
const reason={stop:"止损",take:"止盈",due:"到期",model:"模型卖出"};
type Props={race:ProfitPeriod};
type Report=ProfitPeriod["reports"][number];
function Facts({items}:{items:string[][]}){
 return <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{items.map(([k,v])=>
  <div key={k}><dt className={note}>{k}</dt><dd className="mt-1 text-lg font-medium tabular sm:text-xl">{v}</dd></div>)}</dl>;
}
function Switch({names,index,set}:{names:string[];index:number;set:(i:number)=>void}){
 return <div className="flex flex-wrap gap-1">{names.map((n,i)=><Button key={n} variant={i===index?"default":"ghost"}
  aria-pressed={i===index} className="h-11 px-3 text-xs sm:text-sm" onClick={()=>set(i)}>{n}</Button>)}</div>;
}
function StockLink({symbol}:{symbol:string}){
 const s=stocks.get(symbol);
 return s?<Link to="/stock/$code" params={{code:s.code}} hash="individual" className="grid min-h-11 content-center gap-1 hover:underline">
  {s.name}<span className={note}>{s.code}</span></Link>:<span>{symbol}</span>;
}

function Plan({race:r}:Props){
 const [choice,setChoice]=useState(-1);
 const orders=choice<0?r.orders:r.candidates[choice];
 const fraction=r.orders.reduce((s,v)=>s+v.fraction,0);
 const performance=r.reports[0].books[0].all;
 const error=r.calibration.brier;
 const sorted=orders.slice().sort((a,b)=>(b.expected??-Infinity)-(a.expected??-Infinity)||b.p-a.p);
 return <section className={panel} aria-label="模拟交易计划">
  <div className={row}><h2 className="text-lg font-medium">盈利竞赛 · {r.h} 日持有期</h2>
   <span className={note}>{regimeNames[r.key]} · {r.frozen?"首发已锁定":r.actual!==undefined?"尚未留档":"固定回测"}</span></div>
  <Facts items={[["本期胜出",r.winner===null?"暂无":names[r.winner]],["当前仓位",pct(r.exposure,1)],
    ["计划新开仓",pct(fraction,1)],["预计保留现金",pct(Math.max(0,1-r.exposure-fraction),1)]]}/>
  <div className="grid gap-2">
   <div role="img" aria-label={"计划总仓位 "+pct(fraction+r.exposure,1)} className="flex h-2 overflow-hidden rounded-full bg-surface-2">
    <div className="bg-fg" style={{width:pct(r.exposure)}}/><div className="bg-steel" style={{width:pct(fraction)}}/>
   </div>
   <div className={cn(row,note)}><span>近 40 日账户回撤 {pct(r.drawdown)}</span><span>下一开盘日 {r.next}</span></div>
  </div>
  <div className="border-l-2 border-steel bg-surface-2 px-3 py-3 text-sm leading-relaxed" role="status">
   {r.orders.length?"计划新开 "+r.orders.length+" 只":r.positions.length?"维持持仓":"计划空仓"} · {r.reason}
   <p className={note}>独立模拟账户，按次日开盘价计算。只记录计划与模拟成交，不连接券商。盈利概率按扣费后收益大于零估计。</p>
   <p className="mt-2 text-sm" aria-label="历史验证提示">全期回测扣费后 {pct(performance.net)}，{performance.trades} 笔平仓，胜率 {pct(performance.rate)}。
    {error!==null&&error>=.25?"盈利概率误差未优于固定预测 50% 的基准。":""}</p>
  </div>
  {r.positions.length>0&&<table className={table} aria-label="当前模拟持仓"><thead><tr><th>股票</th><th>买入日</th><th>仓位</th><th>浮动收益</th></tr></thead>
   <tbody>{r.positions.map(s=><tr key={s.symbol}><td><StockLink symbol={s.symbol}/></td><td>{s.entry}</td>
    <td>{pct(s.fraction)}</td><td>{pct(s.returnNow)}</td></tr>)}</tbody></table>}
  <div className={row}><h3 className="font-medium">{choice<0?"下一交易日计划":"候选模拟 · 不执行"}</h3>
   <select className={field} value={choice} aria-label="查看候选组合" onChange={e=>setChoice(Number(e.target.value))}>
    <option value={-1}>本期计划</option>{names.map((n,i)=><option value={i} key={n}>{n}</option>)}
   </select></div>
  {sorted.length?<table className={table} aria-label="盈利预测与仓位"><thead><tr><th>股票</th>
   <th>预期净收益 ↓</th><th>盈利概率</th><th className="hidden md:table-cell">下行风险</th>
   <th>{choice<0?"计划仓位":"试算仓位"}</th><th className="hidden sm:table-cell">止损 / 止盈</th></tr></thead>
   <tbody>{sorted.map(s=><tr key={s.symbol}><td><StockLink symbol={s.symbol}/></td>
    <td>{pct(s.expected)}<div className={cn(note,"md:hidden")}>下行 {pct(s.downside)}</div></td>
    <td>{pct(s.probability)}<div className={note}>{s.n} 笔</div></td>
    <td className="hidden md:table-cell">{pct(s.downside)}</td><td>{pct(s.fraction,1)}</td>
    <td className="hidden sm:table-cell">−{pct(s.stop,1)} / +{pct(s.take,1)}</td></tr>)}</tbody>
   </table>:<p className={note}>{choice<0?"本期无新增交易。可切换候选组合，查看各模型的试算结果。":"该模型本期没有有效排序。"}</p>}
  {sorted[0]&&<p className={note}>按买入价下跌 {pct(sorted[0].stop,1)} 止损、上涨 {pct(sorted[0].take,1)} 止盈。买入当日不卖出。下行风险为每笔亏损额占投入的平均比例，盈利笔按零计。样本来自各候选账户。</p>}
 </section>;
}

function Chart({curve}:{curve:Report["curve"]}){
 const levels=curve.flatMap(v=>[v.nav,v.base]);
 const low=Math.min(1,...levels),high=Math.max(1.001,...levels);
 const y=(v:number)=>10+130*(high-v)/(high-low);
 const line=(k:"nav"|"base")=>curve.map((v,i)=>[i*600/Math.max(1,curve.length-1),y(v[k])].join(",")).join(" ");
 return <figure className="grid gap-2">
  <figcaption className={cn(row,note)}><span>累计净值 · 初始 1.00</span><span className="flex items-center gap-2">
   <i className="w-5 border-t-2 border-fg"/>动态竞赛<i className="w-5 border-t-2 border-dashed border-steel"/>原组前五</span></figcaption>
  <div className="flex gap-3"><div className={cn(note,"flex flex-col justify-between tabular")}><span>{high.toFixed(2)}</span><span>{low.toFixed(2)}</span></div>
   <svg viewBox="0 0 600 150" preserveAspectRatio="none" className="h-40 w-full min-w-0" role="img" aria-label="动态竞赛与原组合净值走势">
    <path d={"M0 "+y(1)+" H600"} className="stroke-border-strong"/>
    <polyline className="stroke-steel" points={line("base")} fill="none" strokeWidth="1.5" strokeDasharray="4 3" vectorEffect="non-scaling-stroke"/>
    <polyline className="stroke-fg" points={line("nav")} fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
   </svg></div>
  <div className={cn(row,note)}><span>{curve[0].date}</span><span>{curve.at(-1)!.date}</span></div>
 </figure>;
}

function Results({race:r}:Props){
 const [cost,setCost]=useState(0),[recent,setRecent]=useState(0),[which,setWhich]=useState(0);
 const report=r.reports[cost],active=report.books[which];
 const period=recent?"recent":"all",a=report.books[0][period];
 const path=recent?report.curve.filter(d=>d.date>=r.recent):report.curve;
 const base=report.curve[report.curve.length-path.length-1];
 const curve=path.map(d=>({...d,nav:d.nav/(base?.nav??1),base:d.base/(base?.base??1)}));
 return <section className={panel} aria-label="收益验证">
  <div className={row}><h2 className="text-lg font-medium">扣费收益验证</h2>
    <Switch names={["往返 0.15%","往返 0.30%"]} index={cost} set={setCost}/></div>
  <div className={row}><Switch names={["全部验证期","近 60 日"]} index={recent} set={setRecent}/><span className={note}>滚动回测 · {a.days} 个交易日</span></div>
  <Facts items={[["累计净收益",pct(a.net)],["最大回撤",pct(a.drawdown)],["已平仓胜率",pct(a.rate)],["空仓收盘日",String(a.flat)]]}/>
  <Chart curve={curve}/>
  <table className={table} aria-label="盈利组合对照"><thead><tr><th className="w-1/4">策略</th><th>净收益</th><th>最大回撤</th>
    <th>胜率</th><th className="hidden sm:table-cell">盈亏比</th><th className="hidden md:table-cell">平均仓位</th><th>平仓</th></tr></thead>
    <tbody>{report.books.map((b,i)=>{const m=b[period];return <tr key={i} className={i===0?"bg-surface-2 font-medium":""}>
     <td>{labels[i]}</td><td>{pct(m.net)}</td><td>{pct(m.drawdown)}</td><td>{pct(m.rate,1)}</td>
     <td className="hidden sm:table-cell">{m.payoff?.toFixed(2)??"—"}</td><td className="hidden md:table-cell">{pct(m.exposure,1)}</td><td>{m.trades}</td>
    </tr>;})}</tbody>
  </table>
  <p className={note}>动态竞赛平均仓位 {pct(a.exposure,1)}，已平仓 {a.wins} 胜 / {a.trades} 笔，平均盈利与平均亏损之比 {a.payoff?.toFixed(2)??"—"}。原组前五按 C1 满仓等分。同仓原组沿用动态计划的日期、名额和仓位。取消止盈止损沿用动态计划选股。三个对照均按到期退出，各账户资金占用独立，实际模拟成交可能不同。</p>
  <div className={row}><h3 className="font-medium">模拟成交 · 全部验证期</h3>
   <select aria-label="成交组合" className={field} value={which} onChange={e=>setWhich(+e.target.value)}>{labels.map((s,i)=><option key={s} value={i}>{s}</option>)}</select></div>
  <p className={note}>止盈 {active.takes} 笔 · 止损 {active.stops} 笔 · 未平仓 {active.pending} 笔 · 跳过买入 {active.skipped} 次 · 卖出受阻 {active.blocked} 次</p>
  <Trades book={active}/>
 </section>;
}

function Trades({book}:{book:Report["books"][number]}){
 return book.fills.length?<table className={table} aria-label="最近平仓记录"><thead><tr><th>股票</th><th>买入日</th><th>卖出日</th><th>原因</th><th>净收益</th></tr></thead>
   <tbody>{book.fills.map(f=><tr key={f.symbol+f.entry}><td><StockLink symbol={f.symbol}/></td><td>{f.entry.slice(2)}</td>
    <td>{f.exit.slice(2)}</td><td>{reason[f.reason]}</td><td>{pct(f.net)}</td></tr>)}</tbody>
  </table>:<p className={note}>暂无已平仓记录。</p>;
}

function Competition({race:r}:Props){
 const [sort,setSort]=useState(0);
 const models=r.ranks.slice().sort((a,b)=>sort===0?b.score-a.score:sort===1?b.net-a.net:a.drawdown-b.drawdown);
 const live=r.actual;
 return <>
  <section className={panel}>
   <div className={row}><h2 className="text-lg font-medium">七组模型竞争</h2>
    <select aria-label="竞赛排序" className={field} value={sort} onChange={e=>setSort(+e.target.value)}>
      <option value={0}>综合得分优先</option><option value={1}>净收益优先</option><option value={2}>低回撤优先</option>
    </select></div>
   <p className={note}>{r.from} 至 {r.date} · 各候选按行业分散、最多五只，各占 20%。用独立账户持续记录表现，动态组合空仓时仍更新。</p>
   <table className={table} aria-label="模型盈利排名">
    <thead><tr><th>模型</th><th>净收益</th><th className="hidden sm:table-cell">双倍成本</th><th>回撤</th>
     <th className="hidden md:table-cell">盈亏比</th><th className="hidden sm:table-cell">胜率</th><th>得分</th><th>资格</th></tr></thead>
    <tbody>{models.map(m=><tr key={m.i} className={m.i===r.winner?"bg-surface-2 font-medium":""}>
     <td>{names[m.i]}<div className={note}>{m.trades} 笔</div></td><td>{pct(m.net,1)}</td><td className="hidden sm:table-cell">{pct(m.stress,1)}</td>
     <td>{pct(m.drawdown,1)}</td><td className="hidden md:table-cell">{m.payoff?.toFixed(2)??"—"}</td>
     <td className="hidden sm:table-cell">{pct(m.rate,1)}</td><td>{m.score.toFixed(3)}</td><td>{m.reason}</td></tr>)}</tbody>
   </table>
   <p className={note}>最近 120 个交易日内至少有 60 日记录、10 个建仓信号日和 30 笔平仓。两档成本下均须盈利，最大回撤不超过 18%，风险调整得分为正。结合收益、回撤、胜率、盈亏比及样本量择优。{r.frozen?"表格按当前数据复算，已锁定的首发不随重算改变。":""}</p>
   <div className={row}><h3 className="font-medium">扣费盈利预测核对</h3><span className={note}>滚动回测 · 往返 0.15%</span></div>
   <Facts items={[["核对笔数",String(r.calibration.n)],["平均预期",pct(r.calibration.expected)],["平均实现",pct(r.calibration.realized)],["概率误差",r.calibration.brier?.toFixed(4)??"—"]]}/>
   <p className={note}>每笔都预测 50% 的误差为 0.2500，越低越好。预期与实现按已平仓交易逐笔平均，累计净收益按账户资金计算。</p>
   <details className={note}><summary className="cursor-pointer py-2 text-sm">学习方式、仓位规则与模拟限制</summary>
    <div className="grid gap-2 pt-2">
     <p>先按独立模型的跑赢概率选股，再用已平仓交易估计绝对盈利概率和净收益。信号日等权，历史分数越接近权重越大。同行情样本较少时向整体结果平滑。概率误差为预测盈利概率与实际盈亏标记的均方误差，越低越好。</p>
     <p>盈利概率至少 50%，预期净收益高于平均下行风险的 15%。单只上限 20%，单只计划风险预算 0.6%。强势行情总仓位不超过 80%，弱势 30%，其他行情 60%。近 40 个收盘日净值回撤达 4% 时新仓减半，达 8% 暂停开仓，滚动回撤恢复后再评估。</p>
     <p>止损幅度按 1、3、5 日分别设为 2.5%、3.5%、4.5%，止盈距离为止损的 1.8 倍。买入后再过 {r.h} 个交易日收盘退出，未清仓不加仓。跳空越过阈值按开盘价，日内同时触发先计止损。疑似涨停跳过买入，停牌或疑似跌停延后卖出。跳空与延期可能使实际损失超过预算。</p>
     <p>净值包含持仓估值并预扣往返成本。压力测试保持计划不变。固定股票池有幸存者偏差，行情可能修订。按比例模拟，未计整手限制、最低佣金和冲击成本。日线无法确认盘中成交顺序和排队情况，回测与首发模拟均不代表实盘收益。</p>
    </div>
   </details>
  </section>
  <section className={panel} aria-label="盈利首发核对">
   <h2 className="text-lg font-medium">首发计划与后续模拟</h2>
   {live?<><p className={note}>{live.start} 起留档 {live.count} 期，累计发出 {live.issued} 笔模拟计划。只按已锁定计划和后续日线重放，未留档日期不补发。</p>
    <Facts items={[["累计净收益",pct(live.stats.all.net)],["已平仓",String(live.stats.all.trades)],["平仓胜率",pct(live.stats.all.rate)],["最大回撤",pct(live.stats.all.drawdown)]]}/>
    {live.calibration.n>0?<Facts items={[["核对笔数",String(live.calibration.n)],["平均预期",pct(live.calibration.expected)],["平均实现",pct(live.calibration.realized)],["概率误差",live.calibration.brier?.toFixed(4)??"—"]]}/>:
      <p className={note}>尚无首发平仓记录，暂时无法验证盈利概率。</p>}
    <ul className="grid gap-2 text-sm">{live.latest.map(d=><li className={row} key={d.date}>
      <span>{d.date} · {d.winner===null?"无胜出":names[d.winner]}</span>
      <span className={note}>{d.reason} · {d.orders.length} 只 · {pct(d.fraction,1)}</span></li>)}</ul>
    <Trades book={live.stats}/>
   </>:<p className={note}>{live===null?"尚无符合留档时间的完整计划。":"公开版仅展示固定回测，首发保存在本机。"}</p>}
   {r.legacy&&<details className={note}><summary className="cursor-pointer py-3 text-sm">旧版首发 · {r.legacy.count} 期，单独核对</summary>
    <p>旧版账户继续按原计划重放，未计入新版胜率。累计净收益 {pct(r.legacy.stats.all.net)}，已平仓 {r.legacy.stats.all.trades} 笔。</p>
    {r.legacy.latest.map(d=><p className="mt-2" key={d.date}>{d.date} · {d.orders.length} 只 · {pct(d.fraction,1)} · {d.reason}</p>)}
    <Trades book={r.legacy.stats}/>
   </details>}
  </section>
 </>;
}

export function ProfitPanel({race}:Props){
 return <><Plan race={race}/><Results race={race}/><Competition race={race}/></>;
}

type Stock=Awaited<ReturnType<typeof fetchIndividual>>["profit"][number];
export function StockProfit({stock:s}:{stock:Stock}){
 const pick=s.order;
 return <section className="grid gap-3 border-t border-border pt-4" aria-label="个股盈利竞赛">
  <div className={row}><h3 className="font-medium">盈利竞赛 · {pick?"计划开仓":s.holding?"模拟持仓":"未计划开仓"}</h3>
   <Link to="/contest" search={{view:"profit",h:s.h}} className="inline-flex min-h-11 items-center text-sm text-steel hover:underline">查看盈利竞赛 →</Link></div>
  {pick&&<Facts items={[["盈利概率",pct(pick.probability)],["预期净收益",pct(pick.expected)],["计划仓位",pct(pick.fraction)],["止损 / 止盈",pct(pick.stop,1)+" / "+pct(pick.take,1)]]}/>}
  {s.holding&&<p className={note}>当前模拟仓位 {pct(s.holding.fraction)} · 买入日 {s.holding.entry} · 浮动收益 {pct(s.holding.returnNow)}</p>}
  <p className={note}>下一开盘日 {s.next} · {s.winner===null?"无胜出模型":names[s.winner]} · {s.reason}。{s.forecasts.length?"进入 "+s.forecasts.map(f=>names[f.i]).join("、")+" 的候选名单。":"未进入七组候选名单。"}仅供模拟研究。</p>
 </section>;
}
