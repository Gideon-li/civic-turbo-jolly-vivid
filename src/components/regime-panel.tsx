import {useState} from "react";
import {Link} from "@tanstack/react-router";
import {Button} from "@/components/ui/button";
import {cn} from "@/lib/utils";
import {regimeNames, type RegimeKey} from "@/lib/research/regime-state";
import {gate,candidates,type RegimeRace} from "@/lib/research/regime-race";
import type {fetchContest,fetchIndividual} from "@/lib/research/contest-api";

type Live = Awaited<ReturnType<typeof fetchContest>>["regimeLive"];
type Stock = Awaited<ReturnType<typeof fetchIndividual>>["regime"][number];
const pct = (v?:number|null) => v==null ? "—" : (100*v).toFixed(2)+"%";
const ratio = (v:number,n:number) => pct(n?v/n:null);
const panel="grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5";
const row="flex flex-wrap items-center justify-between gap-2";
const note="text-xs leading-relaxed text-steel";
const link="inline-flex min-h-11 items-center text-sm text-steel hover:underline";
const table="w-full text-right text-xs tabular sm:text-sm [&_th]:pb-2 [&_th]:font-normal [&_th]:text-steel [&_td]:py-3 [&_tr]:border-b [&_tr]:border-border [&_tr>*:first-child]:text-left [&_tr>*:not(:first-child)]:pl-1 sm:[&_tr>*:not(:first-child)]:pl-3";
const rule = "组合上涨概率 ≥ "+Math.round(gate.probability*100)+"%，至少 "+gate.agreement+" 个模型看涨，且同类行情已核对至少 "+gate.support+" 个预测日。";

function Metrics({items}:{items:string[][]}) {
  return <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">{items.map(([label,value])=>
    <div key={label}><dt className={note}>{label}</dt><dd className="mt-1 text-lg font-medium tabular sm:text-xl">{value}</dd></div>)}</dl>;
}
function Interval({interval,label}:{interval:RegimeRace["all"]["all"]["directionInterval"];label:string}){
  const points=(v:number)=>(v>0?"+":"")+(v*100).toFixed(2);
  return <p>{label}{interval?"的 95% 差值区间为 "+points(interval.low)+" 至 "+points(interval.high)+" 个百分点。"+
    (interval.low<=0&&interval.high>=0?"区间含零，尚未确认有稳定差异。":"仍需独立验证。"):"的有效日期不足，暂不估计差值区间。"}</p>;
}

