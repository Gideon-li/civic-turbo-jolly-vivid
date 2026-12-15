import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { CalibrationEntry } from "@/lib/research/calibration-log.server";
import { CALIBRATION_UNIVERSE } from "@/lib/research/calibration-universe";
import { scoreEntries } from "@/lib/research/forecast-log";

const names = new Map(CALIBRATION_UNIVERSE.map(s => [s.symbol, s.name]));
const note = "text-xs leading-relaxed text-muted";
const field = "h-11 min-w-0 max-w-full rounded-md border border-border bg-bg-elevated px-3 text-sm text-fg";
const pageSize = 12;
const pct = (n?: number | null) => n == null ? "—" : (n * 100).toFixed(2) + "%";
const stamp = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium", timeStyle: "medium", timeZone: "Asia/Shanghai", hour12: false,
});

function verdict(row: CalibrationEntry, p = row.upProbability) {
  if (!row.outcome) return "待核对";
  if (row.outcome.late) return "迟录排除";
  return (p >= 0.5) === (row.outcome.actualReturn > 0) ? "命中" : "未命中";
}

function Summary({ rows }: { rows: CalibrationEntry[] }) {
  const raw = scoreEntries(rows, "baseline");
  const calibrated = scoreEntries(rows);
  const pending = rows.filter(r => !r.outcome);
  const late = rows.length - pending.length - calibrated.count;
  const valid = rows.filter(r => r.outcome && !r.outcome.late);
  const days = new Set(valid.map(r => r.asOf)).size;
  const picks = valid.filter(r => r.selected);
  const hits = picks.filter(r => r.outcome!.actualReturn > 0).length;
  return (
    <div className="grid min-w-0 gap-3 rounded-lg border border-border bg-surface p-4 text-fg sm:p-5">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4" aria-live="polite">
        {[
          ["首次归档", rows.length, new Set(rows.map(r => r.symbol)).size + " 只股票"],
          ["待核对", pending.length, "其中入选 " + pending.filter(r => r.selected).length + " 条"],
          ["到期已计分", valid.length, days + " 个预测日"],
          ["迟录排除", late, "仅保留明细"],
        ].map(([label, value, hint]) =>
          <div key={label}>
            <dt className={note}>{label}</dt>
            <dd className="my-1 text-xl font-medium tabular sm:text-2xl">{value}</dd>
            <dd className={note}>{hint}</dd>
          </div>)}
      </dl>
      {valid.length ? (
        <>
          <table className="w-full text-right text-xs tabular sm:text-sm" aria-label="首次归档模型对照">
            <thead className="text-muted">
              <tr>
                {["模型", "方向准确率", "看涨命中率", "Brier"].map(label =>
                  <th key={label} scope="col" className="pb-2 font-normal first:text-left">{label}</th>)}
              </tr>
            </thead>
            <tbody>
              {([["原始", raw], ["校准后", calibrated]] as const).map(([label, model]) =>
                <tr key={label} className="border-t border-border">
                  <th scope="row" className="py-2 text-left font-normal">{label}</th>
                  <td>{pct(model.accuracy)}<span className="block text-xs text-muted">{model.hits} / {model.count}</span></td>
                  <td>{pct(model.precision)}<span className="block text-xs text-muted">
                    {model.bullish ? model.bullishHits + " / " + model.bullish : "无看涨"}
                  </span></td>
                  <td>{model.brier?.toFixed(5) ?? "—"}</td>
                </tr>)}
            </tbody>
          </table>
          <p className="border-t border-border pt-3 text-sm leading-relaxed tabular">
            校准筛选覆盖 {pct(picks.length / valid.length)}（{picks.length} / {valid.length}）。
            {picks.length ? <>入选后有 {hits} 条收涨，看涨命中率为 {pct(hits / picks.length)}。</> : "已计分记录中暂无入选信号。"}
          </p>
          <p className={note}>上涨概率 ≥ 50% 算看涨，实际持平归为非上涨。Brier 越低，概率误差越小。同日多只股票可能受相同行情影响。</p>
        </>
      ) : (
        <p className={note} role="status">
          {pending.length ? "暂无可计分的到期预测。等个股有效交易日线齐全后，再核对实际涨跌。" : "已到期记录均为迟录，无法计算命中率。"}
        </p>
      )}
    </div>
  );
}

