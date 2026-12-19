import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { fetchArchive } from "@/lib/research/forecast-review-api";
import { calibration, scoreEntries, type ForecastEntry } from "@/lib/research/forecast-log";
import audit from "@/lib/research/validation-20261211.json";
import { INDICES, UNIVERSE } from "@/lib/research/universe";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/forecast-review")({ component: Review });
type Tab = "留存预测" | "旧版快照" | "历史回测";
const titles: Tab[] = ["留存预测", "旧版快照", "历史回测"];
const securities = new Map(UNIVERSE.map(s => [s.symbol, s]));
const pct = (n?: number | null, digits = 1) => n == null ? "—" : (100 * n).toFixed(digits) + "%";
const card = "rounded-lg border border-border bg-surface p-4 sm:p-5";
const select = "h-11 rounded-md border border-border bg-bg-elevated px-3 text-sm text-fg";
const timestamp = (s: string) => new Date(s).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });

function Review() {
  const [horizon, setHorizon] = useState<1 | 3 | 5>(5);
  const [selected, choose] = useState<Tab>();
  const archive = useQuery({
    queryKey: ["forecast-archive"],
    queryFn: () => fetchArchive({ data: { refresh: false } }),
    retry: false,
    refetchInterval: (query) => query.state.data?.capturing ? 3000 : false,
  });
  const refresh = useMutation({
    mutationFn: () => fetchArchive({ data: { refresh: true } }),
    onSuccess: () => archive.refetch(),
  });
  const rows = archive.data?.entries ?? [];
  const live = rows.filter(r => !r.legacy && r.horizon === horizon);
  const old = rows.filter(r => r.legacy && r.horizon === horizon);
  const tab = selected ?? (archive.data?.local ? old.length && !live.some(r => r.outcome && !r.outcome.late) ? "旧版快照" : "留存预测" : "历史回测");
  const busy = archive.isFetching || refresh.isPending;
  return <div className="grid min-w-0 gap-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="grid gap-2">
        <h1 className="text-2xl font-medium tracking-tight">预测复盘</h1>
        <p className="text-sm text-muted">核对当时的上涨概率和到期收盘表现，比较不同模型的方向判断。</p>
        <Link to="/market-study" search={{view:"journal"}} className="inline-flex min-h-9 items-center text-sm text-steel hover:underline">核对市场环境与树模型的留存预测 →</Link>
        <Link to="/calibration" search={{view:"journal", days:horizon}} className="inline-flex min-h-9 items-center text-sm text-steel hover:underline">核对校准前后的留存预测 →</Link>
        <Link to="/contest" search={{view:"journal",h:horizon}} className="inline-flex min-h-9 items-center text-sm text-steel hover:underline">多模型留存复盘 →</Link>
        <Link to="/timing" search={{view:"journal", days:horizon}} className="inline-flex min-h-9 items-center text-sm text-steel hover:underline">核对市场择时与资金确认 →</Link>
      </div>
      <Link to="/forecast-ranking" className="inline-flex min-h-11 items-center gap-1 text-sm text-steel hover:underline">查看预测排名 <ArrowUpRight className="size-4" /></Link>
    </header>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border">
      <div className="flex flex-wrap gap-4">
        {titles.map(t => <button key={t} aria-pressed={tab === t} className={cn("min-h-11 border-b-2 text-sm", tab === t ? "border-steel text-fg" : "border-transparent text-muted")} onClick={() => choose(t)}>{t}{t === "历史回测" ? "" : " · " + (t === "旧版快照" ? old.length : live.length)}</button>)}
      </div>
      <div className="mb-2 flex gap-1 rounded-md bg-surface p-1">
        {([1,3,5] as const).map(h => <Button key={h} variant={horizon === h ? "default" : "ghost"} aria-pressed={horizon === h} onClick={() => setHorizon(h)}>{h} 日</Button>)}
      </div>
    </div>
    {archive.data?.capturing && <p role="status" className="text-sm text-muted">本机正在核对收盘数据，汇总会自动更新。</p>}
    {(archive.isError || refresh.isError) && <p role="alert" className="text-sm text-warn">存档读取失败，请检查本地记录。原始文件已保留。</p>}
    {tab === "历史回测" ? <Audit horizon={horizon} /> :
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-3xl text-sm leading-relaxed text-muted">{tab === "旧版快照"
          ? "从本机十月的页面存档恢复。概率精度为 0.1 个百分点，未留存的数据用横线标记。仅覆盖一个行情日，不能据此推断长期表现。"
          : "本机服务启动和运行期间每个工作日 17:30 检查全部研究标的。每只股票同一行情日、周期、版本只保留首次预测。停机期间不补造预测。"}</p>
        {archive.data?.local && <Button variant="outline" size="lg" onClick={() => refresh.mutate()} disabled={busy}><RefreshCw className={cn("size-4",busy && "motion-safe:animate-spin")} />{busy ? "正在核对" : "核对最新收盘"}</Button>}
      </div>
      {refresh.data && <p role="status" className="text-xs text-muted">本次有 {refresh.data.saved} / {UNIVERSE.length} 只股票取得可存档预测。行情缓存最长 5 分钟。</p>}
      {archive.data?.local ? <Journal key={tab + horizon} rows={tab === "旧版快照" ? old : live} legacy={tab === "旧版快照"} /> :
        <p className={card}>{archive.isLoading ? "正在读取记录…" : "记录仅保存在本机启动的股票助手中。这里可以查看历史回测。"}</p>}
    </>}
    <p className="text-xs leading-relaxed text-muted">按上涨概率 ≥ 50% 判为看涨，持平计入非上涨。看涨命中率只统计看涨时实际上涨的比例。Brier 衡量概率误差，越小越好，固定预测 50% 的分数为 0.2500。</p>
  </div>;
}

