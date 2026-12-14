import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { compareLive, type Experiment } from "@/lib/research/market-log";
import { fetchMarketJournal } from "@/lib/research/market-view-api";
import { UNIVERSE } from "@/lib/research/universe";

const names = new Map(UNIVERSE.map(s => [s.symbol, s.name]));
const note = "text-xs leading-relaxed text-muted";
const field = "h-11 min-w-0 rounded-md border border-border bg-bg-elevated px-3 text-sm text-fg";
const pageSize = 12;
const pct = (v?: number | null, digits = 1) => v == null ? "—" : (v * 100).toFixed(digits) + "%";
const time = (v: string) => new Date(v).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });

function verdict(r: Experiment, p: number | null = r.upProbability) {
  if (p === null) return "无预测";
  if (!r.outcome) return "待核对";
  if (r.outcome.late) return "留存过晚";
  return (r.outcome.actualReturn > 0) === (p >= 0.5) ? "命中" : "未命中";
}

function Results({ rows }: { rows: Experiment[] }) {
  const s = compareLive(rows);
  const pendingPicks = rows.filter(r => !r.outcome && r.selected).length;
  return (
    <div className="grid min-w-0 gap-3">
      <dl className="grid grid-cols-2 gap-4 rounded-lg border border-border bg-surface p-4 sm:grid-cols-4">
        {[
          ["已核对并计分", s.n, s.days + " 个预测起始日"],
          ["待核对", s.pending, "其中 " + pendingPicks + " 条通过筛选"],
          ["筛选后看涨命中率", pct(s.count ? s.hits / s.count : null), s.count ? s.hits + " / " + s.count + " 次收涨" : "暂无已计分的入选记录"],
          ["筛选覆盖率", pct(s.n ? s.count / s.n : null), s.n ? "入选 " + s.count + " / " + s.n + " 条" : "等待到期核对"],
        ].map(([label, value, detail]) => (
          <div key={label}>
            <dt className={note}>{label}</dt>
            <dd className="my-1 text-xl font-medium tabular sm:text-2xl">{value}</dd>
            <dd className={note}>{detail}</dd>
          </div>
        ))}
      </dl>
      {s.n > 0 ? (
        <div className="grid min-w-0 gap-3 rounded-lg border border-border bg-surface p-3 sm:p-4">
          <table className="w-full text-right text-xs tabular sm:text-sm" aria-label="留存模型对照">
            <thead className="text-muted">
              <tr>
                {["模型", "方向准确率", "看涨命中率", "Brier"].map(label =>
                  <th key={label} scope="col" className="pb-2 font-normal first:text-left">{label}</th>)}
              </tr>
            </thead>
            <tbody>
              {([["现用模型", s.baseline], ["完整候选", s.context], ["LightGBM", s.light], ["XGBoost", s.boost]] as const)
                .map(([label, model]) => (
                  <tr key={label} className="border-t border-border">
                    <th scope="row" className="py-2 text-left font-normal">{label}</th>
                    <td className="py-2">{pct(model.accuracy)}<span className="block text-xs text-muted">{model.count} 条</span></td>
                    <td>{pct(model.precision)}<span className="block text-xs text-muted">看涨 {model.bullish} 次</span></td>
                    <td>{model.brier?.toFixed(4) ?? "—"}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          <p className={note}>
            同期始终预测非上涨的准确率为 {pct((s.n - s.context.rises) / s.n)}。Brier 越小，概率误差越低。
            各模型只计入有预测的记录，样本不同需谨慎比较。同日起始的多只股票可能受同一行情影响。
          </p>
        </div>
      ) : <p className={note}>暂无可计分的预测。到期后将对照现用模型、完整候选与两种树模型。</p>}
      <p className={note}>
        现用模型上涨概率 ≥ 55% 且完整候选 ≥ 50% 时入选。命中率和覆盖率仅统计已计分记录。
        首个后续有效交易日北京时间 09:00 起才留存的预测不计分，已发现 {s.late} 条。
      </p>
    </div>
  );
}

function RecordDetail({ row: r }: { row: Experiment }) {
  const state = verdict(r);
  return (
    <details className="group">
      <summary className="grid cursor-pointer grid-cols-2 items-center gap-3 p-4 text-sm hover:bg-surface sm:grid-cols-5">
        <div><span className="mr-1 text-muted">›</span>{names.get(r.symbol)}
          <span className="block text-xs text-muted">{r.symbol.slice(2)} · {r.selected ? "入选" : "未入选"}</span>
        </div>
        <div className="text-xs text-muted">{r.asOf}<span className="block">{r.outcome ? "至 " + r.outcome.date : "等待有效日线"}</span></div>
        <div className="tabular"><span className="block text-xs text-muted">候选上涨概率</span>{pct(r.upProbability)}</div>
        <div className="tabular"><span className="block text-xs text-muted">实际涨跌</span>{pct(r.outcome?.actualReturn, 2)}</div>
        <div><Badge tone={state === "命中" ? "steel" : state === "未命中" ? "warn" : "neutral"}>{state}</Badge></div>
      </summary>
      <div className="grid gap-3 bg-surface p-4 text-xs leading-relaxed text-muted">
        <p>首次留存 {time(r.recordedAt)} · {r.version} · 市场{r.regime} · {r.source}</p>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {([["现用模型", r.baseline], ["完整候选", r.upProbability], ["LightGBM", r.light], ["XGBoost", r.boost]] as const)
            .map(([label, p]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="text-fg tabular">{pct(p)} · {verdict(r, p)}</dd>
              </div>
            ))}
        </dl>
        {r.outcome && <p>核对时间 {time(r.outcome.confirmedAt)} · {r.outcome.source}</p>}
      </div>
    </details>
  );
}

function Records({ rows }: { rows: Experiment[] }) {
  const [version, setVersion] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("全部状态");
  const [page, setPage] = useState(1);
  const versions = [...new Set([...rows].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)).map(r => r.version))];
  const current = versions.includes(version) ? version : versions[0];
  const term = query.trim().toLowerCase();
  const scoped = rows.filter(r => r.version === current && (r.symbol + names.get(r.symbol)).toLowerCase().includes(term));
  const visible = scoped.filter(r => status === "全部状态" || (status === "已入选" ? r.selected : verdict(r) === status))
    .sort((a, b) => b.asOf.localeCompare(a.asOf) || b.upProbability - a.upProbability || a.symbol.localeCompare(b.symbol));
  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  const index = Math.min(page, pages);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <select className={field} aria-label="留存实验版本" value={current} onChange={e => { setVersion(e.target.value); setPage(1); }}>
          {versions.map(v => <option key={v}>{v}</option>)}
        </select>
        <input className={field + " w-full sm:w-60"} type="search" aria-label="检索实验股票" placeholder="股票名称或代码"
          value={query} onChange={e => { setQuery(e.target.value); setPage(1); }} />
      </div>
      {scoped.length > 0 ? <Results rows={scoped} /> : <p className={note}>没有找到匹配的实验记录。</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">逐笔核对 · {visible.length} 条</h3>
        <select aria-label="实验明细状态" className={field} value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}>
          {["全部状态", "已入选", "待核对", "命中", "未命中", "留存过晚"].map(v => <option key={v}>{v}</option>)}
        </select>
      </div>
      <p className={note}>版本和股票搜索会更新统计。状态只筛选明细，命中按完整候选的方向判断。上涨概率达到 50% 计为看涨，实际持平归入非上涨。展开查看首次留存时间和各模型的概率。</p>
      <div className="divide-y divide-border rounded-lg border border-border bg-bg-elevated">
        {visible.slice((index - 1) * pageSize, index * pageSize).map(r =>
          <RecordDetail key={[r.symbol, r.version, r.asOf].join("/")} row={r} />)}
        {!visible.length && <p className="p-4 text-sm text-muted">此条件下暂无明细。</p>}
      </div>
      {pages > 1 && <nav aria-label="实验明细分页" className="flex items-center justify-between gap-2">
        <Button variant="outline" disabled={index === 1} onClick={() => setPage(index - 1)}>上一页</Button>
        <span className="text-xs tabular text-muted">{index} / {pages}</span>
        <Button variant="outline" disabled={index === pages} onClick={() => setPage(index + 1)}>下一页</Button>
      </nav>}
    </>
  );
}

