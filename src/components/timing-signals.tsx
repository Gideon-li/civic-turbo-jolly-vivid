import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CALIBRATION_UNIVERSE } from "@/lib/research/calibration-universe";
import { marketLabel } from "@/lib/research/tags";
import type { PeerSignal } from "@/lib/research/timing";

type Signal = PeerSignal & { raw: number };
const stocks = new Map(CALIBRATION_UNIVERSE.map(s => [s.symbol, s]));
const boards = ["全部板块", "沪市主板", "深市主板", "科创板", "创业板"];
const stages = ["全名单", "原始看涨", "量价入选", "资金确认", "被排除"] as const;
const field = "h-11 w-full min-w-0 rounded-sm border border-border bg-bg-elevated px-3 text-sm text-fg outline-none focus:ring-2 focus:ring-steel/40";
const note = "text-xs leading-relaxed text-muted";
const col = "md:px-3 md:py-3 md:text-right";
const mobileLabel = "mb-1 block text-xs text-muted md:hidden";
const pct = (v: number | null) => v == null ? "—" : (v * 100).toFixed(2) + "%";
const change = (v: number | null) => v == null ? "—" : (v > 0 ? "+" : "") + (v * 100).toFixed(2) + " 个百分点";

function classify(row: Signal, market: boolean) {
  if (row.raw < 0.5) return "未看涨";
  if (!market) return "市场未通过";
  if (row.peers < 2 || !row.sector) return "行业未通过";
  return row.flow === true ? "资金确认" : "量价入选";
}