export function RegimePanel({race,live,aligned}:{race:RegimeRace;live:Live;aligned:boolean}) {
  const [recent,setRecent]=useState(false);
  const [key,setKey]=useState<"all"|RegimeKey>("all");
  const {state,signals,h}=race;
  const chosen=signals.filter(s=>s.selected).length;
  const report=recent?race.recent:race.all;
  const stats=report.groups.find(g=>g.key===key)?.stats??report.all;
  const allocation=race.allocations.find(g=>g.key===key)??race;
  const max=Math.max(...signals.map(r=>r.probs[10]));
  const weights=allocation.weights;
  const ranking=candidates.map((name,i)=>({name,i,w:weights[i]})).sort((a,b)=>b.w-a.w||a.i-b.i);
  const scores=stats.models;
  return <>
    <section className={panel} aria-label="行情识别">
      <div className={row}>
        <h2 className="text-xl font-medium">{regimeNames[state.key]} <span className="ml-2 text-sm text-steel">指数{state.trend}</span></h2>
        {aligned?<Link to="/contest" className={link} search={{view:"ranking",h,ml:"regime"}}>全部上涨概率 →</Link>:<span className={note}>等待同期排名</span>}
      </div>
      <Metrics items={[["沪深 300 · 20 日",pct(state.month)],["样本当日上涨占比",pct(state.breadth)],
        ["近 7 日政策 / 门槛",state.policies+" / "+state.policyThreshold+" 条"],["领先行业更替",pct(state.rotation)]]}/>
      <div className={cn(row,note,"border-t border-border pt-3")}><span>近 5 日领先行业 · {state.leaders.join("、")||"暂无"}</span><span>同类权重参考了 {race.support} 个已核对预测日。</span></div>
      <div className="grid gap-2 rounded-md bg-surface-2 px-4 py-3">
        <div className={row}>
          <h3 className="font-medium">高置信度入选 {chosen} / {signals.length} 只</h3>
          {aligned&&<Link className={cn(link,"font-medium text-fg")} aria-label="高置信度排名" to="/contest"
            search={{view:"ranking",h,ml:"regime",high:true}}>高置信度排名 →</Link>}
        </div>
        <p className={note}>{rule}看涨票数统计全部十组，含暂停加权的模型。各组数据相近，票数仅反映方向一致性。</p>
        {!chosen&&<p className="text-sm">本期暂不推荐。{max<gate.probability?"最高上涨概率为 "+pct(max)+"，低于门槛。":
          race.support<gate.support?"同类行情验证日期不足。":"达到概率门槛的股票均未获得足够看涨票。"}</p>}
      </div>
    </section>
    <section className={panel} aria-label="筛选验证">
      <div className={row}>
        <h2 className="text-lg font-medium">筛选验证</h2>
        <div className="flex flex-wrap items-center gap-1">
          <select className="mr-1 min-h-11 rounded-md border border-border-strong bg-surface-2 px-2 text-sm"
            aria-label="回测行情" value={key} onChange={e=>setKey(e.target.value as typeof key)}>
            <option value="all">全部行情</option>
            {report.groups.map(g=><option key={g.key} value={g.key}>{regimeNames[g.key]} · {g.stats.dates} 期</option>)}
          </select>
          {["全部历史","近 60 期"].map((label,i)=><Button key={label} className="h-11 px-2" variant={recent===!!i?"default":"ghost"}
            aria-pressed={recent===!!i} onClick={()=>setRecent(!!i)}>{label}</Button>)}
        </div>
      </div>
      <Metrics items={[["入选后实际上涨",pct(stats.precision)],["同日等量情报组",pct(stats.control)],
        ["入选覆盖率",pct(stats.coverage)],["有入选的预测日",stats.active+" / "+stats.dates]]}/>
      <div className={cn(note,"grid gap-1")}>
        {stats.dates?<p>{stats.from} 至 {stats.to} · {stats.issued.toLocaleString("zh-CN")} 条预测中入选 {stats.selected} 条，已核对 {stats.checked} 条，其中 {stats.rises} 条上涨。同期全样本上涨 {pct(stats.baseRate)}。</p>:<p>所选区间没有这类行情，暂无验证结果。</p>}
        <p>对照取原情报组合当天排名最高的相同数量股票，已核对 {stats.refN} 条。缺失行情不补位，覆盖率按入选数占全部预测数计算。</p>
        {stats.active>0&&stats.active<40&&<p>仅 {stats.active} 个预测日有入选，同一天的多只股票可能一起涨跌，结果容易波动。</p>}
        <Interval interval={stats.pickInterval} label="筛选与同日对照"/>
      </div>
      <div className="grid gap-2 border-t border-border pt-3">
        <h3 className="text-sm font-medium">真实首发 · 全部行情累计</h3>
        <p className={note}>{live?"已留存 "+live.issued+" 条，核对 "+live.n+" 条，方向命中 "+ratio(live.hits,live.n)+"。高置信度入选 "+live.selected+" 条，核对 "+live.checked+" 条，实际上涨 "+ratio(live.rises,live.checked)+"。":
          "首发仅在本机留存，固定回测不计入首发。"}</p>
        {live&&!live.n&&<p className={note}>尚无到期并核对的首发结果，回测与真实表现分开统计。</p>}
      </div>
    </section>
    <section className={panel}>
      <div className={row}><h2 className="text-lg font-medium">分行情竞争</h2>
        <span className={note}>{key==="all"?"全部行情":regimeNames[key]} · {recent?"近 60 期":"全部历史"} · 已核对 {stats.n.toLocaleString("zh-CN")} 条</span>
      </div>
      <Metrics items={[["分行情方向命中",pct(scores[10].accuracy)],["不分行情方向命中",pct(scores[11].accuracy)],
        ["原情报组合命中",pct(scores[12].accuracy)],["分行情概率误差",scores[10].brier?.toFixed(5)??"—"]]}/>
      <div className={cn(note,"grid gap-1")}>
        <Interval interval={stats.directionInterval} label="分行情与不分行情"/>
        <p>两组使用相同的十个候选，分别按行情与统一权重合成。概率误差用 Brier 分数，越低越好。</p>
      </div>
      <p className="text-sm">权重按{regimeNames[key==="all"?state.key:key]}显示，{key==="all"||key===state.key?"本期采用此组。":"本期采用"+regimeNames[state.key]+"组。"}同类已核对 {allocation.support} 期。</p>
      <table className={table} aria-label="分行情竞争"><thead><tr>
        <th>候选模型</th><th>方向命中</th><th>概率误差</th><th className="hidden sm:table-cell">统一权重</th><th>行情权重</th>
      </tr></thead><tbody>{ranking.map(({name,i,w})=><tr key={name}>
        <td>{name}</td><td>{pct(scores[i].accuracy)}</td><td>{scores[i].brier?.toFixed(5)??"—"}</td>
        <td className="hidden sm:table-cell">{pct(race.pooledWeights[i])}</td>
        <td><div className="ml-auto max-w-28">{w?pct(w):"暂停"}<div className="mt-1 h-1 rounded-full bg-border">
          <div className="h-full rounded-full bg-steel" style={{width:pct(w)}}/></div></div></td>
      </tr>)}</tbody></table>
      <p className={note}>上方「回测行情」可切换各组。统计区间只影响历史指标，权重截至 {race.date}。本轮学习已使用 {race.feedback} 条实际首发反馈。</p>
    </section>
    <details className={panel}><summary className="cursor-pointer text-sm">行情识别规则与验证局限</summary>
      <div className={cn("mt-3 grid gap-2",note)}>
        <p>优先识别政策活跃。近 7 日可用的宏观政策标题至少 2 条，且超过此前最多 60 个预测日的第 80 百分位数，至少预热 20 日。该标签只描述发布密度，无法确认行情成因。</p>
        <p>其次识别热点轮动。近 5 日收益前三行业相对前 5 日全部更替，至少两个行业跑赢沪深 300 达 2 个百分点，且至少两个行业新闻热度上升。每个行业至少 3 只样本。</p>
        <p>其余按沪深 300 趋势划分。收盘高于 20 日均线、20 日均线高于 60 日均线，且 20 日涨幅至少 2% 为牛市趋势。反向满足为熊市趋势，其余为震荡整理。</p>
        <p>仅用已到期的预测更新。按预测日归类，最近最多 60 个同类日与全局近 60 日的概率误差加权，同类占比为同类日数除以该日数加 24。全局满 40 期后落后最优误差超过 0.003 暂停投票，仍继续学习和复评。</p>
        <p>看涨从 50% 起算，平盘计入非涨。区间按 20 期区块配对抽样 2,000 次，保留未入选日期。固定股票池、历史补采、周期重叠与多次比较均会影响结果。高置信度是实验筛选条件，无法保证未来上涨。</p>
      </div>
    </details>
  </>;
}