function Stat({label, value, note}: {label: string; value: string; note: string}) {
  return <div className="grid content-start gap-2">
    <dt className="text-xs text-muted">{label}</dt><dd className="tabular text-2xl font-medium">{value}</dd><dd className="text-xs leading-relaxed text-muted">{note}</dd>
  </div>;
}

function Journal({rows, legacy}: {rows: ForecastEntry[]; legacy: boolean}) {
  const [keyword, search] = useState("");
  const [status, filter] = useState("全部");
  const [limit, setLimit] = useState(24);
  const scoped = rows.filter(r => (r.symbol + securities.get(r.symbol)?.name).includes(keyword.trim()));
  const measured = scoped.filter(r => r.outcome && !r.outcome.late);
  const score = scoreEntries(measured);
  const pending = scoped.filter(r => !r.outcome).length;
  const result = (r: ForecastEntry) => !r.outcome ? "待核对" : r.outcome.late ? "留存过晚" :
    (r.upProbability >= 0.5) === (r.outcome.actualReturn > 0) ? "命中" : "未命中";
  const visible = scoped.filter(r => status === "全部" || result(r) === status)
    .sort((a,b) => b.asOf.localeCompare(a.asOf) || b.upProbability - a.upProbability);
  const days = new Set(measured.map(r => r.asOf)).size;
  const experiments = measured.filter(r => r.baseline != null && r.withEvents != null);
  const paired = measured.filter(r => r.baseline != null);
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <input type="search" className={select + " w-full sm:w-64"} aria-label="检索复盘股票" placeholder="股票名称或代码" value={keyword} onChange={e => {search(e.target.value); setLimit(24);}} />
      <span className="text-xs text-muted">共 {scoped.length} 条 · {pending} 条待核对 · {scoped.length - pending - measured.length} 条留存过晚</span>
    </div>
    <dl className={card + " grid grid-cols-2 gap-5 sm:grid-cols-4"}>
      <Stat label="已核对并计分" value={String(score.count)} note={days + " 个预测起始日"} />
      <Stat label="方向准确率" value={pct(score.accuracy)} note={score.count ? score.hits + " / " + score.count + " 次命中" : "等待核对"} />
      <Stat label="看涨命中率" value={pct(score.precision)} note={score.bullish ? score.bullishHits + " / " + score.bullish + " 次看涨后收涨" : "暂无已核对的看涨记录"} />
      <Stat label="实际上涨比例" value={pct(score.count ? score.rises / score.count : null)} note={score.count ? "始终看涨可命中 " + score.rises + " 次" : "等待核对"} />
    </dl>
    {!legacy && <div className={card + " grid gap-3 text-sm"}>
      <h2 className="font-medium">同一批已到期预测</h2>
      {!paired.length && <p className="text-muted">等待新预测到期后，再对照原版、当前模型和公告实验的表现。</p>}
      {paired.length > 0 && <Pair rows={paired} field="baseline" title="原版" />}
      {experiments.length > 0 && <Pair rows={experiments} field="withEvents" title="公告实验" />}
    </div>}
    {measured.length > 0 && <Calibration bins={calibration(measured.map(r => ({
      probability: r.upProbability, up: r.outcome!.actualReturn > 0,
    })))} />}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-medium">逐笔核对 · {visible.length} 条</h2>
      <select aria-label="明细状态" className={select} value={status} onChange={e=>{filter(e.target.value);setLimit(24);}}>{["全部","命中","未命中","待核对","留存过晚"].map(t=><option key={t}>{t}</option>)}</select>
    </div>
    <div className="divide-y divide-border rounded-lg border border-border bg-bg-elevated">
      {visible.slice(0,limit).map(r => <details key={[r.symbol,r.version,r.asOf].join("/")} className="group text-sm">
        <summary className="grid cursor-pointer grid-cols-2 items-center gap-3 p-4 sm:grid-cols-5 hover:bg-surface">
          <div><span className="mr-1 text-muted">›</span>{securities.get(r.symbol)?.name}<span className="mt-1 block text-xs text-muted">{r.symbol.slice(2)}</span></div>
          <div className="text-xs text-muted">{r.asOf}<span className="mt-1 block">{r.outcome ? "至 " + r.outcome.date : "等待有效日线"}</span></div>
          <div className="tabular"><span className="mb-1 block text-xs text-muted">上涨概率</span>{pct(r.upProbability)}</div>
          <div className="tabular"><span className="mb-1 block text-xs text-muted">实际涨跌</span>{pct(r.outcome?.actualReturn,2)}</div>
          <div><Badge tone={result(r)==="命中" ? "steel" : result(r)==="未命中" ? "warn" : "neutral"}>{result(r)}</Badge></div>
        </summary>
        <div className="grid gap-2 break-words bg-surface p-4 text-xs leading-relaxed text-muted">
          <p>{timestamp(r.recordedAt)}（北京时间） · {r.version} · {r.source}</p>
          <p>收盘收益估计 {pct(r.expectedReturn,2)} · 当时判断 {r.upProbability >= 0.5 ? "上涨" : "非上涨"}{r.benchmark && " · " + INDICES.find(i=>i.symbol===r.benchmark)?.name}</p>
          {!legacy && <p>原版上涨概率 {pct(r.baseline)} · 方向模型占比 {pct(r.mix)} · 公告实验上涨概率 {pct(r.withEvents)} · 窗口内公告 {r.eventCount ?? "—"} 条</p>}
          {r.outcome && <p>核对时间 {timestamp(r.outcome.confirmedAt)} · {r.outcome.source}</p>}
          <Link to="/forecast" search={{symbol:r.symbol}} className="py-2 text-steel hover:underline">查看当前预测 →</Link>
        </div>
      </details>)}
      {!visible.length && <p className="p-5 text-sm text-muted">当前条件下暂无记录。</p>}
    </div>
    {visible.length > limit && <Button variant="outline" onClick={() => setLimit(limit+24)}>继续显示</Button>}
    <p className="text-xs leading-relaxed text-muted">仅按股票搜索范围统计。状态筛选只改变明细。起止价格采用核对时同一份前复权日线，按该股有效交易日顺延。首个后续交易日北京时间 09:00 起才留存的记录不计分。多日预测可能重叠，同日股票也可能相关。</p>
  </>;
}

