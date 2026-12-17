import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MarketIntel } from "@/components/market-intel";
import { MarketReport } from "@/components/market-report";
import { MarketJournal } from "@/components/market-journal";
import { fetchMarketView } from "@/lib/research/market-view-api";
import trees from "@/lib/research/market-trees-20261211.json";
import audit from "@/lib/research/market-study-20261211.json";
import { UNIVERSE } from "@/lib/research/universe";
import { cn } from "@/lib/utils";

const views = { market: "市场与板块", signals: "信号筛选", history: "历史对照", journal: "实验复盘" } as const;
type View = keyof typeof views;
type Days = 1 | 3 | 5;
type Data = Awaited<ReturnType<typeof fetchMarketView>>;
type Current = NonNullable<Data["current"]>;
const names = new Map(UNIVERSE.map(s => [s.symbol,s]));
const card = "grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5";
const note = "text-xs leading-relaxed text-muted";
const row = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2";
const pct = (n: number | null, digits = 1) => n === null ? "—" : (100*n).toFixed(digits) + "%";
const pp = (n: number) => (n > 0 ? "+" : "") + (n*100).toFixed(2);
const tone = (n: number) => n > 0 ? "text-up" : n < 0 ? "text-down" : "text-muted";

export const Route = createFileRoute("/market-study")({
  validateSearch: (s: Record<string,unknown>): {view?: View; days?: Days} => ({
    view: typeof s.view === "string" && Object.hasOwn(views,s.view) ? s.view as View : undefined,
    days: s.days === 1 || s.days === 3 || s.days === 5 ? s.days : undefined,
  }),
  component: MarketStudy,
});

function MarketStudy() {
  const {view = "market", days = 1} = Route.useSearch();
  const navigate = Route.useNavigate();
  const live = view === "market" || view === "signals";
  const query = useQuery({
    queryKey: ["market-view"], queryFn: () => fetchMarketView(), enabled: live, staleTime: 60_000, retry: false,
  });
  const data = query.data;
  return <div className="grid min-w-0 gap-5 max-sm:[&_button]:min-h-11 max-sm:[&_select]:min-h-11">
    <header className="grid gap-2">
      <div className={row}>
        <h1 className="text-2xl font-medium tracking-tight">A 股市场实验</h1>
        <div className="flex flex-wrap gap-x-5">
          <Link to="/timing" search={{view:"history",days}} className="inline-flex min-h-10 items-center text-sm text-steel hover:underline">择时回测 →</Link>
          <Link to="/calibration" search={{view:"history",days}} className="inline-flex min-h-10 items-center text-sm text-steel hover:underline">概率校准与扩展验证 →</Link>
          <Link to="/forecast-ranking" className="inline-flex min-h-10 items-center text-sm text-steel hover:underline">查看正式排名 →</Link>
        </div>
      </div>
      <p className="text-sm text-muted">观察市场环境和行业轮动，核对新模型有没有提高看涨命中率。实验结果独立记录，正式排名仍按现用模型计算。</p>
    </header>
    <div className={cn(row,"border-b border-border")}>
      <div className="flex flex-wrap gap-x-3 sm:gap-x-6">
        {(Object.keys(views) as View[]).map(v => <Link key={v} to="/market-study" search={{view:v,days}}
          aria-current={view === v ? "page" : undefined}
          className={cn("inline-flex min-h-11 items-center border-b-2 text-sm",view===v?"border-steel text-fg":"border-transparent text-muted hover:text-fg")}>{views[v]}</Link>)}
      </div>
      {view !== "market" && <div className="mb-2 flex gap-1 rounded-md bg-surface p-1" aria-label="实验周期">
        {([1,3,5] as const).map(h => <Button key={h} aria-pressed={days===h} variant={days===h?"default":"ghost"}
          onClick={() => void navigate({search:{view,days:h}})}>{h} 日</Button>)}
      </div>}
    </div>
    {live && <>
      <div className={row}>
        <p className={note} role="status">{query.isFetching ? "正在对齐沪深股票和基准指数的日线…" :
          data?.current ? "收盘日 " + data.current.date + " · 研究名单覆盖 " + data.current.count + " / " + data.total + " 只沪深股票" : "缺少同日可核对的行情"}</p>
        <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
          <RefreshCw className={cn("size-3.5",query.isFetching && "motion-safe:animate-spin")}/>刷新行情</Button>
      </div>
      {query.isError && <p role="alert" className="text-sm text-warn">{data ? "本次请求失败，以下为上次结果。" : "未取得研究行情，请稍后重试。"}</p>}
      {data && !data.current && <p className={card}>沪深 300 或同日样本不足，已暂停产生实验信号。至少需要研究名单的 80% 有效。</p>}
      {!!data?.errors.length && <p role="alert" className="text-sm text-warn">{data.errors.length} 只股票未能保存实验预测，请检查本机存档。</p>}
      {data?.current && (view === "market" ? <Rotation current={data.current}/> : <Signals data={data} h={days}/>)}
      {view === "market" && <MarketIntel date={data?.asOf ?? ""}/>}
    </>}
    {view === "history" && <><MarketReport h={days}/><Trees h={days}/></>}
    {view === "journal" && <MarketJournal h={days}/>}
    <details className={card}>
      <summary className="cursor-pointer text-sm">计算方法与使用限制</summary>
      <div className="mt-3 grid gap-2 text-sm leading-relaxed text-muted">
        <p>沪深 300 收盘价高于 20 日均线、20 日均线高于 60 日均线且 20 日涨幅至少 2% 时记偏强。反向排列且跌幅至少 2% 时记偏弱，其余为震荡。</p>
        <p>样本按前 1、5、10 个交易日与指数日期对齐。行业用等权涨跌幅减沪深 300 同期涨跌幅。轮动变化为本期相对强弱减上期相对强弱。成交量与此前 20 日均量比较，无法由此推断资金净流入。</p>
        <p>校准模型使用现用概率。按环境分别训练后，再加入指数表现、样本上涨与放量上涨比例、个股涨跌与量比、行业相对强弱和变化。同行少于两只时，跳过同行特征。候选概率取现用模型与对应逻辑回归结果的均值。每个周期只用已到期标签更新。</p>
        <p>涨跌停专题、两融和官方发布目前只记录观察。树模型权重固定在 {trees.asOf} 收盘，之后的预测单独留存。首次预测和到期核对仅保存在本机，服务运行时每个工作日 17:30 扫描。完整行情缓存最长 5 分钟。</p>
      </div>
    </details>
  </div>;
}

