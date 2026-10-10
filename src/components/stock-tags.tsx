import { useId } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { displayTags, MARKET_FILTERS, matchesFilter, matchesStockFilters, stockIndustries, tagTone, type MarketFilter, type StockFilterRow } from "@/lib/research/tags";
import { UNIVERSE_AS_OF, type Board } from "@/lib/research/types";
import { cn } from "@/lib/utils";

export function StockTags({
  board,
  code,
  className,
}: {
  board: Board;
  code: string;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex flex-wrap gap-1", className)}>
      {displayTags({ board, code }).map((t) => (
        <Badge key={t} tone={tagTone(t)}>
          {t}
        </Badge>
      ))}
    </span>
  );
}

export function TagFilter({
  value,
  onChange,
  counts,
}: {
  value: MarketFilter;
  onChange: (v: MarketFilter) => void;
  counts: Partial<Record<MarketFilter, number>>;
}) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="市场与主题筛选">
      {MARKET_FILTERS.map((f) => (
        <Button
          key={f}
          type="button"
          variant="outline"
          size="lg"
          aria-pressed={value === f}
          onClick={() => onChange(f)}
          className={cn(
            "h-11 gap-1.5 rounded-full px-3 font-normal",
            value === f ? "border-steel bg-surface-2 text-fg" : "border-border text-muted hover:text-fg",
          )}
        >
          {f}
          {typeof counts[f] === "number" && (
            <span className="tabular text-xs text-subtle">{counts[f]}</span>
          )}
        </Button>
      ))}
    </div>
  );
}

export function countFilters(rows: readonly StockFilterRow[]) {
  const counts: Partial<Record<MarketFilter, number>> = { 全部: rows.length };
  for (const f of MARKET_FILTERS) {
    if (f === "全部") continue;
    counts[f] = rows.filter((s) => matchesFilter(s, f)).length;
  }
  return counts;
}

export type StockFiltersProps = {
  rows: readonly StockFilterRow[];
  market: MarketFilter;
  onMarketChange: (value: MarketFilter) => void;
  industry: string;
  onIndustryChange: (value: string) => void;
  keyword: string;
  onKeywordChange: (value: string) => void;
};

export function StockFilters({ rows, market, onMarketChange, industry, onIndustryChange, keyword, onKeywordChange }: StockFiltersProps) {
  const id = useId();
  const industries = stockIndustries(rows);
  const counts = countFilters(rows.filter((s) => matchesStockFilters(s, "全部", industry, keyword)));
  const visibleCount = rows.filter((s) => matchesStockFilters(s, market, industry, keyword)).length;
  const hasFilters = market !== "全部" || industry !== "" || keyword !== "";
  return (
    <section className="grid gap-3" aria-label="证券筛选">
      <TagFilter value={market} onChange={onMarketChange} counts={counts} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1.5 text-sm text-muted" htmlFor={`${id}-industry`}>
          行业
          <select id={`${id}-industry`} value={industry} onChange={(e) => onIndustryChange(e.target.value)} className="h-11 w-full min-w-0 rounded-sm border border-border bg-surface px-3 text-sm text-fg outline-none focus:ring-2 focus:ring-steel/40">
            <option value="">全部行业</option>
            {industry && !industries.includes(industry) && <option value={industry}>{industry}</option>}
            {industries.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm text-muted" htmlFor={`${id}-keyword`}>
          搜索证券
          <input id={`${id}-keyword`} type="search" value={keyword} onChange={(e) => onKeywordChange(e.target.value)} placeholder="名称 / 代码 / 行业 / 主题" className="h-11 w-full min-w-0 rounded-sm border border-border bg-surface px-3 text-sm text-fg outline-none focus:ring-2 focus:ring-steel/40" />
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted" role="status">显示 {visibleCount} / {rows.length} 只 · 当前研究名单</p>
        {hasFilters && <Button type="button" variant="ghost" size="lg" className="h-11 px-3" onClick={() => { onMarketChange("全部"); onIndustryChange(""); onKeywordChange(""); }}>清除筛选</Button>}
      </div>
      <p className="text-xs leading-relaxed text-subtle">沪深包含主板、科创板、创业板。行业及新能源主题为研究名单静态分类（{UNIVERSE_AS_OF}），不代表全市场实时板块成分。</p>
    </section>
  );
}

export function StockFilterEmpty() {
  return <p className="rounded-lg border border-border bg-surface px-4 py-6 text-sm text-muted">当前筛选没有匹配证券。可切换市场、行业或清除筛选。</p>;
}
