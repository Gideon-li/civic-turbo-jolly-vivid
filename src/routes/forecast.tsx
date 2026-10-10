import { createFileRoute, Link } from "@tanstack/react-router";
import { ForecastPanel } from "@/components/forecast-panel";
import { UNIVERSE } from "@/lib/research/universe";

export const Route = createFileRoute("/forecast")({
  validateSearch: (search: Record<string, unknown>): { symbol?: string } => ({
    symbol: typeof search.symbol === "string" && UNIVERSE.some((stock) => stock.symbol === search.symbol) ? search.symbol : undefined,
  }),
  component: ForecastPage,
});

function ForecastPage() {
  const { symbol } = Route.useSearch();
  const navigate = Route.useNavigate();
  const stock = UNIVERSE.find((item) => item.symbol === symbol) ?? UNIVERSE[0];

  return (
    <div className="grid min-w-0 gap-5">
      <header className="grid gap-2">
        <h1 className="text-2xl font-medium tracking-tight">短期预测与验证</h1>
        <p className="max-w-3xl text-sm leading-relaxed text-muted">把预测和历史检验放在一起看。趋势、均值回归和历史漂移按不同周期调整权重，用真实历史日 K 逐步验证方向、概率和收益区间。</p>
      </header>
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="grid w-full gap-2 sm:w-80">
          <label htmlFor="forecast-stock" className="text-xs text-muted">选择研究标的</label>
          <select id="forecast-stock" value={stock.symbol} onChange={(event) => void navigate({ search: { symbol: event.target.value } })} className="h-11 w-full rounded-sm border border-border bg-bg-elevated px-3 text-sm text-fg outline-none focus:ring-2 focus:ring-steel/40">
            {UNIVERSE.map((item) => <option key={item.symbol} value={item.symbol}>{item.code} · {item.name} · {item.board}</option>)}
          </select>
        </div>
        <div className="grid gap-1 text-sm sm:text-right">
          <span>{stock.industry} · {stock.board}</span>
          <Link to="/stock/$code" params={{ code: stock.code }} className="inline-flex min-h-11 items-center text-steel hover:underline sm:justify-end">查看 {stock.name} 研究详情</Link>
        </div>
      </div>
      <ForecastPanel key={stock.symbol} symbol={stock.symbol} />
    </div>
  );
}