export function StockRegime({stock,actual}:{stock:Stock;actual:boolean}){
  const s=actual?stock.live:stock;
  return <section className="grid gap-3 border-t border-border pt-4" aria-label="个股分行情">
    <div className={row}><h3 className="font-medium">分行情组合 · {regimeNames[stock.key]} · {stock.h} 日</h3>
      <Link className={link} to="/contest" search={{view:"regime",h:stock.h}}>分行情竞赛 →</Link></div>
    <Metrics items={[["上涨概率",pct(stock.probs[10])],["看涨模型",stock.votes+" / 10"],
      [actual?"首发方向命中":"历史方向命中",s?ratio(s.hits,s.n):"—"],["入选后实际上涨",s?ratio(s.rises,s.checked):"—"]]}/>
    <p className="text-sm">高置信度{stock.selected?"已入选":"未入选"} · 同类已核对 {stock.support} 期</p>
    {!stock.selected&&<p className={note}>未通过的条件 · {[stock.probs[10]<gate.probability&&"上涨概率不足",stock.votes<gate.agreement&&"看涨票数不足",stock.support<gate.support&&"同类样本不足"].filter(Boolean).join("、")||"按首发记录保留原决定"}</p>}
    <p className={note}>{rule}本股{actual?"首发":"历史"}已核对 {s?.n??0} 次，入选后核对 {s?.checked??0} 次。</p>
  </section>;
}
