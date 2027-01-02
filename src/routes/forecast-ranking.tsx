import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchMarketView } from "@/lib/research/market-view-api";
import { RefreshCw, Square } from "lucide-react";
import { StockFilters } from "@/components/stock-tags";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { fetchForecastRanking } from "@/lib/research/forecast-ranking-api";
import { selectForecastRanking, type ForecastRankingResult, type ForecastRankingSort } from "@/lib/research/forecast-ranking";
import type { ForecastHorizon } from "@/lib/research/forecast";
import { matchesStockFilters, type MarketFilter } from "@/lib/research/tags";
import { UNIVERSE } from "@/lib/research/universe";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/forecast-ranking")({ component: ForecastRankingPage });
type Sort = ForecastRankingSort;
type RankedRow = ReturnType<typeof selectForecastRanking>["ranked"][number];
const names = new Map(UNIVERSE.map((s) => [s.symbol, s]));
const pct = (n: number | null, signed = false) => n === null ? "—" : `${signed && n > 0 ? "+" : ""}${(n * 100).toFixed(1)}${signed ? " 个百分点" : "%"}`;
const exclusions = { failed: "数据获取失败", stale: "数据已过旧", "different-date": "行情日期与本榜最新日期不同", insufficient: "完整预测或 60 个验证样本不足" };

