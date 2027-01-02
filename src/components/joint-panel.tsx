import {useState} from "react";
import {Link} from "@tanstack/react-router";
import {Button} from "@/components/ui/button";
import type {JointPeriod} from "@/lib/research/joint-race";
import type {fetchIndividual} from "@/lib/research/contest-api";
import {CALIBRATION_UNIVERSE} from "@/lib/research/calibration-universe";

type Props={race:JointPeriod};
type Audit=JointPeriod["audit"];
type Score=Audit["market"];
const panel="grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5";
const row="flex flex-wrap items-center justify-between gap-2";
const note="text-xs leading-relaxed text-steel";
const table="w-full table-fixed text-right text-xs tabular sm:text-sm [&_th]:pb-2 [&_th]:font-normal [&_th]:text-steel [&_td]:py-2 [&_tr]:border-b [&_tr]:border-border [&_tr>*:first-child]:text-left";
const title="text-lg font-medium";
const more="min-h-11 cursor-pointer py-3 text-sm text-steel";
const wide="hidden sm:table-cell";
const meta=new Map(CALIBRATION_UNIVERSE.map(s=>[s.symbol,s]));
const names=["独立卖出","相对强弱","联合选股","联合调仓","调仓＋止损","联合持有"];
const pct=(n:number|null,d=2)=>n===null?"—":(100*n).toFixed(d)+"%";
const pp=(n:number)=>(n>0?"+":"")+(n*100).toFixed(2);
const accuracy=(s?:Score|null)=>pct(s?.n?s.hits/s.n:null,1);
function Stock({symbol}:{symbol:string}){
 const s=meta.get(symbol);
 return s?<Link className="inline-grid min-h-11 content-center hover:underline" to="/stock/$code" params={{code:s.code}} hash="individual">
  {s.name}<span className={note}>{s.code}</span></Link>:<span>{symbol}</span>;
}

function PredictionTable({audit:a,live=false}:{audit:Audit;live?:boolean}){
 const rows:[string,Score][]=[["沪深300上涨",a.market],["个股跑赢",a.relative],["扣费盈利",a.up],["前十盈利",a.top]];
 return <table className={table} aria-label={live?"首发预测验证":"预测验证"}>
  <thead><tr><th className="w-1/4">目标</th><th>样本</th><th>准确率</th><th>发生率</th><th>Brier</th></tr></thead>
  <tbody>{rows.map(([label,s])=><tr key={label}><td>{label}</td><td>{s.n}</td><td>{accuracy(s)}</td>
   <td>{pct(s.n?s.yes/s.n:null,1)}</td><td>{s.brier?.toFixed(4)??"—"}</td></tr>)}</tbody>
 </table>;
}

function Overview({race:r}:Props){
 const d=r.decision;
 const fields=[["沪深300 上涨概率",pct(r.market)],["跑赢概率超过 50%",r.stocks.filter(s=>s.relative>.5).length+" 只"],
   ["动态回放净收益",pct(r.stats.net)],["比旧版变动",pp(r.stats.net-r.previous.net)+" 个百分点"]];
 return <section className={panel}>
  <div className={row}><h2 className={title}>市场联合 · {r.h} 日持有期</h2>
   <span className={note}>{r.frozen?"已锁定首发":r.actual===undefined?"固定回测":"未留档试算"} · {d.reason}</span></div>
  <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">{fields.map(([k,v])=>
   <div key={k}><dt className={note}>{k}</dt><dd className="mt-1 text-lg font-medium tabular sm:text-xl">{v}</dd></div>)}</dl>
  <p className={note}>行情日 {r.date} · 最近 {r.n} 个已到期信号日参与训练，标签截至 {r.through??"暂无"}。次日开盘模拟买入，再过 {r.h} 个交易日收盘到期。研究结果不参与正式排名或真实交易。</p>
  {(r.leader!==null||r.positions.length>0)&&<div className="grid gap-1 rounded-md bg-surface-2 p-3 text-sm">
   {r.leader!==null&&<p>当日入选策略 · {names[r.leader]}</p>}
   {d.orders.map(o=><div className={row} key={o.symbol}><Stock symbol={o.symbol}/><span>模拟新仓 {pct(o.fraction)}</span>
    {o.stop&&<span>止损 {pct(o.stop)} · 止盈 {pct(o.take)}</span>}</div>)}
   {r.positions.map(o=><div className={row} key={o.symbol}><Stock symbol={o.symbol}/><span>持仓 {pct(o.fraction)}</span>
    <span>{o.sellNext?"排队模拟卖出":"按原策略管理"}</span></div>)}
  </div>}
 </section>;
}

