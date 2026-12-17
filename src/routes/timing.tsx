import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TimingReview } from "@/components/timing-review";
import { TimingSignals } from "@/components/timing-signals";
import { TimingJournal } from "@/components/timing-journal";
import { fetchTiming, fetchTimingJournal } from "@/lib/research/timing-api";
import audit from "@/lib/research/timing-20261211.json";
import { cn } from "@/lib/utils";

const views = {history:"择时回测",signals:"收盘信号",journal:"留存复盘"} as const;
type View = keyof typeof views;
type Days = 1|3|5;
type Search = { view?:View; days?:Days; funds?:boolean; recent?:boolean };
type Data = NonNullable<Awaited<ReturnType<typeof fetchTiming>>>;
const row = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2";
const panel = "grid min-w-0 gap-3 rounded-lg border border-border bg-surface p-4 sm:p-5";
const note = "text-xs leading-relaxed text-muted";
const pct = (p:number|null, digits=2) => p===null?"—":(100*p).toFixed(digits)+"%";

export const Route = createFileRoute("/timing")({
  validateSearch: (s:Record<string,unknown>):Search => ({
    view:typeof s.view==="string" && Object.hasOwn(views,s.view) ? s.view as View : undefined,
    days:s.days===1 || s.days===3 || s.days===5 ? s.days : undefined,
    funds:s.funds===true || undefined, recent:s.recent===true || undefined,
  }),
  component:TimingPage,
});

function TimingPage() {
  const search = Route.useSearch();
  const {view="history",days=1,funds=false,recent=false} = search;
  const navigate = Route.useNavigate();
  const update = (fields:Search) => void navigate({search:{...search,...fields},resetScroll:false});
  return <div className="grid min-w-0 gap-4 max-sm:[&_button]:min-h-11">
    <header className="grid gap-1">
      <div className={row}>
        <h1 className="text-2xl font-medium tracking-tight">沪深市场择时实验</h1>
        <Link to="/forecast-ranking" className="inline-flex min-h-10 items-center text-sm text-steel hover:underline">查看正式排名 →</Link>
      </div>
      <p className="text-sm leading-relaxed text-muted">用 {audit.stocks} 只沪深股检验市场、行业与资金条件能否提高看涨命中率。实验保留被排除的信号，正式预测权重不变。</p>
    </header>
    <div className={cn(row,"border-b border-border")}>
      <nav className="flex flex-wrap gap-x-5" aria-label="市场择时">
        {(Object.keys(views) as View[]).map(v=><Link key={v} to="/timing" search={{...search,view:v}}
          aria-current={view===v?"page":undefined} className={cn("inline-flex min-h-11 items-center border-b-2 text-sm",view===v?"border-steel text-fg":"border-transparent text-muted hover:text-fg")}>{views[v]}</Link>)}
      </nav>
      <div className="mb-2 flex flex-wrap gap-1 rounded-md bg-surface p-1" role="group" aria-label="预测周期">
        {([1,3,5] as const).map(h=><Button key={h} variant={days===h?"default":"ghost"} aria-pressed={days===h}
          onClick={()=>update({days:h})}>{h===5?"5 日（1 周）":h+" 日"}</Button>)}
      </div>
    </div>
    {view==="history" && <>
      <div className={row}>
        <div className="flex gap-2" role="group" aria-label="实验条件">
          <Button variant={!funds?"default":"outline"} aria-pressed={!funds} onClick={()=>update({funds:false})}>量价择时</Button>
          <Button variant={funds?"default":"outline"} aria-pressed={funds} onClick={()=>update({funds:true})}>加上资金确认</Button>
        </div>
        <div className="flex gap-1" role="group" aria-label="回测窗口">
          <Button variant={!recent?"outline":"ghost"} aria-pressed={!recent} onClick={()=>update({recent:false})}>全期</Button>
          <Button variant={recent?"outline":"ghost"} aria-pressed={recent} onClick={()=>update({recent:true})}>后半段</Button>
        </div>
      </div>
      <History h={days} funds={funds} recent={recent}/>
    </>}
    {view==="signals" && <Live h={days}/>}
    {view==="journal" && <Journal h={days}/>}
    <details className={panel}>
      <summary className="cursor-pointer text-sm">择时规则与数据限制</summary>
      <div className="mt-3 grid gap-2 text-sm leading-relaxed text-muted">
        <p>起点为现用模型上涨概率 ≥ 50% 的信号，按 1、3、5 个有效交易日分别验证。每只股票按相应周期等间隔取样，到期收盘价高于预测日收盘价算上涨。</p>
        <p>市场筛选会排除以下三种情况。① 沪深 300 收盘价低于 20 日均线，20 日均线低于 60 日均线，且 20 日跌幅至少 2%。② 样本上涨占比低于 40%，同时放量上涨占比低于 15%。③ 接近跌停的股票多于接近涨停的股票，且前者占比至少 3%。</p>
        <p>放量以超过前 20 日平均成交量为准。主板日涨跌幅达到 9.9%、科创板与创业板达到 19.9% 作为接近涨跌停的估算，无法完整识别特殊交易限制。至少 96 只股票与指数日期对齐才判断市场。</p>
        <p>行业条件要求至少两只其他同行。同行近 5 日平均涨幅跑赢沪深 300 或较上一个 5 日的相对表现改善，即为通过。资金确认要求同行近 3 日主力净流入占比均值为正且高于前 3 日，连续 6 日有资金数据的同行至少两只且占同行的 80% 以上。</p>
        <p>固定名单按当前行业回看，存在幸存者偏差。日线来自腾讯财经及东方财富，资金采用东方财富的个股主力净流入占比，等权合并同行。后半段按各自窗口预测日的中点划分。历史观察截止 {audit.asOf}，交易模拟可能尚有未完成信号。</p>
        <p>全市场涨跌停、两融及政策只随首次预测记录，不回填历史。跌停家数多于涨停或炸板率达到 50% 时标记情绪预警。政策按货币政策、市场监管等标题关键词归类，无方向判断。实验版本 {audit.version}。</p>
      </div>
    </details>
  </div>;
}

