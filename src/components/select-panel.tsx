import {useState} from "react";
import {Link} from "@tanstack/react-router";
import {Button} from "@/components/ui/button";
import {CALIBRATION_UNIVERSE} from "@/lib/research/calibration-universe";
import {crossNames} from "@/lib/research/cross-features";
import {regimeNames} from "@/lib/research/regime-state";
import type {SelectPeriod} from "@/lib/research/select-race";
import type {fetchIndividual} from "@/lib/research/contest-api";
import {cn} from "@/lib/utils";

const stocks=new Map(CALIBRATION_UNIVERSE.map(s=>[s.symbol,{...s,board:s.board==="沪市"?"沪市主板":s.board}]));
const panel="grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5";
const row="flex flex-wrap items-center justify-between gap-2";
const note="text-xs leading-relaxed text-steel";
const field="h-11 min-w-0 rounded-md border border-border-strong bg-surface-2 px-2 text-sm text-fg";
const table="w-full table-fixed text-right text-xs tabular sm:text-sm [&_th]:pb-2 [&_th]:font-normal [&_th]:text-steel [&_td]:py-3 [&_tr]:border-b [&_tr]:border-border [&_tr>*:first-child]:text-left";
const pct=(v?:number|null,d=2)=>v==null?"—":(100*v).toFixed(d)+"%";
const delta=(v:number|null)=>v===null?"—":(v>0?"+":"")+(100*v).toFixed(2);
type Props={race:SelectPeriod};
const names=["精选池","原组合 C1","分行情","行业中性"];
function Facts({items}:{items:string[][]}){
  return <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{items.map(([label,value])=>
    <div key={label}><dt className={note}>{label}</dt><dd className="mt-1 text-lg font-medium tabular sm:text-xl">{value}</dd></div>)}</dl>;
}
function Switch({options,index,set}:{options:string[];index:number;set:(n:number)=>void}){
  return <div className="flex flex-wrap gap-1">{options.map((s,i)=><Button key={s} variant={index===i?"default":"ghost"}
    className="h-11 px-3 text-xs sm:text-sm" aria-pressed={index===i} onClick={()=>set(i)}>{s}</Button>)}</div>;
}
function Picks({race:r}:Props){
  const picks=r.signals.filter(s=>s.selected);
  const [mode,setMode]=useState(picks.length?0:1),[limit,setLimit]=useState(10);
  const [board,setBoard]=useState(""),[sector,setSector]=useState(""),[query,setQuery]=useState("");
  const sectors=[...new Set(r.signals.map(s=>s.industry))].sort((a,b)=>a.localeCompare(b,"zh-CN"));
  const shortlist=r.signals.flatMap(s=>{
    const stock=stocks.get(s.symbol);
    if(!stock||mode===0&&!s.selected||mode===1&&!r.watch.includes(s.symbol)||
      board&&stock.board!==board||sector&&s.industry!==sector||!(stock.name+stock.code).includes(query.trim()))return [];
    const rank=mode===4?s.baseRank:mode===3?s.neutralRank:s.regimeRank;
    return [{...stock,...s,rank}];
  }).sort((a,b)=>(a.rank??Infinity)-(b.rank??Infinity));
  const reset=()=>{setBoard("");setSector("");setQuery("");setLimit(10);};
  return <section aria-label="高置信度精选池" className={panel}>
    <div className={row}><h2 className="text-lg font-medium">高置信度精选池 · {r.h} 日</h2>
      <span className={note}>{regimeNames[r.key]} · {r.frozen?"首发已锁定":r.actual?"本期未留档":"历史快照"}</span></div>
    <Facts items={[["本期精选",picks.length+" / 5 只"],["跑赢门槛",r.threshold===null?"暂停入选":pct(r.threshold,0)],
      ["同类行情",r.same+" / "+r.dates+" 期"],["精选历史跑赢率",pct(r.all.models[0].rate)]]}/>
    <div role="status" className="grid gap-1 border-l-2 border-steel bg-surface-2 px-3 py-2.5 text-sm leading-relaxed">
      {picks.length?"按行业优势选出 "+picks.length+" 只，每个行业最多一只。":r.threshold===null?
        "本期无新入选。预测时四档门槛均未通过历史验证。":"本期无新入选。没有股票同时满足概率、行业和投票条件。"}
      <p className={note}>目标为跑赢沪深 300，股价下跌也可能跑赢。观察名单仅按行业优势分散选取，单独统计。</p>
    </div>
    <Switch options={["本期精选","观察名单","跑赢概率","行业中性","原组合"]} index={mode} set={i=>{reset();setMode(i);}}/>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      <select className={field} aria-label="精选板块" value={board} onChange={e=>{setBoard(e.target.value);setLimit(10);}}>
        <option value="">全部板块</option>{["沪市主板","深市主板","创业板","科创板"].map(b=><option key={b}>{b}</option>)}
      </select>
      <select className={field} aria-label="精选行业" value={sector} onChange={e=>{setSector(e.target.value);setLimit(10);}}>
        <option value="">全部行业</option>{sectors.map(s=><option key={s}>{s}</option>)}
      </select>
      <input className={cn(field,"max-sm:col-span-2")} aria-label="查找精选股票" placeholder="股票名称或代码" value={query}
        onChange={e=>{setQuery(e.target.value);setLimit(10);}}/>
    </div>
    {shortlist.length?<table className={table} aria-label="精选股票排名">
      <thead><tr><th className="w-[31%] sm:w-1/4">股票 · 行业</th>
        <th>{mode===4?"C1 概率":"跑赢概率"}{mode!==3&&" ↓"}</th><th>行业优势{mode===3&&" ↓"}</th>
        <th className="hidden sm:table-cell">同行名次</th><th className="hidden sm:table-cell">支持票</th><th>精选状态</th></tr></thead>
      <tbody>{shortlist.slice(0,limit).map(s=><tr key={s.symbol}>
        <td><Link className="grid min-h-11 content-center gap-1 hover:underline" to="/stock/$code" params={{code:s.code}} hash="individual">
          <span>{s.name}</span><span className={note}>{s.code} · {s.industry}</span></Link></td>
        <td className="font-medium">{pct(mode===4?s.base:s.p)}<div className={note}>第 {s.rank??"—"} 名</div></td>
        <td>{delta(s.edge)}<div className={note}>百分点</div></td>
        <td className="hidden sm:table-cell">{s.peerRank} / {s.peers+1}</td><td className="hidden sm:table-cell">{s.votes} / 6</td>
        <td className={s.selected?"font-medium":"text-steel"}>{s.reason}<div className="mt-1 sm:hidden">{s.votes} / 6 票</div></td>
      </tr>)}</tbody>
    </table>:<p className={note}>{mode===0&&!picks.length?"本期精选为空，可切换到观察名单或查看全池排名。":"当前列表无匹配，试试其他条件或查看全池跑赢概率。"}</p>}
    <div className={row}><span className={note}>显示 {Math.min(limit,shortlist.length)} / {shortlist.length} 只 · 保留全池名次</span>
      {(sector||board||query)&&<Button variant="ghost" className="h-11" onClick={reset}>清除筛选</Button>}
      {shortlist.length>10&&<Button variant="outline" className="h-11" onClick={()=>setLimit(limit<shortlist.length?limit+20:10)}>{limit<shortlist.length?"查看更多":"收起排名"}</Button>}</div>
    <p className={note}>行业优势为分行情概率减去所属行业均值。同行至少两只，行业优势为正，且至少三个模型将个股排在全池前 1/3，才可参与门槛筛选。入选按行业优势取前五，列表默认按跑赢概率降序。</p>
  </section>;
}