function Attribution({race:r}:Props){
 const a=r.attribution;
 const largest=a.steps.slice(1).sort((x,y)=>Math.abs(y.delta)-Math.abs(x.delta))[0];
 return <section className={panel}>
  <div className={row}><h2 className={title}>旧版动态策略为何错过交易</h2>
   <span className={note}>{r.start} 至 {r.date} · 相差 {pp(a.gap)} 个百分点</span></div>
  <p className="text-sm leading-relaxed">独立卖出策略与旧版动态策略有 {a.paired} 笔同日同股买入。旧版未跟随 {a.missed} 笔，
   其中 {a.reasons.reduce((n,t)=>n+t.wins,0)} 笔盈利、{a.reasons.reduce((n,t)=>n+t.losses,0)} 笔亏损，另有 {a.extra} 笔独有交易。
   {Math.abs(largest.delta)>.00005?"影响最大的一步是"+(largest===a.steps[1]?"改变买入名单与时点":largest.label)+"。":"分步回放未见明显收益差异。"}</p>
  <table className={table} aria-label="策略差距分解"><thead><tr><th className="w-[35%]">按顺序替换规则</th><th>平仓</th><th>净收益</th><th>变化¹</th></tr></thead>
   <tbody>{a.steps.map((s,i)=><tr key={s.label}><td>{i===1?"换买入名单与时点":s.label}</td>
    <td>{s.trades}</td><td>{pct(s.net)}</td><td>{i?pp(s.delta):"—"}</td></tr>)}</tbody>
  </table>
  <p className={note}>¹ 相对上一步的收益变化，单位为百分点。每一步从相同本金重新模拟，保留空仓、持仓冲突和复利。分解结果受替换顺序影响，仅用于事后诊断。</p>
  {a.missed>0&&<details><summary className={more}>展开未跟随原因与盈利样本</summary>
   <table className={table} aria-label="错过原因"><thead><tr><th className="w-[43%]">未跟随原因</th><th>笔数</th><th>盈</th><th>亏</th><th>笔均</th></tr></thead>
    <tbody>{a.reasons.map(s=><tr key={s.reason}><td>{s.reason}</td><td>{s.count}</td><td>{s.wins}</td>
     <td>{s.losses}</td><td>{pct(s.mean,1)}</td></tr>)}</tbody></table>
   <p className={note+" my-3"}>按独立卖出账户已平仓交易核对。笔均为未加权单笔净收益，不能直接相加。以下最多显示五笔收益最高的遗漏交易。</p>
   {a.examples.map(e=><div className={row+" border-b border-border text-xs"} key={e.date+e.symbol}><Stock symbol={e.symbol}/>
    <span>{e.entry} 至 {e.exit}</span><span>{pct(e.net)}</span><span className={note}>{e.reason}</span></div>)}
  </details>}
 </section>;
}