function History({h,funds,recent}:{h:Days;funds:boolean;recent:boolean}) {
  const data = audit.horizons.find(d=>d.h===h)!;
  const period = recent?"recent":"full";
  const report = funds?data.funds[period]:data.price[period];
  const before = funds?data.matched[period].sector:report.baseline;
  const after = report.sector;
  const label = funds?"资金确认":"量价入选";
  const baseline = funds?"只看量价":"原始看涨";
  return <>
    <section className={panel} aria-label="筛选前后对照">
      <div className={row}>
        <h2 className="font-medium">{baseline}与{label}对照</h2>
        <span className={note}>截至 {audit.asOf} · {report.dates} 个预测日</span>
      </div>
      <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {[
          ["看涨命中率",pct(before.precision),pct(after.precision)],
          ["信号次数",before.count.toLocaleString("zh-CN"),after.count.toLocaleString("zh-CN")],
          ["信号天数",before.days,after.days],
          ["每笔净收益",pct(before.net15,3),pct(after.net15,3)],
        ].map(([title,start,end])=><div key={title}>
          <dt className={note}>{title}</dt>
          <dd className="my-1 text-xl font-medium tabular">{end}</dd>
          <dd className={note}>{baseline} {start}</dd>
        </div>)}
      </dl>
      <p className={cn(note,"border-t border-border pt-3")}>
        {funds?"仅比较资金数据完整的同一批股票和日期。上方对照只增加资金条件，下方表格从原始看涨开始逐步筛选。":
          "量价入选要求市场和行业条件都通过。全期剔除 "+data.omitted+" 条行情未对齐的预测。"}
        每笔净收益按往返成本 0.15% 计算。
        {after.days<20 && "入选信号不足 20 个预测日，结果容易受少数交易日影响。"}
      </p>
    </section>
    <TimingReview report={report}/>
  </>;
}

function Refresh({busy,onClick}:{busy:boolean;onClick:()=>void}) {
  return <Button variant="outline" size="sm" onClick={onClick} disabled={busy}>
    <RefreshCw className={cn("size-3.5",busy && "motion-safe:animate-spin")}/>刷新</Button>;
}

function Live({h}:{h:Days}) {
  const q = useQuery({queryKey:["timing"], queryFn:()=>fetchTiming(), retry:false,
    refetchInterval:q=>q.state.data===null && !q.state.error ? 2000 : false});
  const data = q.data;
  const busy = q.isFetching || (data===null && !q.isError);
  return <>
    <div className={row}>
      <p role="status" className={note}>{busy?"正在核对 120 只股票的收盘行情和资金流向…":data?.asOf?
        "完整收盘日 "+data.asOf+" · 同步样本 "+(data.session?.count ?? 0)+" / "+data.total+" 只 · 缓存最长 5 分钟":"缺少可用的同日行情"}</p>
      <Refresh busy={busy} onClick={()=>void q.refetch()}/>
    </div>
    {q.isError && <p role="alert" className="text-sm text-warn">最新行情获取失败。{data?"下方显示上次结果。":"请稍后重试。"}</p>}
    {data?.failed && <p role="alert" className="text-sm text-warn">未能更新择时存档，已保留原记录。</p>}
    {data && (data.session?<Snapshot data={data} h={h}/>:<p className={panel}>缺少同日沪深 300 指数或可比样本不足 96 只，暂停判断。</p>)}
  </>;
}