function ForecastRankingPage() {
  const [market, setMarket] = useState<MarketFilter>("全部");
  const [industry, setIndustry] = useState("");
  const [keyword, setKeyword] = useState("");
  const [horizon, setHorizon] = useState<ForecastHorizon>(1);
  const [sort, setSort] = useState<Sort>("probability");
  const [results, setResults] = useState<ForecastRankingResult[]>([]);
  const [running, setRunning] = useState(false);
  const [started, setStarted] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [screen, setScreen] = useState(false);
  const study = useQuery({
    queryKey: ["market-view"], queryFn: () => fetchMarketView(),
    enabled: screen && started, staleTime: 60_000, retry: false,
  });
  const run = useRef(0);
  const scope = useMemo(() => UNIVERSE.filter((s) => matchesStockFilters(s, market, industry, keyword)), [market, industry, keyword]);
  const scopeKey = scope.map((s) => s.symbol).join(",");
  useEffect(() => {
    run.current += 1;
    setResults([]); setRunning(false); setStarted(false); setCancelled(false);
    return () => { run.current += 1; };
  }, [scopeKey]);
  const ranking = useMemo(() => selectForecastRanking(results, horizon, sort), [results, horizon, sort]);
  const available = study.data?.forecasts.filter(s => s.h === horizon && s.date === ranking.asOf) ?? [];
  const experiment = (r: RankedRow) => available.find(s => s.symbol === r.entry.symbol && s.p === r.forecast.upProbability);
  const displayed = screen ? ranking.ranked.filter(r => experiment(r)?.selected) : ranking.ranked;

  async function calculate() {
    const id = ++run.current;
    setRunning(true); setStarted(true); setCancelled(false); setResults([]);
    if (screen && started) void study.refetch();
    // Small sequential batches limit the provider load; each server batch has at most three concurrent jobs.
    for (let i = 0; i < scope.length; i += 6) {
      if (id !== run.current) return;
      const symbols = scope.slice(i, i + 6).map((s) => s.symbol);
      let batch: ForecastRankingResult[];
      try { batch = (await fetchForecastRanking({ data: { symbols } })).results; }
      catch (error) { batch = symbols.map((symbol) => ({ ok: false as const, symbol, error: error instanceof Error ? error.message : "数据请求失败，请重试" })); }
      if (id !== run.current) return;
      setResults((previous) => [...previous, ...batch]);
    }
    if (id === run.current) setRunning(false);
  }

  return (
    <div className="grid min-w-0 gap-5">
      <header className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <h1 className="text-2xl font-medium tracking-tight">短期预测准确率排名</h1>
          <Link to="/forecast-review" className="inline-flex min-h-11 items-center text-sm text-steel hover:underline">预测复盘 →</Link>
        </div>
        <p className="max-w-3xl text-sm leading-relaxed text-muted">默认按当前上涨概率从高到低排序。历史指标取最近 60 个不重叠样本。看涨命中率是模型看涨（上涨概率 ≥ 50%）时，实际收涨的比例。看涨次数越少，结果越容易波动。</p>
        <p className="text-xs text-muted">范围为当前 {UNIVERSE.length} 只研究样本，非全市场。各股票验证起止日期可能不同，排名本身存在历史择优偏差。</p>
      </header>
      <section className="grid gap-4 rounded-lg border border-border bg-surface p-4">
        <StockFilters rows={UNIVERSE} market={market} onMarketChange={setMarket} industry={industry} onIndustryChange={setIndustry} keyword={keyword} onKeywordChange={setKeyword} />
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" className="size-4" checked={screen} onChange={e => setScreen(e.target.checked)}/>
            仅看通过双条件筛选的 A 股
          </label>
          <Link to="/calibration" search={{view:"ranking",days:horizon}} className="py-2 text-steel hover:underline">120 只沪深股 · 校准排名 →</Link>
          <Link to="/contest" search={{view:"joint",h:horizon}} className="py-2 text-steel hover:underline">市场联合 · 大盘方向与个股强弱 →</Link>
          <Link to="/contest" search={{view:"exit",h:horizon}} className="py-2 text-steel hover:underline">退出策略 · 卖出时机与盈利校准 →</Link>
          <Link to="/contest" search={{view:"profit",h:horizon}} className="py-2 text-steel hover:underline">盈利竞赛 · 仓位与止盈止损 →</Link>
          <Link to="/contest" search={{view:"select",h:horizon}} className="py-2 text-steel hover:underline">高置信度精选池 →</Link>
          <Link to="/contest" search={{view:"cross",h:horizon}} className="py-2 text-steel hover:underline">横截面选股 · 跑赢沪深 300 →</Link>
          <Link to="/contest" search={{view:"difference",h:horizon}} className="py-2 text-steel hover:underline">模型差异与命中分析 →</Link>
          <Link to="/contest" search={{view:"capital",h:horizon}} className="py-2 text-steel hover:underline">资金竞赛与回撤 →</Link>
          <Link to="/contest" search={{view:"regime",h:horizon}} className="py-2 text-steel hover:underline">分行情竞赛与高置信度筛选 →</Link>
          <Link to="/contest" search={{view:"intel",h:horizon}} className="py-2 text-steel hover:underline">政策与新闻竞赛 →</Link>
          <Link to="/contest" search={{view:"boost",h:horizon}} className="py-2 text-steel hover:underline">机器学习竞赛 →</Link>
          <Link to="/contest" search={{view:"ranking",h:horizon}} className="py-2 text-steel hover:underline">多模型竞争与排盘实验 →</Link>
          <Link to="/timing" search={{view:"signals",days:horizon}} className="py-2 text-steel hover:underline">市场择时与资金确认 →</Link>
          <Link to="/market-study" search={{view:"signals",days:horizon}} className="py-2 text-steel hover:underline">市场实验与各模型概率 →</Link>
        </div>
        {screen && <p className="text-xs leading-relaxed text-muted">现用模型 ≥ 55% 且市场环境候选 ≥ 50%。按同日同一现用概率匹配，港股和缺少对照的股票不参与筛选。筛选未证明能稳定提高命中率。</p>}
        <div className="flex flex-wrap items-end justify-between gap-3 border-t border-border pt-4">
          <div className="grid gap-2">
            <span className="text-xs text-muted">预测周期</span>
            <div className="flex flex-wrap gap-2" aria-label="排名周期">
              {([1, 3, 5] as const).map((h) => <Button key={h} size="lg" variant={h === horizon ? "default" : "outline"} aria-pressed={h === horizon} onClick={() => setHorizon(h)}>{h === 5 ? "1 周（5 日）" : `${h} 个交易日`}</Button>)}
            </div>
          </div>
          <label className="grid gap-2 text-xs text-muted">排名依据
            <select aria-label="排名依据" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="h-11 rounded-sm border border-border bg-bg-elevated px-3 text-sm text-fg">
              <option value="probability">当前上涨概率 · 从高到低</option>
              <option value="precision">看涨命中率</option>
              <option value="conservative">保守参考 · 95% 下界</option>
              <option value="accuracy">历史方向准确率</option>
              <option value="lift">超过多数类基准的幅度</option>
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button size="lg" onClick={() => void calculate()} disabled={running || scope.length === 0}><RefreshCw className={cn("size-4", running && "motion-safe:animate-spin")} />{running ? "计算中" : `计算当前范围（${scope.length}）`}</Button>
            {running && <Button size="lg" variant="outline" onClick={() => { run.current += 1; setRunning(false); setCancelled(true); }}><Square className="size-3" />停止</Button>}
          </div>
        </div>
      </section>

      <div role="status" aria-live="polite" className="text-sm text-muted">
        {!scope.length ? "没有符合条件的研究样本，请调整筛选。" : !started ? "选择范围后点击计算。一次计算同时得到 1、3、5 日结果，切换周期和排序无需重新获取。" :
          `${running ? "正在计算" : cancelled ? "已停止 · 部分结果" : "计算完成"} ${results.length} / ${scope.length} · 可排名 ${ranking.ranked.length} · 暂不排名 ${ranking.excluded.length}${ranking.asOf ? ` · 本榜行情截至 ${ranking.asOf}` : ""}`}
        {(running || cancelled) && <span className="block mt-1">当前仅为已完成标的的临时排名，不代表所选范围的完整结果。</span>}
        {results.some((result) => result.ok && result.archived) && <span className="mt-1 block text-xs">本机已有预测记录，可在「预测复盘」查看到期结果。</span>}
      </div>

      {screen && started && <p className="text-sm text-muted" role="status">
        {study.isFetching ? "正在核对市场环境和行业样本…" : study.isError ? "实验数据加载失败，请取消筛选查看正式排名。" :
          "双条件入选 " + displayed.length + " 只 · 可匹配 " + ranking.ranked.filter(r => experiment(r)).length + " 只 · 未匹配 " + ranking.ranked.filter(r => !experiment(r)).length + " 只"}
      </p>}
      {displayed.length > 0 && <>
        <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
          <table className="w-full min-w-max text-left text-sm" aria-label="准确率排名">
            <thead className="bg-surface text-xs text-muted"><tr>{["排名 / 证券", "历史准确率", "95% 下界", "多数类基准差", "当前上涨概率", "看涨命中率", "验证日期 / 样本", "查看"].map((label, index) => {
              const sorted = index === { probability: 4, precision: 5, accuracy: 1, conservative: 2, lift: 3 }[sort];
              return <th key={label} scope="col" aria-sort={sorted ? "descending" : undefined} className="px-4 py-3 font-medium">{label}{sorted ? " ↓" : ""}</th>;
            })}</tr></thead>
            <tbody>{displayed.map((row, index) => <RankingRow key={row.entry.symbol} row={row} index={index} />)}</tbody>
          </table>
        </div>
        <div className="grid gap-3 md:hidden" aria-label="准确率排名移动版">
          {displayed.map((row, index) => <RankingCard key={row.entry.symbol} row={row} index={index} />)}
        </div>
        <p className="text-xs leading-relaxed text-muted">每条仅统计最近 60 个样本，可能与个股页的全历史准确率不同。95% 下界不是未来准确率下限；多次筛选、样本相关性和市场变化均可能削弱历史优势。上涨概率只描述本次方向估计。</p>
      </>}
      {started && !running && ranking.ranked.length === 0 && <p className="rounded-lg border border-border bg-surface p-5 text-sm text-muted">当前没有满足排名条件的标的。数据失败、日期不一致和样本不足均不会以 0% 混入排名。</p>}
      {ranking.excluded.length > 0 && <details className="rounded-lg border border-border bg-surface p-4">
        <summary className="min-h-8 cursor-pointer text-sm">暂不排名的标的（{ranking.excluded.length}）</summary>
        <ul className="mt-3 grid gap-2 text-sm text-muted">{ranking.excluded.map(({ entry, reason }) => <li key={entry.symbol}>{names.get(entry.symbol)?.name ?? entry.symbol} · {exclusions[reason]}{!entry.ok ? `：${entry.error}` : `（行情 ${entry.asOf}）`}</li>)}</ul>
      </details>}
      <Link to="/method" className="inline-flex min-h-11 w-fit items-center text-sm text-steel hover:underline">查看验证方法与数据限制</Link>
    </div>
  );
}