function Ranking({race:r}:Props){
 const [search,setSearch]=useState(""),[page,setPage]=useState(0);
 const query=search.trim().toLowerCase();
 const sorted=[...r.stocks].sort((a,b)=>b.up-a.up||a.symbol.localeCompare(b.symbol));
 const rows=sorted.filter(({symbol})=>{
   const s=meta.get(symbol);
   return !query||symbol.includes(query)||s?.name.includes(query)||s?.industry.includes(query);
 });
 const pages=Math.max(1,Math.ceil(rows.length/10)),current=Math.min(page,pages-1);
 return <section className={panel}>
  <div className={row}><h2 className={title}>个股联合盈利概率</h2>
   <input type="search" aria-label="查找联合预测股票" value={search} placeholder="代码、名称或行业"
    onChange={e=>{setSearch(e.target.value);setPage(0);}} className="min-h-11 w-full min-w-0 rounded-md border border-border bg-surface-2 px-3 text-sm sm:w-52"/></div>
  <p className={note}>按扣费盈利概率从高到低排列。跑赢比较个股与沪深300的同期涨幅，大盘下跌时，跑赢也可能亏损。点股票查看两种市场情形。</p>
  <table className={table} aria-label="联合盈利概率排名"><thead><tr><th className="w-[27%] sm:w-1/5">股票</th><th>跑赢</th><th aria-sort="descending">盈利 ↓</th>
   <th className={wide}>大盘涨时</th><th className={wide}>大盘未涨时</th><th>预计净收益</th><th>历史命中</th></tr></thead>
   <tbody>{rows.slice(current*10,current*10+10).map(s=><tr key={s.symbol}>
    <td><Stock symbol={s.symbol}/></td><td>{pct(s.relative,1)}</td><td className="font-medium">{pct(s.up,1)}</td>
    <td className={wide}>{pct(s.marketUp,1)}</td><td className={wide}>{pct(s.marketDown,1)}</td>
    <td>{pct(s.edge)}</td><td>{accuracy(r.audit.symbols[s.symbol])}</td></tr>)}</tbody>
  </table>
  {!rows.length&&<p className={note}>未匹配到股票，可尝试其他代码或行业。</p>}
  <div className={row}><span className={note}>共 {rows.length} 只 · {current+1} / {pages} 页</span>
   <div className="flex gap-2"><Button variant="outline" size="sm" disabled={!current} onClick={()=>setPage(current-1)}>上一页</Button>
    <Button variant="outline" size="sm" disabled={current+1>=pages} onClick={()=>setPage(current+1)}>下一页</Button></div></div>
  <p className={note}>按大盘上涨概率加权合并两种情形下的盈利概率和净收益。历史命中为该股到期扣费盈利方向的回放准确率，未使用提前卖出条件。</p>
 </section>;
}

function Comparison({race:r}:Props){
 const accounts:[string,JointPeriod["stats"]][]=[["新版动态",r.stats],["取消准入后复核",r.unchecked],["旧版动态",r.previous],
  ...[...r.trials].sort((a,b)=>a.rank.i-b.rank.i).map(t=>[names[t.rank.i],t.stats] as [string,typeof r.stats])];
 return <section className={panel}>
  <div className={row}><h2 className={title}>同一时段的账户表现</h2><span className={note}>{r.start} 至 {r.date} · 往返成本 0.15%</span></div>
  <table className={table} aria-label="联合账户表现"><thead><tr><th className="w-[24%]">策略</th><th>净收益</th><th>最大回撤</th>
   <th>平仓胜率</th><th>平均仓位</th><th className={wide}>平仓笔数</th></tr></thead>
   <tbody>{accounts.map(([name,s],i)=><tr key={name} className={!i?"bg-surface-2 font-medium":""}><td>{name}</td>
    <td>{pct(s.net)}</td><td>{pct(s.drawdown,1)}</td><td>{pct(s.rate,1)}</td><td>{pct(s.exposure,1)}</td><td className={wide}>{s.trades}</td></tr>)}</tbody></table>
  <p className={note}>新版动态平仓 {r.stats.trades} 笔，盈利 {r.stats.wins} 笔，收盘空仓 {r.stats.flat} / {r.stats.days} 天。同样的买卖计划把往返成本加倍至 0.30% 后，净收益 {pct(r.stress)}。低仓位也会降低波动和亏损，需同时检查胜率与覆盖。</p>
  <p className={note}>所有账户从相同日期空仓起步，净值含未平仓浮动盈亏。独立卖出沿用旧版盈利竞赛候选，其余策略从相对强弱和联合预测中选股。动态切换只看当时可见的结果，无法预先确定整段回测的赢家。</p>
 </section>;
}

