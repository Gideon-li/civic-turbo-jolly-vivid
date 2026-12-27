import {useState} from "react";
import {Link} from "@tanstack/react-router";
import {Button} from "@/components/ui/button";
import {capitalNames,type CapitalPeriod} from "@/lib/research/capital-race";
import {regimeNames} from "@/lib/research/regime-state";
import type {fetchContest,fetchIndividual} from "@/lib/research/contest-api";
import {cn} from "@/lib/utils";

type Data=Awaited<ReturnType<typeof fetchContest>>;
type Stock=Awaited<ReturnType<typeof fetchIndividual>>["capital"][number];
const pct=(v:number|null|undefined)=>v==null?"—":(100*v).toFixed(2)+"%";
const rate=(v:number,n:number)=>pct(n?v/n:null);
const panel="grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5";
const row="flex flex-wrap items-center justify-between gap-2";
const note="text-xs leading-relaxed text-steel";
const link="inline-flex min-h-11 items-center text-sm text-steel hover:underline";
const table="w-full tabular text-right text-xs sm:text-sm [&_th]:font-normal [&_th]:pb-2 [&_th]:text-steel [&_td]:py-3 [&_tr]:border-b [&_tr]:border-border [&_tr>*:first-child]:text-left [&_tr>*:not(:first-child)]:pl-1 sm:[&_tr>*:not(:first-child)]:pl-3";
const sources=["主力净流入占比","沪深融资净买入","龙虎榜机构净额"];

function Summary({items}:{items:string[][]}){
  return <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">{items.map(([k,v])=>
    <div key={k}><dt className={note}>{k}</dt><dd className="mt-1 text-lg font-medium tabular sm:text-xl">{v}</dd></div>)}</dl>;
}