function Snapshot({data,h}:{data:Data;h:Days}) {
  const s = data.session!;
  const info = data.intel;
  const quotes = new Map(data.horizons.find(r=>r.h===h)?.quotes.map(r=>[r.symbol,r.raw]));
  const rows = s.signals.flatMap(r=>quotes.has(r.symbol)?[{...r,raw:quotes.get(r.symbol)!}]:[]);
  const positive = rows.filter(r=>r.raw>=0.5);
  const picks = positive.filter(r=>s.market && r.sector);
  return <>
    <section className={panel} aria-label="收盘市场条件">
      <div className={row}>
        <h2 className="text-base font-medium">市场条件{s.market?"通过":"未通过"} · {s.regime}</h2>
        <span className={note}>沪深 300 近 20 日 {pct(s.month)}</span>
      </div>
      {!!s.reasons.length && <p className="text-sm text-warn">{s.reasons.join("，")}。</p>}
      <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {[
          ["样本上涨",pct(s.breadth,1)],["放量上涨",pct(s.expanding,1)],["接近涨停 / 跌停",s.nearUp+" / "+s.nearDown],
          ["同行资金可比",rows.filter(r=>r.flow!==null).length+" / "+rows.length],
        ].map(([title,value])=><div key={title}><dt className={note}>{title}</dt><dd className="mt-1 text-xl tabular">{value}</dd></div>)}
      </dl>
      <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-border pt-3 text-sm tabular">
        <span>{h} 日原始看涨 {positive.length} 只</span><span>量价入选 {picks.length} 只</span><span>资金确认 {picks.filter(r=>r.flow).length} 只</span>
      </div>
      <p className={note}>全期回测未显示稳定改善。资金确认只表示符合实验条件，缺少数据时留空。</p>
    </section>
    <section className={panel}>
      <div className={row}>
        <h2 className="font-medium">全市场情绪与政策</h2>
        <span className={note}>{data.alert===null?"涨跌停数据不足":data.alert?"触发情绪预警":"未触发情绪预警"}</span>
      </div>
      <div className="grid gap-2 text-sm sm:grid-cols-2">
        <p>沪深涨停 {info.up??"—"} · 跌停 {info.down??"—"} · 炸板率 {pct(info.breakRate,1)}</p>
        <p>融资净买入 {info.netBuying===null?"—":info.netBuying.toFixed(2)+" 亿元 · "+info.fundingDate}</p>
      </div>
      <p className={note}>同日匹配的政策标题 {info.policyCount??"—"} 条 · {info.policyComplete?"三个官方来源均已获取":"来源不完整"}。仅留存观察，不计入入选条件。</p>
      {info.events.map(e=><a key={e.url} href={e.url} target="_blank" rel="noopener noreferrer" className="text-sm text-steel hover:underline">{e.source} · {e.title} ↗</a>)}
      <Link to="/market-study" search={{view:"market"}} className="w-fit text-sm text-steel hover:underline">查看来源与市场动态 →</Link>
    </section>
    <TimingSignals rows={rows} market={s.market}/>
  </>;
}

function Journal({h}:{h:Days}) {
  const q = useQuery({queryKey:["timing-journal"], queryFn:()=>fetchTimingJournal(),retry:false,
    refetchInterval:q=>q.state.data?.pending && !q.state.error ? 2500 : false});
  const data = q.data;
  return <>
    <div className={row}>
      <h2 className="font-medium">收盘首批预测与实际涨跌</h2>
      <Refresh busy={q.isFetching || !!data?.pending} onClick={()=>void q.refetch()}/>
    </div>
    {q.isError && <p role="alert" className="text-sm text-warn">未能读取择时记录。{data && "下方显示上次结果。"}</p>}
    {q.isPending && <p role="status" className={note}>正在读取本机留存记录…</p>}
    {data?.failed && <p className="text-sm text-warn">本次行情或存档核对未完成。</p>}
    {data && !data.local && <p className={panel}>择时留存复盘仅在本机部署中可用。历史回测及收盘信号可直接查看。</p>}
    {data?.local && <>
      <p className={note} role="status">{data.pending?"正在更新收盘数据，以下为已留存记录。":"本机服务启动和工作日 17:30 核对。只保留收盘当日首次生成的整批记录，历史回测独立展示。"}</p>
      <TimingJournal days={data.days} h={h}/>
    </>}
  </>;
}