function Competition({race:r}:Props){
 return <section className={panel}>
  <div className={row}><h2 className={title}>哪些策略通过了筛选</h2><span className={note}>滚动评估 · {r.from} 至 {r.date}</span></div>
  <table className={table} aria-label="联合策略排名"><thead><tr><th className="w-[23%]">策略</th><th>净收益</th><th className={wide}>双倍成本</th>
   <th className={wide}>近60日</th><th>准入后¹</th><th className={wide}>得分</th><th>入场日²</th><th>状态</th></tr></thead>
   <tbody>{r.trials.map(({rank:t,entries})=><tr key={t.i} className={r.leader===t.i?"bg-surface-2":""}><td>{names[t.i]}</td>
    <td>{pct(t.net,1)}</td><td className={wide}>{pct(t.stress,1)}</td><td className={wide}>{pct(t.recent,1)}</td>
    <td>{t.gate.trades?pct(t.gate.net,1):"—"}</td><td className={wide}>{t.score.toFixed(3)}</td><td>{entries}</td><td>{t.reason}</td>
   </tr>)}</tbody></table>
  <p className={note}>¹ 单独模拟每组策略只在初筛达标后进场的收益，按双倍成本计算。² 动态回放全期内分配新仓的信号日数。暂停期间仍继续收集验证结果。</p>
  <details className={note}><summary className={more}>查看准入、淘汰与风险控制规则</summary>
   <div className="grid gap-2">
    <p>初筛回看最多 180 个交易日。至少有 60 日记录、10 个产生平仓的信号日和 30 笔平仓，正常及双倍成本下均须盈利，回撤不超过 15%。综合两档收益、近 60 日表现、回撤和样本量评分，得分须大于零。</p>
    <p>复核初筛后的交易。未满 5 个信号日或 15 笔平仓时，仅分配四分之一预算。样本达标后亏损或持平，或复核账户回撤达 8%，暂停该策略。合格且有候选的策略按得分竞争，领先不足 0.01 时原策略留任。全部落选则空仓。</p>
    <p>相对强弱仅按跑赢概率选股。联合组还要求扣费盈利概率超过 50% 且预期净收益为正。每个行业最多一只，共五只。联合调仓随大盘概率调整预算，调仓＋止损再叠加自适应止盈止损。联合持有等到期，其余使用独立卖出模型。</p>
    <p>持仓期间不加仓，沿用开仓时的退出规则。近 40 日回撤达到 4% 时新仓减半，达到 8% 时暂停。买入当天不卖，疑似涨停跳过买入，停牌或疑似跌停延后卖出。未模拟整手、最低佣金及冲击成本。</p>
   </div>
  </details>
 </section>;
}