export function TimingSignals({ rows, market }: { rows: Signal[]; market: boolean }) {
  const [board, setBoard] = useState(boards[0]);
  const [stage, setStage] = useState<typeof stages[number]>("全名单");
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const entries = rows.flatMap(row => {
    const stock = stocks.get(row.symbol);
    if (!stock) return [];
    const name = marketLabel(stock.board);
    const status = classify(row, market);
    const selected = status === "量价入选" || status === "资金确认";
    return [{ row, stock, name, status, selected }];
  });
  const ranked = entries.filter(({ row, stock, name, selected, status }) => {
    if (board !== boards[0] && board !== name) return false;
    if (needle && ![row.symbol, stock.name, row.industry, name].some(v => v.toLowerCase().includes(needle))) return false;
    switch (stage) {
      case "原始看涨": return row.raw >= 0.5;
      case "量价入选": return selected;
      case "资金确认": return status === "资金确认";
      case "被排除": return row.raw >= 0.5 && !selected;
      default: return true;
    }
  }).sort((a,b) => b.row.raw - a.row.raw || a.row.symbol.localeCompare(b.row.symbol));

  return (
    <div className="grid min-w-0 gap-3">
      <section className="grid min-w-0 gap-3 rounded-lg border border-border bg-surface p-4 text-sm text-fg" aria-label="择时排名筛选">
        <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3">
          <label className="col-span-2 grid min-w-0 gap-1.5 text-muted sm:col-span-1">
            搜索证券
            <input type="search" className={field} placeholder="名称 / 代码 / 行业" value={search} onChange={e => setSearch(e.target.value)} />
          </label>
          <label className="grid min-w-0 gap-1.5 text-muted">
            板块
            <select className={field} value={board} onChange={e => setBoard(e.target.value)}>
              {boards.map(b => <option key={b}>{b}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1.5 text-muted">
            筛选阶段
            <select className={field} value={stage} onChange={e => setStage(e.target.value as typeof stage)}>
              {stages.map(s => <option key={s}>{s}</option>)}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p className={note} role="status">
            显示 {ranked.length} / {entries.length} 只 · 量价入选 {ranked.filter(s => s.selected).length} 只 ·
            其中资金确认 {ranked.filter(s => s.status === "资金确认").length} 只
          </p>
          {(board !== boards[0] || stage !== "全名单" || search) &&
            <Button variant="ghost" type="button" className="h-11 px-2"
              onClick={() => { setBoard(boards[0]); setStage("全名单"); setSearch(""); }}>清除筛选</Button>}
        </div>
        <p className={note}>按原始上涨概率从高到低排列。概率 ≥ 50% 算看涨，同时通过市场和行业条件的信号列入量价入选。被排除仅统计未通过这两步筛选的看涨信号。</p>
        <details className="border-t border-border">
          <summary className="min-h-11 cursor-pointer py-3 text-sm text-steel">同行强弱与资金确认怎么算</summary>
          <div className={"grid gap-2 " + note}>
            <p>同行只看名单中同行业的其他股票，至少需要 2 只。同行近 5 日平均涨幅减去沪深 300 同期涨幅，得出相对强弱。相对强弱为正，或比前 5 日改善，即通过行业条件。</p>
            <p>同行近 3 日主力净流入占比的均值为正，且高于前 3 日，才满足资金条件。至少要有 2 只同行具备完整资金数据，且覆盖同行的 80% 及以上。横线表示数据不足。</p>
          </div>
        </details>
      </section>
      {ranked.length ? <div className="min-w-0 md:overflow-hidden md:rounded-lg md:border md:border-border">
        <table className="block w-full text-left text-sm tabular md:table" aria-label="择时排名">
          <thead className="hidden bg-surface text-right text-xs text-muted md:table-header-group">
            <tr>
              <th scope="col" className="px-3 py-3 text-left font-medium">排名 / 证券</th>
              <th scope="col" className="px-3 py-3 font-medium" aria-sort="descending">原始上涨概率 ↓</th>
              <th scope="col" className="px-3 py-3 font-medium">筛选结果</th>
              <th scope="col" className="px-3 py-3 font-medium">同行 5 日相对强弱</th>
              <th scope="col" className="px-3 py-3 font-medium">同行 3 日净流入占比均值</th>
              <th scope="col" className="px-3 py-3 font-medium">较前 3 日变化</th>
            </tr>
          </thead>
          <tbody className="grid min-w-0 gap-3 sm:grid-cols-2 md:table-row-group">
            {ranked.map(({ row, stock, name, selected, status }, i) =>
              <tr key={row.symbol} className="grid min-w-0 grid-cols-2 gap-3 rounded-lg border border-border bg-bg-elevated p-4 text-fg md:table-row md:rounded-none md:border-0 md:border-t">
                <th scope="row" className="col-span-2 font-medium md:px-3 md:py-3">
                  <span className="mr-2 text-muted">{i+1}</span>{stock.name}
                  <span className="mt-1 block text-xs font-normal text-muted">{stock.code} · {name} · {row.industry}</span>
                </th>
                <td className={col}>
                  <span className={mobileLabel}>原始上涨概率 ↓</span>
                  <span className="font-medium text-steel">{pct(row.raw)}</span>
                </td>
                <td className={col}>
                  <span className={mobileLabel}>筛选结果</span>
                  {selected ? <Badge tone="steel">{status}</Badge> : <span className={note}>{status}</span>}
                </td>
                <td className={"col-span-2 " + col}>
                  <span className={mobileLabel}>同行 5 日相对强弱</span>
                  {pct(row.relative)}
                  <span className="ml-2 text-xs text-muted md:ml-0 md:mt-1 md:block">
                    {row.peers < 2 ? "同行不足 2 只，无法入选" : "较前 5 日 " + change(row.change)}
                  </span>
                </td>
                <td className={col}>
                  <span className={mobileLabel}>同行 3 日净流入占比</span>
                  {pct(row.share)}
                  <span className="mt-1 block text-xs text-muted">有数据 {row.flowPeers} / {row.peers} 只</span>
                </td>
                <td className={col}>
                  <span className={mobileLabel}>较前 3 日变化</span>
                  {change(row.flowChange)}
                </td>
              </tr>)}
          </tbody>
        </table>
      </div> : <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted" role="status">
        {!entries.length ? "当前周期暂无可比较的预测。" :
          !market && (stage === "量价入选" || stage === "资金确认") ? "市场条件未通过，本期没有入选信号。" :
            "当前条件没有匹配的股票。可更换板块、筛选阶段或清除筛选。"}
      </p>}
    </div>
  );
}