function Results({race:r}:Props){
  const [recent,setRecent]=useState(0),[watch,setWatch]=useState(r.all.active?0:1),[cost,setCost]=useState(0);
  const stats=recent?r.recent:r.all,metrics=watch?stats.shadow:stats.models;
  const interval=watch?stats.shadowInterval:stats.interval;
  const book=watch?r.risk[cost].shadow:r.risk[cost].models;
  const label=(i:number)=>watch&&i===0?"观察名单":names[i];
  return <section className={panel} aria-label="选股验证">
    <div className={row}><h2 className="text-lg font-medium">选股验证</h2>
      <Switch options={["全部验证期","近 60 期"]} index={recent} set={setRecent}/></div>
    <Facts items={[["验证期数",String(stats.dates)],["有精选的期数",String(stats.active)],["无新入选",String(stats.dates-stats.active)],
      ["精选覆盖率",pct(stats.coverage)]]}/>
    <div className={row}><Switch options={["精选同日对照","每日观察对照"]} index={watch} set={setWatch}/>
      <span className={note}>{watch?"逐日选取，最多五只":"只在有精选时比较"} · 同日同数量</span></div>
    <table className={table} aria-label="同日跑赢率对照">
      <thead><tr><th>组合</th><th>跑赢率</th><th>平均超额</th><th className="hidden sm:table-cell">胜过同行</th>
        <th className="hidden lg:table-cell">同行超额</th><th>跑赢 / 核对</th></tr></thead>
      <tbody>{metrics.map((m,i)=><tr key={i} className={i===0?"bg-surface-2 font-medium":""}><td>{label(i)}</td>
        <td>{pct(m.rate)}</td><td>{pct(m.mean,3)}</td><td className="hidden sm:table-cell">{pct(m.peerRate)}</td>
        <td className="hidden lg:table-cell">{pct(m.peerMean,3)}</td><td>{m.hits} / {m.n}</td></tr>)}</tbody>
    </table>
    <p className={note}>{interval?label(0)+"相对原组合跑赢率差的 95% 区间为 "+delta(interval.low)+" 至 "+delta(interval.high)+" 个百分点。"+
      (interval.low<=0&&interval.high>=0?"区间含零，尚无稳定优势。":"仍需真实首发验证。"):"有效配对日期不足，暂不估算跑赢率差的区间。"}
      覆盖率按精选次数占全池股票记录的比例计算。到期缺失不补位。同行比较剔除个股自身，至少两只有效同行。</p>
    <div className={row}><h3 className="font-medium">扣费模拟 · 全部验证期</h3>
      <Switch options={["成本 0.15%","成本 0.30%"]} index={cost} set={setCost}/></div>
    <table className={table} aria-label="组合扣费回撤"><thead><tr><th>组合</th><th>净收益</th><th>最大回撤</th><th>已平仓</th><th className="hidden sm:table-cell">跳过 / 待结</th></tr></thead>
      <tbody>{book.map((m,i)=><tr key={i}><td>{label(i)}</td><td>{pct(m.net)}</td><td>{pct(m.drawdown)}</td>
        <td>{m.trades}</td><td className="hidden sm:table-cell">{m.skipped} / {m.pending}</td></tr>)}</tbody></table>
    <p className={note}>各组合独立使用一份资金，次日开盘等额买入，买入后第 {r.h} 个交易日收盘卖出，预扣往返成本。清仓前不加仓，疑似涨停跳过，跌停或停牌顺延卖出。模拟为绝对收益，预测按收盘至目标收盘的相对涨幅核对。</p>
  </section>;
}

