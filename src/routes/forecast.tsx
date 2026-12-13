import { createFileRoute, Link } from "@tanstack/react-router";
import { ForecastPanel } from "@/components/forecast-panel";
import { UNIVERSE } from "@/lib/research/universe";
import { useState } from "react";
import { StockFilters } from "@/components/stock-tags";
import { matchesStockFilters, type MarketFilter } from "@/lib/research/tags";

export const Route = createFileRoute("/forecast")({
  validateSearch: (search: Record<string, unknown>): { symbol?: string } => ({
    symbol: typeof search.symbol === "string" && UNIVERSE.some((stock) => stock.symbol === search.symbol) ? search.symbol : undefined,
  }),
  component: ForecastPage,
});

function ForecastPage() {
  const { symbol } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [market, setMarket] = useState<MarketFilter>("全部");
  const [industry, setIndustry] = useState("");
  const [keyword, setKeyword] = useState("");
  const rows = UNIVERSE.filter((s) => matchesStockFilters(s, market, industry, keyword));
  const stock = rows.find((item) => item.symbol === symbol) ?? rows[0];

  return (
    <div className="grid min-w-0 gap-5">
      <header className="grid gap-2">
        <h1 className="text-2xl font-medium tracking-tight">短期预测与验证</h1>
        <p className="max-w-3xl text-sm leading-relaxed text-muted">按周期对比趋势、反转和历史漂移模型，查看量价与指数信号对上涨概率的影响。</p>
        <div className="flex flex-wrap gap-x-6"><Link to="/forecast-review" className="inline-flex min-h-11 items-center text-sm text-steel hover:underline">预测复盘 →</Link>
        <Link to="/forecast-ranking" className="inline-flex min-h-11 w-fit items-center text-sm text-steel hover:underline">查看短期预测准确率排名 →</Link></div>
      </header>
      <div className="rounded-lg border border-border bg-surface p-4"><StockFilters rows={UNIVERSE} market={market} onMarketChange={setMarket} industry={industry} onIndustryChange={setIndustry} keyword={keyword} onKeywordChange={setKeyword} /></div>
      {!stock ? <p className="rounded-lg border border-border p-5 text-sm text-muted">没有符合条件的研究标的，请调整筛选。</p> : <>
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="grid w-full gap-2 sm:w-80">
          <label htmlFor="forecast-stock" className="text-xs text-muted">选择研究标的</label>
          <select id="forecast-stock" value={stock.symbol} onChange={(event) => void navigate({ search: { symbol: event.target.value } })} className="h-11 w-full rounded-sm border border-border bg-bg-elevated px-3 text-sm text-fg outline-none focus:ring-2 focus:ring-steel/40">
            {rows.map((item) => <option key={item.symbol} value={item.symbol}>{item.code} · {item.name} · {item.board}</option>)}
          </select>
        </div>
        <div className="grid gap-1 text-sm sm:text-right">
          <span>{stock.industry} · {stock.board}</span>
          <Link to="/stock/$code" params={{ code: stock.code }} className="inline-flex min-h-11 items-center text-steel hover:underline sm:justify-end">查看 {stock.name} 研究详情</Link>
        </div>
      </div>
      <ForecastPanel key={stock.symbol} symbol={stock.symbol} />
      </>}
    </div>
  );
}