export function MarketJournal({ h }: { h: 1 | 3 | 5 }) {
  const journal = useQuery({
    queryKey: ["market-journal"],
    queryFn: () => fetchMarketJournal(),
    staleTime: 60_000,
    retry: false,
  });
  const rows = journal.data?.rows.filter(r => r.horizon === h) ?? [];
  return (
    <section className="grid min-w-0 gap-4" aria-label="市场模型留存复盘">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-medium">{h} 日预测 · 实验留存复盘</h2>
        {journal.data?.local !== false && (
          <Button variant="outline" disabled={journal.isFetching} onClick={() => void journal.refetch()}>
            <RefreshCw className={journal.isFetching ? "size-4 motion-safe:animate-spin" : "size-4"} />
            {journal.isFetching ? "正在核对" : "刷新记录"}
          </Button>
        )}
      </header>
      {journal.isPending && <p role="status" className={note}>正在读取本机实验记录…</p>}
      {journal.isError && <p role="alert" className="text-sm text-warn">实验记录读取失败。{journal.data ? "下方保留上次读取的结果。" : "请稍后重试。"}</p>}
      {journal.data && (journal.data.local ? (
        <>
          <p className={note}>本机实验单独存档，与旧版预测分开统计。每只股票在同一行情日、周期和版本下保留首次预测。按个股有效交易日核对前复权收盘涨跌，时间均为北京时间。刷新可能沿用 5 分钟缓存。</p>
          {rows.length ? <Records key={h} rows={rows} /> : <p className={note}>本机暂未留存该周期的实验预测。</p>}
        </>
      ) : <p className={note}>实验留存仅在本机启动的股票助手中可用。此处可以查看历史实验。</p>)}
    </section>
  );
}