function StockName({ row, index }: { row: RankedRow; index: number }) {
  const stock = names.get(row.entry.symbol)!;
  return <div><div className="font-medium"><span className="mr-2 tabular text-muted">{index + 1}</span>{stock.name}</div><div className="mt-1 text-xs text-muted">{stock.code} · {stock.board} · {stock.industry}</div></div>;
}

function RankingRow({ row, index }: { row: RankedRow; index: number }) {
  const m = row.forecast.metrics;
  return <tr className="border-t border-border bg-bg-elevated">
    <td className="px-4 py-4"><StockName row={row} index={index} /></td>
    <td className="px-4 py-4 tabular font-medium">{pct(m.directionAccuracy)}</td>
    <td className="px-4 py-4 tabular">{pct(m.accuracyLow)}</td>
    <td className={cn("px-4 py-4 tabular", (m.accuracyLift ?? 0) > 0 ? "text-steel" : "text-warn")}>{pct(m.accuracyLift, true)}<span className="mt-1 block text-xs text-muted">基准 {pct(m.majorityBaselineAccuracy)}</span></td>
    <td className="px-4 py-4 tabular">{pct(row.forecast.upProbability)}</td>
    <td className="px-4 py-4 tabular">{pct(m.bullishPrecision)}
      <span className="mt-1 block text-xs text-muted">{m.bullishCount ? `${m.bullishHits} / ${m.bullishCount} 次` : "无看涨样本"}</span>
    </td>
    <td className="px-4 py-4 text-xs text-muted"><div>{m.startDate} ～ {m.endDate}</div><span>{m.sampleCount} 个不重叠样本</span></td>
    <td className="px-4 py-4"><Link to="/forecast" search={{ symbol: row.entry.symbol }} className="inline-flex min-h-11 items-center text-steel hover:underline">预测详情</Link></td>
  </tr>;
}