function Rotation({current:s}:{current:Current}) {
  const [change, setChange] = useState(false);
  const sectors = [...s.industries].sort((a,b) => change ? b.change-a.change : b.relative-a.relative);
  const value = (item:typeof sectors[number]) => change ? item.change : item.relative;
  const max = Math.max(0.001,...sectors.map(i=>Math.abs(value(i))));
  const stats = [
    ["沪深 300 环境",s.regime,"近 20 日 " + pp(s.month)+"%"],
    ["研究名单上涨比例",pct(s.breadth),s.rising+" / "+s.count+" 家收涨"],
    ["放量上涨比例",pct(s.expanding),"成交量高于此前 20 日均量"],
    ["行业相对强弱首位",s.industries[0]?.name ?? "—",s.industries.length ? "近 5 日 " + pp(s.industries[0].relative)+" 个百分点" : "缺少同行样本"],
  ];
  return <>
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {stats.map(([name,v,detail]) => <div className={cn(card,"content-start gap-2")} key={name}>
        <dt className="text-xs text-muted">{name}</dt>
        <dd className="tabular text-xl font-medium sm:text-2xl">{v}</dd><dd className={note}>{detail}</dd>
      </div>)}
    </dl>
    <section className={card}>
      <div className={row}>
        <div className="grid gap-1">
          <h2 className="text-lg font-medium">行业轮动</h2>
          <p className={note}>沪深 300 近 5 日 {pp(s.week)}% · 各行业至少 2 只样本 · 单位为百分点</p>
        </div>
        <div className="flex gap-1 rounded-md bg-bg-elevated p-1">
          {["近 5 日相对强弱","较前 5 日变化"].map((v,i)=><Button key={v} size="sm" aria-pressed={change===!!i} variant={change===!!i?"default":"ghost"} onClick={()=>setChange(!!i)}>{v}</Button>)}
        </div>
      </div>
      <div className="divide-y divide-border">
        {sectors.map(i => <div className="grid grid-cols-[5rem_1fr_3.6rem] items-center gap-x-2 gap-y-1.5 py-3 text-sm sm:grid-cols-[8rem_1fr_5rem_12rem_8rem]" key={i.name}>
          <div>{i.name}<span className="ml-1 text-xs text-muted">{i.count}只</span></div>
          <div className="relative h-4 rounded-sm bg-bg-elevated" aria-hidden="true">
            <span className="absolute left-1/2 h-full w-px bg-muted/50"/>
            <span className={cn("absolute inset-y-1 rounded-sm", value(i) >= 0 ? "left-1/2 bg-up" : "right-1/2 bg-down")}
              style={{width: Math.abs(value(i))/max*50+"%"}}/>
          </div>
          <span className={cn("text-right tabular",tone(value(i)))}>{pp(value(i))}</span>
          <span className="col-span-2 text-xs text-muted sm:col-span-1 sm:text-center">当日上涨 {i.rising}/{i.count} · 量比 {i.volume.toFixed(2)}</span>
          <Link className="text-right text-xs text-steel hover:underline" to="/forecast" search={{symbol:i.leader}}>{names.get(i.leader)?.name}</Link>
        </div>)}
      </div>
      <p className={note}>右侧为行业内近 5 日涨幅第一的样本股。{s.singletons.length > 0 && "仅有 1 只样本，未排名的行业包括" + s.singletons.join("、")+"。"}仅反映研究名单，行业样本数量不均。</p>
    </section>
  </>;
}