function Pair({ rows, field, title }: { rows: ForecastEntry[]; field: "baseline" | "withEvents"; title: string }) {
  const a = scoreEntries(rows), b = scoreEntries(rows,field);
  return <p className="text-muted">{title}与当前模型 · 共 {rows.length} 条 · 方向准确率 {pct(b.accuracy)} / {pct(a.accuracy)} · Brier {b.brier?.toFixed(4)} / {a.brier?.toFixed(4)}</p>;
}

function Calibration({ bins }: { bins: ReturnType<typeof calibration> }) {
  return <section className={card + " grid gap-3"}>
    <h3 className="font-medium">上涨概率与实际收涨比例</h3>
    <table aria-label="上涨概率分组核对" className="w-full text-right text-xs tabular sm:text-sm">
      <thead className="text-muted">
        <tr>{["概率区间", "平均预测", "实际收涨", "上涨 / 样本"].map(label =>
          <th scope="col" key={label} className="pb-2 font-normal first:text-left">{label}</th>)}</tr>
      </thead>
      <tbody>{bins.map(b => {
        const label = b.upper === 1 ? "≥ " + pct(b.lower, 0) : b.lower === 0 ? "< " + pct(b.upper, 0)
          : pct(b.lower, 0) + "–" + pct(b.upper, 0);
        return <tr key={b.lower} className="border-t border-border">
          <th scope="row" className="py-2.5 text-left font-normal">{label}</th>
          <td>{pct(b.mean)}</td>
          <td className={b.total ? "text-steel" : "text-muted"}>{pct(b.total ? b.rises / b.total : null)}</td>
          <td>{b.total ? b.rises + " / " + b.total : "—"}</td>
        </tr>;
      })}</tbody>
    </table>
    <p className="text-xs leading-relaxed text-muted">按未四舍五入的概率分组，包含下限、不含上限，最高组包含 100%。平均预测高于实际收涨比例，表示该组历史预测偏乐观。样本少或集中在同一天时，比例容易波动。</p>
  </section>;
}