function Validation({race:r}:Props){
 const a=r.actual;
 return <section className={panel}>
  <h2 className={title}>预测准确率与实际发生率</h2>
  <PredictionTable audit={r.audit}/>
  <p className="text-sm leading-relaxed">在同一批到期样本中，始终判断个股扣费后不会盈利，准确率为 {pct(1-r.audit.up.yes/r.audit.up.n)}。
   联合模型的准确率为 {pct(r.audit.up.hits/r.audit.up.n)}。{r.audit.up.hits<=r.audit.up.n-r.audit.up.yes?"当前未超过这一基准。":""}</p>
  {r.blend&&<div className="grid gap-2 rounded-md bg-surface-2 p-3">
   <h3 className="text-sm font-medium">大盘概率如何得出</h3>
   <p className={note}>按近 180 个交易日内各方法已到期的预测误差调整权重。误差越小，权重越高。</p>
   <table aria-label="大盘概率竞争" className={table}><thead><tr><th className="w-[32%]">预测方法</th><th>上涨概率</th><th>权重</th><th>回放 Brier</th></tr></thead>
    <tbody>{["动量与广度","历史上涨频率","中性基准"].map((s,i)=><tr key={s}><td>{s}</td>
     <td>{pct([r.blend!.raw,r.blend!.base,.5][i],1)}</td><td>{pct(r.blend!.weights[i],1)}</td>
     <td>{[r.audit.raw.brier,r.audit.base.brier,.25][i]?.toFixed(4)??"—"}</td></tr>)}
     <tr className="font-medium"><td>加权结果</td><td>{pct(r.market,1)}</td><td>100%</td><td>{r.audit.market.brier?.toFixed(4)??"—"}</td></tr>
    </tbody></table>
  </div>}
  <p className={note}>按 50% 划分方向。发生率是样本中实际满足目标的比例，前十按当天盈利概率选取。Brier 为概率预测的均方误差，越低越好，始终预测 50% 时为 0.25。大盘每天只计一次，个股按股票和日期计数，同日及重叠周期的样本相互关联。</p>
  <p className={note}>训练采用滚动岭回归。大盘使用指数动量、波动和样本股涨跌广度。个股使用横截面模型输出与相对动量，分别估计跑赢概率及两种市场条件下的盈利情况。仅核对已到期且行情完整的记录。固定股票池、历史回填和本轮参数选择可能引入偏差。</p>
  <h3 className="border-t border-border pt-4 font-medium">首发预测与实际行情</h3>
  {a?<><p className={note}>{a.account.from} 起留档 {a.account.count} 期 · 模拟平仓 {a.account.stats.trades} 笔 · 净收益 {pct(a.account.stats.net)} · 平仓胜率 {pct(a.account.stats.rate)}</p>
   <PredictionTable audit={a.audit} live/>
   {a.audit.recent.map(d=><p key={d.date} className={note}>{d.date} 发布 · {d.due} 到期 · 大盘上涨概率 {pct(d.p)} · 实际涨跌 {pct(d.realized)} · 个股盈利判断命中 {d.hits}/{d.n}</p>)}
  </>:<p className={note}>{a===null?"尚无符合时间与行情条件的首发记录。错过的日期不会补发。":"公开版仅展示固定回测，首发预测在本机保存。"}</p>}
  <p className={note}>首发时锁定概率与模拟交易决定，后续训练不会改写。回放和模拟均不能证明实盘盈利。</p>
 </section>;
}

export function JointPanel({race}:Props){
 return <><Overview race={race}/><Attribution race={race}/><Comparison race={race}/><Competition race={race}/>
  <Validation race={race}/><Ranking race={race}/></>;
}

type Detail=Awaited<ReturnType<typeof fetchIndividual>>["joint"][number];
export function StockJoint({stock:s}:{stock:Detail}){
 return <section className="grid gap-2 border-t border-border pt-4">
  <div className={row}><h3 className="font-medium">联合盈利概率 {pct(s.up)}</h3>
   <Link className="inline-flex min-h-11 items-center text-sm text-steel hover:underline" to="/contest" search={{view:"joint",h:s.h}}>市场联合 →</Link></div>
  <p className={note}>沪深300 上涨概率 {pct(s.market)} · 个股跑赢概率 {pct(s.relative)} · 预计净收益 {pct(s.edge)}</p>
  <p className={note}>大盘上涨时盈利概率 {pct(s.marketUp)}，未涨时 {pct(s.marketDown)}。次日开盘模拟买入，预计 {s.ref} 到期，含 0.15% 往返成本。</p>
  <p className={note}>该股扣费盈利方向 · 历史命中 {accuracy(s.score)}（{s.score?.n??0} 期） · 首发命中 {accuracy(s.actual)}（{s.actual?.n??0} 期） · {s.frozen?"已留档":"回放试算"}</p>
 </section>;
}