function RecordDetail({ row }: { row: CalibrationEntry }) {
  const state = verdict(row);
  const outcome = row.outcome;
  return (
    <details className="group min-w-0">
      <summary className="grid cursor-pointer grid-cols-2 items-center gap-3 p-4 text-sm tabular hover:bg-surface md:grid-cols-5">
        <div>
          <span className="flex items-center gap-1">
            <ChevronDown aria-hidden className="size-4 shrink-0 text-muted group-open:rotate-180" />
            {names.get(row.symbol)}
          </span>
          <span className={note}>{row.symbol.slice(2)} · {row.selected ? "入选" : "未入选"}</span>
        </div>
        <div className={note}>{row.asOf}<span className="block">{outcome ? "至 " + outcome.date : "等待到期行情"}</span></div>
        <div><span className="block text-xs text-muted">上涨概率 · 校准后</span>{pct(row.upProbability)}</div>
        <div><span className="block text-xs text-muted">实际涨跌</span>{pct(outcome?.actualReturn)}</div>
        <div><Badge tone={state === "命中" ? "steel" : state === "未命中" ? "warn" : "neutral"}>{state}</Badge></div>
      </summary>
      <div className="grid min-w-0 gap-3 bg-surface p-4 text-xs leading-relaxed wrap-anywhere text-muted">
        <p>首次归档 {stamp.format(new Date(row.recordedAt))} · {row.version} · {row.source}</p>
        <dl className="grid grid-cols-2 gap-3">
          {([["原始", row.baseline], ["校准后", row.upProbability]] as const).map(([label, p]) =>
            <div key={label}>
              <dt>{label}上涨概率</dt>
              <dd className="text-fg tabular">{pct(p)} · {p >= 0.5 ? "看涨" : "非上涨"} · {verdict(row, p)}</dd>
            </div>)}
        </dl>
        {outcome && <p>核对时间 {stamp.format(new Date(outcome.confirmedAt))} · {outcome.source}</p>}
      </div>
    </details>
  );
}

export function CalibrationJournal({ rows }: { rows: CalibrationEntry[] }) {
  const [query, setQuery] = useState("");
  const [day, setDay] = useState("");
  const [version, setVersion] = useState("");
  const [status, setStatus] = useState("全部状态");
  const [page, setPage] = useState(1);
  if (!rows.length) return <p className={note} role="status">当前范围还没有首次归档的预测。历史回测不会补入真实记录。</p>;

  const versions = [...new Set([...rows].sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt)).map(r => r.version))];
  const current = versions.includes(version) ? version : versions[0];
  const records = rows.filter(r => r.version === current);
  const days = [...new Set(records.map(r => r.asOf))].sort().reverse();
  const term = query.trim().toLowerCase();
  const scoped = records.filter(r => (!day || day === r.asOf) && (r.symbol + names.get(r.symbol)).toLowerCase().includes(term));
  const detail = scoped.filter(r => status === "全部状态" || (status === "已入选" ? r.selected : verdict(r) === status))
    .sort((a, b) => b.asOf.localeCompare(a.asOf) || b.upProbability - a.upProbability || a.symbol.localeCompare(b.symbol));
  const pages = Math.max(1, Math.ceil(detail.length / pageSize));
  const index = Math.min(page, pages);
  return (
    <div className="grid min-w-0 gap-3">
      <p className={note}>
        同一股票、预测日、周期与版本只保留首次预测。若首次归档时间已到下一有效交易日北京时间 09:00 或更晚，该条到期后不计分。
      </p>
      <div className="flex min-w-0 flex-wrap gap-2">
        {versions.length > 1 && (
          <select aria-label="校准归档版本" className={field} value={current}
            onChange={e => { setVersion(e.target.value); setDay(""); setPage(1); }}>
            {versions.map(v => <option key={v}>{v}</option>)}
          </select>
        )}
        <select aria-label="归档预测日" className={field} value={day} onChange={e => { setDay(e.target.value); setPage(1); }}>
          <option value="">全部预测日</option>
          {days.map(d => <option key={d}>{d}</option>)}
        </select>
        <input type="search" aria-label="检索校准归档股票" className={field + " w-full sm:w-60"}
          placeholder="股票名称或代码" value={query} onChange={e => { setQuery(e.target.value); setPage(1); }} />
      </div>
      {scoped.length > 0 ? (
        <>
          <Summary rows={scoped} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">归档明细 · {detail.length} 条</h3>
            <select aria-label="校准明细状态" className={field} value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}>
              {["全部状态", "已入选", "待核对", "命中", "未命中", "迟录排除"].map(s => <option key={s}>{s}</option>)}
            </select>
          </div>
          <p className={note}>状态仅筛选明细，命中按校准后的方向判断。展开查看原始预测和归档时间，时间均为北京时间。</p>
          <div className="min-w-0 divide-y divide-border rounded-lg border border-border bg-bg-elevated text-fg">
            {detail.slice((index - 1) * pageSize, index * pageSize).map(r =>
              <RecordDetail key={[r.symbol, r.asOf, r.horizon, r.version].join("/")} row={r} />)}
            {!detail.length && <p className="p-4 text-sm text-muted">当前状态没有匹配的预测。</p>}
          </div>
          {pages > 1 && <nav aria-label="校准归档分页" className="flex items-center justify-between gap-2">
            <Button type="button" variant="outline" className="h-11" disabled={index === 1} onClick={() => setPage(index - 1)}>上一页</Button>
            <span className="text-xs tabular text-muted">{index} / {pages}</span>
            <Button type="button" variant="outline" className="h-11" disabled={index === pages} onClick={() => setPage(index + 1)}>下一页</Button>
          </nav>}
        </>
      ) : <p className={note} role="status">该预测日和股票条件下没有归档记录。</p>}
    </div>
  );
}