function Regimes({race:r}:Props){
  const [key,setKey]=useState(r.key);
  const group=r.groups.find(g=>g.key===key)!;
  return <section className={panel} aria-label="行情联合竞争">
    <div className={row}><h2 className="text-lg font-medium">行情与独立模型联合竞争</h2>
      <select className={field} aria-label="对比市场环境" value={key} onChange={e=>setKey(e.target.value as typeof key)}>
        {r.groups.map(g=><option key={g.key} value={g.key}>{regimeNames[g.key]}{g.key===r.key?" · 当前":""}</option>)}
      </select></div>
    <p className={note}>最近 {r.dates} 个已核对日期中，{regimeNames[key]}有 {group.same} 期，行情专属权重占 {pct(group.share,1)}。其余沿用原组合。切换行情仅查看权重，不改变本期预测。</p>
    <table className={table} aria-label="行情模型权重"><thead><tr><th>独立模型</th><th>原权重</th><th className="w-1/3">{regimeNames[key]}</th><th>变动百分点</th></tr></thead>
      <tbody>{crossNames.map((name,i)=><tr key={name}><td>{name}</td><td>{pct(r.base[i],1)}</td>
        <td>{pct(group.weights[i],1)}<div className="mt-1 h-1 rounded-full bg-surface-2"><div style={{width:pct(group.weights[i])}} className="h-full rounded-full bg-steel"/></div></td>
        <td>{delta(group.weights[i]-r.base[i])}</td></tr>)}</tbody>
    </table>
    <p className={note}>按同期排序相关、前十跑赢率相对全池的差值和概率误差调权。行情样本越少，越接近原组合。排盘组单独参赛，其预测价值仍待验证。</p>
    <table className={table} aria-label="分行情跑赢率"><thead><tr><th>行情</th><th>验证期</th><th>原组前五</th><th>分行情前五</th><th className="hidden sm:table-cell">观察名单</th><th>精选</th></tr></thead>
      <tbody>{r.groups.map(g=><tr key={g.key} className={g.key===key?"bg-surface-2 font-medium":""}><td>{regimeNames[g.key]}</td>
        <td>{g.dates}</td><td>{pct(g.shadow[1].rate,1)}</td><td>{pct(g.shadow[2].rate,1)}</td><td className="hidden sm:table-cell">{pct(g.shadow[0].rate,1)}</td>
        <td>{pct(g.picked.rate,1)}</td></tr>)}</tbody></table>
    <p className={note}>上表统计全部验证期。{regimeNames[key]}有 {group.active} 期精选，已核对 {group.picked.n} 次，同日同数量原组合跑赢率为 {pct(group.reference.rate)}。前五和观察名单是独立的逐日对照。</p>
  </section>;
}