function Signals({data,h}:{data:Data; h:Days}) {
  const [filter, setFilter] = useState("selected");
  const [keyword, setKeyword] = useState("");
  const stocks = data.forecasts.filter(s => s.h === h);
  const matched = stocks.filter(s => s.selected);
  const list = stocks.filter(s => {
    const item = names.get(s.symbol)!;
    return (filter === "all" || s.selected === (filter === "selected")) &&
      (item.code+item.name+item.industry).includes(keyword.trim());
  }).sort((a,b) => b.p - a.p);
  return <>
    <section className={card}>
      <div className={row}>
        <h2 className="text-lg font-medium">双条件筛选 · {matched.length} / {stocks.length} 只</h2>
        <Link to="/market-study" search={{view:"history",days:h}} className="text-sm text-steel hover:underline">查看命中率与覆盖率 →</Link>
      </div>
      <p className="text-sm leading-relaxed text-muted">现用模型上涨概率至少 55%，且市场环境候选至少 50% 才入选。未达标记为观望。历史表现尚未证明双条件更优，树模型仅作对照。</p>
      <div className="flex flex-wrap gap-3">
        <select className="h-11 rounded-md border border-border bg-bg-elevated px-3 text-sm" aria-label="实验筛选" value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="selected">仅看入选</option><option value="wait">仅看观望</option><option value="all">显示全部</option>
        </select>
        <input aria-label="搜索实验股票" type="search" className="h-11 min-w-0 flex-1 rounded-md border border-border bg-bg-elevated px-3 text-sm" value={keyword} onChange={e=>setKeyword(e.target.value)} placeholder="名称、代码或行业"/>
      </div>
    </section>
    <div className="grid gap-3">
      {list.map(s => <article key={s.symbol} className={cn(card,"items-center gap-3 md:grid-cols-[1fr_2fr]")}>
        <div>
          <div className={row}><Link to="/forecast" search={{symbol:s.symbol}} className="text-sm font-medium text-steel hover:underline">{names.get(s.symbol)?.name} · {s.symbol.slice(2)} ↗</Link>
            <span className={note}>{s.selected?"入选":"观望"}</span></div>
          <p className={cn(note,"mt-1")}>{names.get(s.symbol)?.industry} · {s.peer===null?"同行样本不足":"同行相对强弱 "+pp(s.peer)+" 个百分点"}</p>
        </div>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {([["现用模型",s.p],["市场环境候选",s.context],["LightGBM",s.light],["XGBoost",s.boost]] as const).map(([key,v])=>
            <div key={key}><dt className={note}>{key}</dt><dd className="tabular text-lg">{pct(v)}</dd></div>)}
        </dl>
      </article>)}
      {!list.length && <p className={card}>当前没有符合条件的股票。可以切换到显示全部查看原因。</p>}
    </div>
    <p className={note}>各项为当次模型估计的上涨概率。同行比较剔除个股本身，至少需要 2 只其他股票。港股和无法对齐的样本不参与实验。</p>
  </>;
}

function Trees({h}:{h:Days}) {
  const result = trees.results.find(r=>r.h===h)!;
  const nonUp = audit.horizons.find(r=>r.h===h)!.recent.nonUp;
  return <section className={card}>
    <h2 className="text-lg font-medium">树模型对照 · 后半段样本</h2>
    <p className={note}>{result.from} 至 {result.until} · {result.n} 条同日样本 · 始终判断非上涨的准确率为 {pct(nonUp,2)}。</p>
    <table className="w-full text-right text-xs tabular sm:text-sm" aria-label="树模型对照">
      <thead className="text-muted"><tr>{["模型","方向准确率","看涨命中率","Brier"].map(k=><th key={k} className="pb-2 font-normal first:text-left">{k}</th>)}</tr></thead>
      <tbody>{result.models.map((m,i)=><tr className="border-t border-border" key={m.name}>
        <th scope="row" className="text-left font-normal">{["现用模型","完整候选"][i]??m.name}</th>
        <td>{pct(m.accuracy,2)}</td><td className="py-2">{pct(m.precision,2)}<span className="block text-xs text-muted">看涨 {m.bullish} 次</span></td><td>{m.brier.toFixed(5)}</td>
      </tr>)}</tbody>
    </table>
    <p className={note}>树模型将后半段预测日分为 4 组。每组开始前，只用更早已到期的记录训练，组内不更新。现用模型和完整候选随已知结果更新。这里固定展示后半段，不随上方窗口切换。</p>
  </section>;
}
