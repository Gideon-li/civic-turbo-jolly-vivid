import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { StockTable } from "@/components/stock-table";
import { StockFilterEmpty, StockFilters } from "@/components/stock-tags";
import { Disclaimer } from "@/components/disclaimer";
import { useMarket } from "@/lib/market-store";
import { matchesStockFilters, type MarketFilter } from "@/lib/research/tags";

export const Route = createFileRoute("/quotes")({ component: QuotesPage });

function QuotesPage() {
  const stocks = useMarket((s) => s.stocks);
  const [q, setQ] = useState("");
  const [tag, setTag] = useState<MarketFilter>("全部");
  const [industry, setIndustry] = useState("");
  const rows = stocks.filter((s) => matchesStockFilters(s, tag, industry, q));

  return (
    <div className="grid gap-4">
      <header>
        <h1 className="text-2xl font-medium tracking-tight">行情</h1>
        <p className="mt-1 text-sm text-muted">
          按市场、板块与行业交叉筛选，可进一步搜索证券名称或代码。
        </p>
      </header>
      <StockFilters rows={stocks} market={tag} onMarketChange={setTag} industry={industry} onIndustryChange={setIndustry} keyword={q} onKeywordChange={setQ} />
      {rows.length ? <StockTable rows={rows} /> : <StockFilterEmpty />}
      <Disclaimer compact />
    </div>
  );
}
