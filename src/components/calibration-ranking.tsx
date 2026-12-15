import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CALIBRATION_UNIVERSE } from "@/lib/research/calibration-universe";
import type { CalibrationRankRow } from "@/lib/research/calibration-view.server";
import { marketLabel, stockIndustries } from "@/lib/research/tags";
import { cn } from "@/lib/utils";

const stocks = new Map(CALIBRATION_UNIVERSE.map(s => [s.symbol, s]));
const boards = ["全部", "沪市主板", "深市主板", "科创板", "创业板"] as const;
const metrics = [
  ["calibrated", "校准后上涨概率", "校准概率"], ["raw", "原始上涨概率", "原始概率"],
  ["accuracy", "历史方向准确率", "方向准确率"], ["precision", "看涨命中率", "看涨命中率"],
] as const;
type SortKey = typeof metrics[number][0];
const field = "h-11 w-full min-w-0 rounded-sm border border-border bg-bg-elevated px-3 text-sm text-fg outline-none focus:ring-2 focus:ring-steel/40";
const pct = (v: number | null) => v === null ? "—" : (v * 100).toFixed(2) + "%";

export function CalibrationRanking({ rows }: { rows: CalibrationRankRow[] }) {
  const [board, setBoard] = useState<typeof boards[number]>("全部");
  const [industry, setIndustry] = useState("");
  const [keyword, setKeyword] = useState("");
  const [onlySelected, setOnlySelected] = useState(false);
  const [sort, setSort] = useState<SortKey>("calibrated");
  const needle = keyword.trim().toLowerCase();
  const entries = rows.flatMap(row => {
    const stock = stocks.get(row.symbol);
    return stock ? [{ row, stock, boardName: marketLabel(stock.board) }] : [];
  });
  const industries = stockIndustries(entries.map(e => e.stock));
  const matched = entries.filter(({ row, stock, boardName }) =>
    (!onlySelected || row.selected) && (!industry || stock.industry === industry) &&
    (!needle || [row.symbol, stock.name, stock.industry, boardName].some(value => value.toLowerCase().includes(needle))));
  const ranked = matched.filter(e => board === "全部" || e.boardName === board)
    .sort(({ row: a }, { row: b }) => (b[sort] ?? -1) - (a[sort] ?? -1)
      || b.calibrated - a.calibrated || b.raw - a.raw || a.symbol.localeCompare(b.symbol));

  function clear() {
    setBoard("全部");
    setIndustry("");
    setKeyword("");
    setOnlySelected(false);
  }

  return <div className="grid min-w-0 gap-4">
    <section className="grid min-w-0 gap-3 rounded-lg border border-border bg-surface p-4 text-sm text-fg" aria-label="校准排名筛选">
      <div className="flex flex-wrap gap-2" role="group" aria-label="板块筛选">
        {boards.map(name => <Button key={name} type="button" size="lg" className="rounded-full px-3"
          variant={board === name ? "default" : "outline"} aria-pressed={board === name} onClick={() => setBoard(name)}>
          {name}
          <span className="tabular text-xs">{name === "全部" ? matched.length : matched.filter(e => e.boardName === name).length}</span>
        </Button>)}
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3">
        <label className="col-span-2 grid min-w-0 gap-1.5 text-muted sm:col-span-1">
          搜索证券
          <input type="search" value={keyword} onChange={e => setKeyword(e.target.value)} className={field} placeholder="名称 / 代码 / 行业 / 板块" />
        </label>
        <label className="grid min-w-0 gap-1.5 text-muted">
          行业
          <select value={industry} onChange={e => setIndustry(e.target.value)} className={field}>
            <option value="">全部行业</option>
            {industry && !industries.includes(industry) && <option value={industry}>{industry}</option>}
            {industries.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1.5 text-muted">
          排名依据（降序）
          <select value={sort} onChange={e => setSort(e.target.value as SortKey)} className={field}>
            {metrics.map(([key, , short]) => <option key={key} value={key}>{short}</option>)}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-2">
          <input type="checkbox" checked={onlySelected} onChange={e => setOnlySelected(e.target.checked)} className="size-4 accent-steel" />
          仅看入选
        </label>
        <p role="status" className="tabular text-xs text-muted">显示 {ranked.length} / {entries.length} 只 · 入选 {ranked.filter(e => e.row.selected).length} 只</p>
        {(board !== "全部" || industry || keyword || onlySelected) &&
          <Button type="button" size="lg" variant="ghost" className="px-2" onClick={clear}>清除筛选</Button>}
      </div>
      <p className="text-xs leading-relaxed text-muted">历史指标取每只股票校准后最近最多 60 条互不重叠的到期预测。看涨命中率仅统计校准后概率 ≥ 50% 的样本。样本较少时结果波动较大，无样本以横线表示。</p>
    </section>
    {ranked.length ? <div className="min-w-0 md:overflow-hidden md:rounded-lg md:border md:border-border">
      <table className="block w-full text-left text-sm tabular md:table" aria-label="校准排名">
        <thead className="hidden bg-surface text-right text-xs text-muted md:table-header-group">
          <tr>
            <th scope="col" className="px-3 py-3 text-left font-medium">排名 / 证券</th>
            <th scope="col" className="px-3 py-3 font-medium">筛选</th>
            {metrics.map(([key, name]) => <th key={key} scope="col" className="px-3 py-3 font-medium"
              aria-sort={sort === key ? "descending" : undefined}>{name}{sort === key && " ↓"}</th>)}
          </tr>
        </thead>
        <tbody className="grid min-w-0 gap-3 sm:grid-cols-2 md:table-row-group">
          {ranked.map(({ row, stock, boardName }, i) =>
            <tr key={row.symbol} className="grid min-w-0 grid-cols-2 gap-3 rounded-lg border border-border bg-bg-elevated p-4 text-fg md:table-row md:rounded-none md:border-0 md:border-t">
              <th scope="row" className="col-start-1 col-end-3 row-start-1 self-center pr-16 font-medium md:px-3 md:py-4">
                <span className="mr-2 text-muted">{i + 1}</span>{stock.name}
                <span className="mt-1 block text-xs font-normal text-muted">{stock.code} · {boardName} · {stock.industry}</span>
              </th>
              <td className="col-start-2 row-start-1 self-start justify-self-end text-right md:px-3 md:py-4">
                {row.selected ? <Badge tone="steel">入选</Badge> : <span className="text-xs text-muted">未入选</span>}
              </td>
              {metrics.map(([key, label]) => <td key={key} className="md:px-3 md:py-4 md:text-right">
                <span className="mb-1 block text-xs text-muted md:hidden">{label}{sort === key && " ↓"}</span>
                <span className={cn("text-base md:text-sm", sort === key && "font-medium text-steel")}>{pct(row[key])}</span>
                {key === "accuracy" && <span className="mt-1 block text-xs text-muted">{row.n} 条到期</span>}
                {key === "precision" && <span className="mt-1 block text-xs text-muted">{row.bullish} 条看涨</span>}
              </td>)}
            </tr>)}
        </tbody>
      </table>
    </div> : <p className="rounded-lg border border-border bg-surface p-5 text-sm text-muted" role="status">
      {entries.length ? "没有符合条件的股票，可调整筛选范围或清除筛选。" : "当前样本没有可供排名的预测。"}
    </p>}
  </div>;
}
