import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fetchMarketIntel } from "@/lib/research/market-intel-api";
import { cn } from "@/lib/utils";

type Snapshot = Awaited<ReturnType<typeof fetchMarketIntel>>;
const card = "grid min-w-0 content-start gap-3 rounded-lg border border-border bg-surface p-4 sm:p-5";
const hint = "text-xs leading-relaxed text-muted";
const row = "flex flex-wrap items-center justify-between gap-2";
const ago = (iso: string) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");

export function MarketIntel({ date }: { date: string }) {
  const query = useQuery({
    queryKey: ["market-intel", date],
    queryFn: () => fetchMarketIntel(),
    staleTime: 60_000,
    retry: false,
  });
  const data = query.data;
  return <section aria-labelledby="intel-title" className="grid min-w-0 gap-3">
    <div className={row}>
      <div className="grid gap-1">
        <h2 id="intel-title" className="text-lg font-medium">市场情绪与政策动态</h2>
        <p className={hint}>本组数据仅供观察，未计入预测权重。{data?.local ? "本机保留首次采集记录。" : ""}</p>
      </div>
      <Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
        <RefreshCw className={cn("size-3.5", query.isFetching && "motion-safe:animate-spin")} />
        {query.isFetching ? "正在获取" : "刷新动态"}
      </Button>
    </div>
    {query.isPending && <p role="status" className={hint}>正在核对沪深市场数据和官方发布…</p>}
    {query.isError && <p role="alert" className="text-sm text-warn">
      {data ? "本次刷新失败，以下保留上次结果。" : "动态数据暂不可用，可稍后刷新。"}
    </p>}
    {data && <>
      {!data.date && <p className="text-sm text-warn">沪深 300 收盘日期暂无法核实，暂停展示涨跌停与资金数据。</p>}
      {data.date && date && data.date !== date && <p className="text-sm text-warn">
        沪深 300 最新有效收盘日为 {data.date}，与上方行情日 {date} 不同。下方各项按标注日期展示。
      </p>}
      {data.date && <div className="grid gap-3 xl:grid-cols-2">
        <Limits stats={data.limits} date={data.date} archiveError={data.archiveError} savedAt={data.limitSavedAt} />
        <Funding stats={data.funding} date={data.date} />
      </div>}
      {data.policy ? <Policy feed={data.policy} local={data.local} /> :
        <p className={hint}>官方发布暂不可用。</p>}
    </>}
  </section>;
}

function Limits({ stats, date, archiveError, savedAt }: { stats: Snapshot["limits"]; date: string; archiveError: boolean; savedAt: string | null }) {
  return <article className={card}>
    <div className={row}>
      <h3 className="text-sm font-medium">沪深涨跌停</h3>
      <time className="text-xs tabular text-muted">{date}</time>
    </div>
    {stats ? <>
      <dl className="grid grid-cols-3 gap-3 sm:grid-cols-5">
        {([
          ["涨停", stats.up, "text-up"], ["跌停", stats.down, "text-down"], ["炸板", stats.broken, ""],
          ["炸板率", stats.breakRate == null ? null : (stats.breakRate * 100).toFixed(1) + "%", ""],
          ["最高连板", stats.maxStreak == null ? null : stats.maxStreak + " 板", ""],
        ] as const).map(([label, value, color]) =>
          <div key={label}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className={cn("mt-1 text-lg font-medium tabular", value == null ? "text-muted" : color)}>{value ?? "—"}</dd>
          </div>)}
      </dl>
      {savedAt && <p className="text-xs text-warn">本次未取得同日数据，显示本机快照。采集于 {ago(savedAt)}（北京时间）。</p>}
      <p className={hint}>{stats.scope}横线表示缺少可核实的数据。</p>
      <a href={stats.sourceUrl} className="inline-flex w-fit items-center gap-1 text-xs text-steel hover:underline"
        target="_blank" rel="noopener noreferrer">{stats.source}<ArrowUpRight className="size-3" /></a>
      {archiveError && <p className="text-xs text-warn">本次涨跌停存档失败。</p>}
    </> : <p className={hint}>东方财富涨跌停专题暂未提供可核实的当日数据。</p>}
  </article>;
}