function Audit({horizon}: {horizon: number}) {
  const [window, setWindow] = useState<"all"|"recent60"|"recent20">("all");
  const h = audit.horizons.find(h=>h.days===horizon)![window];
  const current = h.adaptiveWithoutEvents;
  const lift = (current.directionAccuracy - h.baseline.directionAccuracy)*100;
  return <section className="grid gap-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 className="font-medium">模型对照 · 截至 {audit.coverage.latestAsOf}</h2><p className="mt-1 text-xs text-muted">{h.firstOrigin} 至 {h.lastTarget} · {h.stocks} 只 · {h.samples.toLocaleString("zh-CN")} 个历史样本</p></div>
      <select aria-label="回测窗口" className={select} value={window} onChange={e=>setWindow(e.target.value as typeof window)}>
        <option value="all">全部验证样本</option><option value="recent60">每股最近 60 次</option><option value="recent20">每股最近 20 次</option>
      </select>
    </div>
    <div className="grid gap-3 md:grid-cols-3">
      {([["当前 · 量价与指数",current],["原版",h.baseline],["公告实验",h.adaptiveWithEvents]] as const).map(([name,m])=>
        <article key={name} className={cn(card,"grid gap-4",m===current && "border-steel")}>
          <h3 className="text-sm font-medium">{name}</h3>
          <div><div className="text-xs text-muted">方向准确率</div><div className="tabular mt-1 text-3xl">{pct(m.directionAccuracy,2)}</div></div>
          <dl className="grid gap-2 text-sm">
            {[["看涨命中率",pct(m.predictedUpPrecision,2)],["看涨次数",m.predictedUpCount],["Brier",m.brierScore.toFixed(4)]].map(([k,v])=><div key={k} className="flex justify-between gap-2"><dt className="text-muted">{k}</dt><dd className="tabular">{v}</dd></div>)}
          </dl>
        </article>)}
    </div>
    <Calibration bins={h.calibration} />
    <div className={card + " grid gap-2 text-sm leading-relaxed"}>
      <p>当前模型比原版{lift >= 0 ? "高" : "低"} {Math.abs(lift).toFixed(2)} 个百分点。同日历史多数方向命中 {pct(h.majorityAccuracy,2)}，始终看涨命中 {pct(h.alwaysUpAccuracy,2)}。</p>
      <p className="text-muted">这是本次升级时固定的历史重建。每股按周期取不重叠样本，多个股票可能受同一行情影响。版本选择参考了这些结果，未来表现请看留存预测。</p>
      <p className="text-muted">公告实验仅加入可核实披露时间的 A 股公告，在 {h.originsWithActiveEvents} 个样本中有近期事件。各股覆盖期不一，未覆盖的日期缺少事件信息。港股只用个股行情。</p>
    </div>
  </section>;
}