function RankingCard({ row, index }: { row: RankedRow; index: number }) {
  const m = row.forecast.metrics;
  return <article className="grid gap-4 rounded-lg border border-border bg-bg-elevated p-4">
    <div className="flex flex-wrap items-start justify-between gap-2"><StockName row={row} index={index} /><Badge tone={(m.accuracyLift ?? 0) > 0 ? "steel" : "warn"}>{(m.accuracyLift ?? 0) > 0 ? "历史高于基准" : "未超过基准"}</Badge></div>
    <dl className="grid grid-cols-2 gap-4">{[
      ["历史准确率", pct(m.directionAccuracy)], ["95% 下界", pct(m.accuracyLow)],
      ["看涨命中率", pct(m.bullishPrecision)], ["命中 / 看涨次数", m.bullishCount ? `${m.bullishHits} / ${m.bullishCount}` : "无看涨样本"],
      ["多数类基准差", pct(m.accuracyLift, true)], ["当前上涨概率", pct(row.forecast.upProbability)],
    ].map(([label, value]) => <div key={label}><dt className="text-xs text-muted">{label}</dt><dd className="mt-1 tabular text-lg">{value}</dd></div>)}</dl>
    <p className="text-xs text-muted">{m.startDate} ～ {m.endDate}<br />{m.sampleCount} 个不重叠样本 · 基准 {pct(m.majorityBaselineAccuracy)}</p>
    <Link to="/forecast" search={{ symbol: row.entry.symbol }} className="inline-flex min-h-11 items-center text-sm text-steel hover:underline">查看预测详情</Link>
  </article>;
}