function Gates({race:r}:Props){
  const live=r.actual;
  return <section className={panel}>
    <h2 className="text-lg font-medium">门槛验证与真实首发</h2>
    <p className={note}>每档至少有 12 个可比日、35 次核对。平滑跑赢率须达到 52%，日均超额和相对原组合的日均胜率差均须为正。以下为门槛试算，不能当作精选成绩。</p>
    {r.frozen&&<p className={note}>首发时{r.threshold===null?"未启用门槛":"采用 "+pct(r.threshold,0)+" 门槛"}。表中按最新可用数据重算，首发名单和权重保持不变。</p>}
    <table className={table} aria-label="概率门槛验证"><thead><tr><th>门槛</th><th>日期 / 样本</th><th>平滑胜率</th>
      <th className="hidden sm:table-cell">胜率差（点）</th><th className="hidden sm:table-cell">日均超额</th><th>结果</th></tr></thead>
      <tbody>{r.options.map(o=><tr key={o.gate}><td>{pct(o.gate,0)}</td><td>{o.days} / {o.samples}</td>
        <td>{o.days?pct(o.estimate):"—"}</td><td className="hidden sm:table-cell">{delta(o.lift)}</td><td className="hidden sm:table-cell">{pct(o.excess,3)}</td>
        <td>{!r.frozen&&r.threshold===o.gate?"已采用":o.passed?"通过":o.days<12||o.samples<35?"样本不足":"未通过"}</td></tr>)}</tbody>
    </table>
    <h3 className="font-medium">真实首发核对</h3>
    {live?.dates?<><Facts items={[["完整留档",live.dates+" 期"],["首发入选",live.issued+" 次"],["到期已核对",live.settled.models[0].n+" 次"],
      ["首发跑赢率",pct(live.settled.models[0].rate)]]}/>
      <p className={note}>同期真实首发的观察名单已核对 {live.settled.shadow[0].n} 次，跑赢率 {pct(live.settled.shadow[0].rate)}。同日原组合跑赢率 {pct(live.settled.shadow[1].rate)}。观察结果单独记录。</p>
      <ul className={cn("grid gap-2",note)}>{live.latest.map(d=><li key={d.date}>{d.date} · {regimeNames[d.key]} · {d.target?"到期 "+d.target:"预计 "+d.ref} · {d.picks.length?d.picks.map(s=>
        (stocks.get(s.symbol)?.name??s.symbol)+" 预测 "+pct(s.p)+" / "+(s.excess===null?"待核对":"超额 "+pct(s.excess))).join("，"):"无新入选"}</li>)}</ul>
    </>:<p className={note}>{live?"尚无完整首发，等待收盘预测窗口。":"固定回测不含本机首发。"}</p>}
    <p className={note}>从 {r.first} 起逐期滚动验证，最多回看 180 个已到期日期。窗口内每个日期等权，同行情结果向全局平滑。固定股票池存在幸存者偏差，历史行情和情报可能修订。区间按 20 期分块重采样 2,000 次，未校正多重比较。仅供研究。</p>
  </section>;
}

export function SelectPanel({race}:Props){
  return <><Picks key={race.date} race={race}/><Results key={"scores-"+race.date} race={race}/><Regimes key={race.key} race={race}/><Gates race={race}/></>;
}

type Stock=Awaited<ReturnType<typeof fetchIndividual>>["selection"][number];
export function StockSelect({stock:s,actual}:{stock:Stock;actual:boolean}){
  const stats=actual?s.live:s.stats;
  return <section className="grid gap-3 border-t border-border pt-4" aria-label="个股精选判断">
    <div className={row}><h3 className="font-medium">高置信度精选 · {s.reason}</h3>
      <Link to="/contest" search={{view:"select",h:s.h}} className="inline-flex min-h-11 items-center text-sm text-steel hover:underline">查看精选池 →</Link></div>
    <Facts items={[["跑赢沪深 300",pct(s.p)],["行业优势",delta(s.edge)+" 个百分点"],["同行名次",s.peerRank+" / "+(s.peers+1)],["模型支持",s.votes+" / 6"]]}/>
    <p className={note}>{regimeNames[s.key]} · {s.threshold===null?"本期暂停入选":"门槛 "+pct(s.threshold,0)} · {s.industry}其他股票平均概率 {pct(s.peerMean)} · {actual?"首发":"回测"}入选已核对 {stats?.n??0} 次，跑赢率 {pct(stats?.n?stats.hits/stats.n:null)}。</p>
  </section>;
}