export function CapitalPanel({race,data,aligned}:{race:CapitalPeriod;data:Data;aligned:boolean}){
  const [stress,setStress]=useState(false);
  const {validated:v,all,threshold,h}=race,live=data.capitalLive,book=race.risk[Number(stress)];
  return <>
    <section className={panel} aria-label="资金行为竞赛">
      <div className={row}>
        <h2 className="text-lg font-medium">资金行为竞赛 · {regimeNames[race.key]}</h2>
        {aligned?<Link className={link} to="/contest" aria-label="资金组合排名" search={{view:"ranking",h,ml:"capital"}}>资金组合排名 →</Link>:
          <span className={note}>等待同期排名</span>}
      </div>
      <Summary items={[["资金组合方向命中",pct(all.models[5].accuracy)],["原竞赛方向命中",pct(all.models[6].accuracy)],
        ["本期筛选门槛",threshold===null?"暂停":pct(threshold)],["本期入选",race.names.length+" / "+race.signals.length]]}/>
      <div className="grid gap-1 rounded-md bg-surface-2 p-3">
        <p className="text-sm">{threshold===null?"没有门槛通过历史验证，本期暂停入选。":race.names.length?
          "按已到期记录选定门槛，入选股票按上涨概率降序展示。":"本期最高上涨概率 "+pct(Math.max(...race.signals.map(r=>r.probs[5])))+"，未到入选门槛。"}</p>
        <p className={note}>用前 120 个到期预测日学习门槛，参考同类行情与全部行情。历史命中不保证未来表现。</p>
      </div>
      <div className={row}><h3 className="font-medium">资金信号的历史表现</h3><span className={note}>{all.dates} 期 · 核对 {all.n.toLocaleString("zh-CN")} 条</span></div>
      <table className={table} aria-label="资金模型竞争"><thead><tr>
        <th>模型</th><th>方向命中</th><th>前十上涨</th><th className="hidden sm:table-cell">概率误差</th>
        <th className="hidden md:table-cell">近 60 期命中</th><th>当前权重</th>
      </tr></thead><tbody>{[5,6,...[0,1,2,3,4].sort((a,b)=>race.weights[b]-race.weights[a])].map(i=>{
        const m=all.models[i];
        return <tr key={i} className={i===5?"bg-surface-2 font-medium":""}>
          <td>{capitalNames[i]}</td><td>{pct(m.accuracy)}</td><td>{pct(m.top10.rate)}</td>
          <td className="hidden sm:table-cell">{m.brier?.toFixed(5)}</td>
          <td className="hidden md:table-cell">{pct(race.recent.models[i].accuracy)}</td>
          <td>{i>=5?"—":race.weights[i]?pct(race.weights[i]):"暂停"}</td>
        </tr>;
      })}</tbody></table>
      <p className={note}>原竞赛组合含逻辑回归、浅树和三种提升树。新增组均在 30 项基础特征上训练三种提升树。同算法、同样本仅用基础特征的命中率为 {pct(all.matched?.accuracy)}。</p>
      <Link className={link} to="/contest" search={{view:"difference",h}}>比较模型分歧、改对与改错次数 →</Link>
    </section>
    <section className={panel}>
      <h2 className="text-lg font-medium">动态门槛验证</h2>
      <Summary items={[["入选后实际上涨",pct(v.precision)],["同日等量原竞赛组",pct(v.control)],["入选覆盖率",pct(v.coverage)],["有入选的预测日",v.active+" / "+all.dates]]}/>
      <div className={cn(note,"grid gap-1")}>
        <p>历史入选 {v.selected} 条，已核对 {v.checked} 条，实际上涨 {v.rises} 条。同日按原竞赛排名取等量股票，已核对 {v.refN} 条。缺失结果不补位。</p>
        <p>{v.interval?"上涨率差的 95% 区间为 "+(v.interval.low*100).toFixed(2)+" 至 "+(v.interval.high*100).toFixed(2)+" 个百分点。"+
          (v.interval.low<=0&&v.interval.high>=0?"区间含零，尚未确认有稳定差异。":"仍需独立验证。"):"有效日期不足，暂无差值区间。"}</p>
      </div>
      <table className={table}><thead><tr><th>备选门槛</th><th>验证日</th><th>同类日</th><th>样本数</th><th>估计上涨</th></tr></thead>
        <tbody>{race.options.map(o=><tr key={o.cutoff} className={o.cutoff===threshold?"bg-surface-2":""}>
          <td>{pct(o.cutoff)}</td><td>{o.dates}</td><td>{o.same}</td><td>{o.total}</td><td>{o.dates?pct(o.estimate):"—"}</td>
        </tr>)}</tbody></table>
      <p className={note}>每个有入选的预测日等权。先为全局加入 20 个上涨率为 50% 的参考日，再用相当于 20 个全局日的权重平滑同类行情。至少 10 个有效日、40 条记录且估计上涨率达到 52%，才在达标门槛中选择估计值最高的一个。该估计只用于筛选，尚未验证为可靠概率。</p>
      <p className={cn(note,"border-t border-border pt-3")}>真实首发 · {live?"留存 "+live.issued+" 条，已核对 "+live.n+" 条，命中 "+rate(live.hits[5],live.n)+"。入选 "+live.selected+" 条，其中已核对 "+live.checked+" 条，实际上涨 "+rate(live.rises,live.checked)+"。":"只在本机记录。固定历史不计入真实首发。"}</p>
    </section>
    <section className={panel} aria-label="资金模拟">
      <div className={row}><h2 className="text-lg font-medium">模拟净收益与最大回撤</h2>
        <Button variant="outline" className="h-11" aria-pressed={stress} onClick={()=>setStress(!stress)}>成本 {stress?"0.30%":"0.15%"}</Button></div>
      <table className={table}><thead><tr><th>组合</th><th>累计净收益</th><th>最大回撤</th><th>平仓笔数</th></tr></thead>
        <tbody>{[book.filtered,book.reference,book.all].map((b,i)=><tr key={i}>
          <td>{["校准入选","同日对照","资金前十"][i]}<p className={note}>跳过 {b.skipped} · 待结 {b.pending}</p></td>
          <td>{pct(b.net)}</td><td>{pct(b.drawdown)}</td><td>{b.trades}</td>
        </tr>)}</tbody></table>
      <p className={note}>每组使用一份资金，每批等额最多 10 只，预扣往返成本。次日开盘买入，买入后第 {h} 个交易日收盘卖出。疑似涨停跳过，跌停或停牌延后，清仓前不重复开仓。按日收盘估值，含期末未平仓持股。与预测日收盘起算的方向命中口径不同。模拟不代表真实成交。</p>
    </section>
    <section className={panel}>
      <h2 className="font-medium">可用资金数据 · 东方财富</h2>
      <div className="grid gap-3 sm:grid-cols-3">{data.capitalSources.map((s,i)=><div key={s.kind} className="grid gap-1 border-l-2 border-border-strong pl-3">
        <h3 className="text-sm">{sources[i]} · {s.count.toLocaleString("zh-CN")} 条</h3>
        <p className={note}>{s.first} 至 {s.latest}</p><p className={note}>历史补采 {s.history} · 首次观测 {s.count-s.history}</p>
      </div>)}</div>
      <p className={note}>主力净占比和龙虎榜至少延后 1 个自然日，融资至少延后 2 日。增量还须在当期截止前观测到。主力历史较短，较早回测依靠其他特征。两融组使用沪深融资净买入占余额比例，龙虎榜仅计可核对的单日机构净额。涨跌停与炸板用复权日线近似，情绪只覆盖研究股票池。</p>
      {data.capitalWarnings.map((w,i)=><p className={note} key={i}>{w}</p>)}
    </section>
  </>;
}
export function StockCapital({stock:s,actual}:{stock:Stock;actual:boolean}){
  const stats=actual?s.live:s;
  return <section className="grid gap-3 border-t border-border pt-4" aria-label="个股资金行为">
    <div className={row}><h3 className="font-medium">资金行为 · {s.h} 日</h3><Link className={link} to="/contest" search={{view:"capital",h:s.h}}>资金竞赛 →</Link></div>
    <Summary items={[["组合上涨概率",pct(s.probs[5])],[actual?"首发方向命中":"历史方向命中",stats?rate(stats.hits[5],stats.n):"—"],
      ["主力净流入占比",pct(s.flow)],["校准筛选",s.selected?"入选":s.threshold==null?"暂停":"未入选"]]}/>
    <p className={note}>{s.lag<0?"近期主力数据缺失":"主力数据滞后 "+s.lag+" 个交易日，近五期连续流入 "+s.streak+" 期"} · 近十期核对到 {s.institutions} 条机构上榜记录 · {s.leader?"行业五日领涨":"未标记领涨"}
      {s.broken?" · 疑似炸板":s.limit===1?" · 疑似涨停":s.limit===-1?" · 疑似跌停":""}</p>
  </section>;
}