function Funding({ stats, date }: { stats: Snapshot["funding"]; date: string }) {
  return <article className={card}>
    <div className={row}>
      <h3 className="text-sm font-medium">沪深融资融券</h3>
      <span className="flex items-center gap-2 text-xs tabular text-muted">
        {stats && stats.date !== date && <Badge tone="warn">披露滞后</Badge>}
        <time>{stats?.date ?? date}</time>
      </span>
    </div>
    {stats ? <>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.items.map(item => {
          const flow = item.label === "融资净买入" && item.value !== 0;
          return <div key={item.label}>
            <dt className="text-xs text-muted">{item.label}</dt>
            <dd className={cn("mt-1 text-lg font-medium tabular", flow && (item.value > 0 ? "text-up" : "text-down"))}>
              {flow && item.value > 0 ? "+" : ""}{item.value.toFixed(2)}
            </dd>
          </div>;
        })}
      </dl>
      <p className={hint}>单位为{stats.items[0].unit}。{stats.note}</p>
      <a href="https://data.eastmoney.com/rzrq/" target="_blank" rel="noopener noreferrer"
        className="inline-flex w-fit items-center gap-1 text-xs text-steel hover:underline">
        {stats.source}<ArrowUpRight className="size-3" />
      </a>
    </> : <p className={hint}>东方财富近一周的两市融资融券数据暂无法核实。</p>}
  </article>;
}

function Policy({ feed, local }: { feed: NonNullable<Snapshot["policy"]>; local: boolean }) {
  const [selected, setSelected] = useState("");
  const [expanded, setExpanded] = useState(false);
  const source = feed.sources.includes(selected) ? selected : "";
  const items = feed.items.filter(item => !source || item.source === source);
  const firstSeen = local && !feed.unavailable.includes("本机政策存档");
  return <article className={card}>
    <div className={row}>
      <h3 className="text-sm font-medium">官方发布 <span className="ml-1 text-xs font-normal text-muted">{items.length} 条</span></h3>
      <select aria-label="筛选政策来源" value={source}
        className="h-10 rounded-md border border-border bg-bg-elevated px-3 text-sm text-fg"
        onChange={e => { setSelected(e.target.value); setExpanded(false); }}>
        <option value="">全部来源</option>
        {feed.sources.map(s => <option key={s} value={s}>{s}</option>)}
      </select>
    </div>
    <p className={hint}>按官网发布日期排列，采集时间为北京时间。收盘后发布或采集的信息不代表当时已知。</p>
    {!!feed.unavailable.length && <p className="text-xs text-warn">{feed.unavailable.join("、")}暂不可用。</p>}
    {items.length > 0 && <ul className="divide-y divide-border">
      {(expanded ? items : items.slice(0, 4)).map(item =>
        <li key={item.url} className="grid gap-1.5 py-3 sm:grid-cols-[7rem_1fr] sm:gap-x-4">
          <span className="flex flex-wrap items-center gap-2 text-xs text-muted sm:flex-col sm:items-start sm:gap-1">
            <time className="tabular" dateTime={item.date}>{item.date}</time>
            <span>{item.source}</span>
          </span>
          <div className="grid min-w-0 gap-1">
            <a href={item.url} target="_blank" rel="noopener noreferrer" className="w-fit break-words text-sm leading-relaxed hover:text-steel hover:underline">
              {item.title}<ArrowUpRight className="ml-1 inline size-3.5 text-steel" />
            </a>
            <span className="text-xs tabular text-muted">{firstSeen ? "本机首次采集" : "采集"} <time dateTime={item.firstSeen}>{ago(item.firstSeen)}</time></span>
          </div>
        </li>)}
    </ul>}
    {items.length > 4 && <Button variant="outline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? <><ChevronUp className="size-4" />收起</> : <><ChevronDown className="size-4" />查看全部 {items.length} 条</>}
    </Button>}
  </article>;
}
