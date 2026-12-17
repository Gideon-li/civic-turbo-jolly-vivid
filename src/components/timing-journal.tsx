import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CALIBRATION_UNIVERSE } from "@/lib/research/calibration-universe";
import type { TimingDay } from "@/lib/research/timing-log.server";

type Entry = { call: TimingDay["calls"][number]; intel: TimingDay["intel"] };
const stocks = new Map(CALIBRATION_UNIVERSE.map(s => [s.symbol, s]));
const field = "h-11 min-w-0 max-w-full rounded-sm border border-border bg-bg-elevated px-3 text-sm text-fg";
const panel = "grid min-w-0 content-start gap-3 rounded-lg border border-border bg-surface p-4 text-fg sm:p-5";
const note = "text-xs leading-relaxed text-muted";
const pageSize = 12;
const pct = (v?: number | null) => v == null ? "—" : (v * 100).toFixed(2) + "%";
const stamp = (iso: string) => new Date(iso).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
const bullish = ({ call }: Entry) => call.upProbability >= 0.5;
const selected = (row: Entry) => bullish(row) && row.call.market && row.call.sector;
const confirmed = (row: Entry) => selected(row) && row.call.flow === true;
const policy = ({ intel }: Entry) => intel.policyComplete && intel.policyCount != null ? intel.policyCount > 0 : null;

function stage(row: Entry) {
  if (!bullish(row)) return "未看涨";
  if (!row.call.market) return "市场未通过";
  if (!row.call.sector) return "行业未通过";
  return confirmed(row) ? "资金确认" : "量价入选";
}

function Comparison({ title, groups }: { title: string; groups: [string, Entry[]][] }) {
  return (
    <table className="w-full text-right text-xs tabular sm:text-sm" aria-label={title}>
      <thead className="text-muted">
        <tr>
          {[title, "命中率", "收涨 / 信号", "天数"].map(label =>
            <th key={label} scope="col" className="pb-2 font-normal first:text-left">{label}</th>)}
        </tr>
      </thead>
      <tbody>
        {groups.map(([name, entries]) => {
          const hits = entries.filter(r => r.call.outcome!.actualReturn > 0).length;
          return (
            <tr key={name} className="border-t border-border">
              <th scope="row" className="py-2 text-left font-normal">{name}</th>
              <td className="font-medium">{pct(entries.length ? hits / entries.length : null)}</td>
              <td>{hits} / {entries.length}</td>
              <td>{new Set(entries.map(r => r.call.asOf)).size}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Results({ rows }: { rows: Entry[] }) {
  const scored = rows.filter(r => r.call.outcome && !r.call.outcome.late);
  const late = rows.filter(r => r.call.outcome?.late).length;
  const pending = rows.length - scored.length - late;
  const positive = scored.filter(bullish);
  const picks = scored.filter(selected);
  const flow = picks.filter(r => r.call.flow != null);
  const mood = picks.filter(r => r.call.alert != null);
  const events = picks.filter(r => policy(r) != null);
  return (
    <>
      <dl className="grid grid-cols-2 gap-4 rounded-lg border border-border bg-surface p-4 text-fg sm:grid-cols-4 sm:p-5" aria-live="polite">
        {[
          ["首次归档", rows.length, new Set(rows.map(r => r.call.asOf)).size + " 个预测日"],
          ["到期已计分", scored.length, "其中看涨 " + positive.length + " 条"],
          ["待核对", pending, "等待到期行情"],
          ["迟录排除", late, "仅保留明细"],
        ].map(([label, n, hint]) =>
          <div key={label}>
            <dt className={note}>{label}</dt>
            <dd className="my-1 text-xl font-medium tabular">{n}</dd>
            <dd className={note}>{hint}</dd>
          </div>)}
      </dl>
      {!scored.length ? <p className={note} role="status">
        {pending ? "还没有可计分的到期预测。核对完成后将展示各组看涨命中率。" : "当前记录均为迟录，无法计分。"}
      </p> : (
        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
          <article className={panel}>
            <h3 className="font-medium">看涨信号与资金确认</h3>
            <Comparison title="量价筛选" groups={[
              ["原始看涨", positive],
              ["通过市场", positive.filter(r => r.call.market)],
              ["量价入选", picks],
              ["被排除", positive.filter(r => !selected(r))],
            ]} />
            <p className={note}>上涨概率 ≥ 50% 算看涨，同时通过市场和行业条件才入选。到期收盘价高于预测日收盘价算命中。</p>
            <Comparison title="资金对照" groups={[
              ["资料齐全", flow],
              ["资金确认", flow.filter(confirmed)],
              ["未确认", flow.filter(r => !r.call.flow)],
            ]} />
            <p className={note}>仅比较量价入选且有资金数据的信号，缺少资料的 {picks.length - flow.length} 条不计入资金对照。</p>
          </article>
          <article className={panel}>
            <h3 className="font-medium">入选信号的情绪与政策观察</h3>
            <Comparison title="市场情绪" groups={[
              ["有预警", mood.filter(r => r.call.alert)],
              ["无预警", mood.filter(r => !r.call.alert)],
            ]} />
            <p className={note}>排除情绪数据缺失的 {picks.length - mood.length} 条。预警与政策分别按量价入选信号统计。</p>
            <Comparison title="政策标题" groups={[
              ["有匹配", events.filter(r => policy(r))],
              ["无匹配", events.filter(r => !policy(r))],
            ]} />
            <p className={note}>政策来源不完整的 {picks.length - events.length} 条不参与比较。仅看首次归档时已采集的当日标题，不判断利好或利空。同日多只股票受共同因素影响，需同时关注天数。</p>
          </article>
        </div>
      )}
    </>
  );
}

function Detail({ entry }: { entry: Entry }) {
  const { call, intel } = entry;
  const { outcome } = call;
  const stock = stocks.get(call.symbol);
  const result = !outcome ? "待核对" : outcome.late ? "迟录排除" : !bullish(entry) ? "未看涨" :
    outcome.actualReturn > 0 ? "看涨命中" : "看涨未命中";
  return (
    <details className="group min-w-0">
      <summary className="grid cursor-pointer grid-cols-2 items-center gap-3 p-4 text-sm tabular hover:bg-surface md:grid-cols-5">
        <div>
          <span className="flex items-center gap-1">
            <ChevronDown aria-hidden className="size-4 shrink-0 text-muted group-open:rotate-180" />
            {stock?.name ?? call.symbol}
          </span>
          <span className={note}>{call.symbol.slice(2)} · {stock?.industry}</span>
        </div>
        <div>{call.asOf}<span className={"block " + note}>{outcome ? "至 " + outcome.date : "等待到期行情"}</span></div>
        <div><span className={"block " + note}>上涨概率</span>{pct(call.upProbability)}</div>
        <div><span className={"block " + note}>实际涨跌</span>{pct(outcome?.actualReturn)}</div>
        <div>{stage(entry)}<span className="block text-xs text-steel">{result}</span></div>
      </summary>
      <div className="grid gap-2 bg-surface p-4 text-xs leading-relaxed wrap-anywhere text-muted">
        <p>首次归档 {stamp(call.recordedAt)} · {call.version} · {call.source}</p>
        <p>市场{call.market ? "通过" : "未通过"} · 行业{call.sector ? "通过" : "未通过"} ·
          资金{call.flow == null ? "资料不足" : call.flow ? "确认" : "未确认"} ·
          情绪{call.alert == null ? "资料不足" : call.alert ? "有预警" : "无预警"}</p>
        <p>涨停 {intel.up ?? "—"} 家 · 跌停 {intel.down ?? "—"} 家 · 炸板率 {pct(intel.breakRate)} ·
          政策标题{policy(entry) == null ? "来源不完整" : "匹配 " + intel.policyCount + " 条"}</p>
        {intel.events.map(event =>
          <a key={event.url} href={event.url} target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center text-steel underline underline-offset-4">{event.source} · {event.title}</a>)}
        {outcome && <p>到期核对 {stamp(outcome.confirmedAt)} · {outcome.source}</p>}
      </div>
    </details>
  );
}

const filters = {
  全部记录: () => true,
  原始看涨: bullish,
  量价入选: selected,
  资金确认: confirmed,
  待核对: ({ call }: Entry) => !call.outcome,
  到期已计分: ({ call }: Entry) => call.outcome && !call.outcome.late,
  迟录排除: ({ call }: Entry) => call.outcome?.late,
};

export function TimingJournal({ days, h }: { days: TimingDay[]; h: 1 | 3 | 5 }) {
  const [date, setDate] = useState("");
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState("");
  const [filter, setFilter] = useState<keyof typeof filters>("全部记录");
  const [page, setPage] = useState(1);
  if (!days.length) return (
    <div role="status" className={panel}>
      <p className="text-sm">尚无择时留存记录。</p>
      <p className={note}>仅在交易日北京时间 17:15 后，取得当日完整收盘行情时首次归档。不会补录昨日预测，也不会把历史回测计入留存结果。</p>
    </div>
  );
  const ordered = [...days].sort((a,b) => b.recordedAt.localeCompare(a.recordedAt));
  const versions = [...new Set(ordered.map(d => d.version))];
  const current = versions.includes(version) ? version : versions[0];
  const batches = ordered.filter(d => d.version === current);
  const term = query.trim().toLowerCase();
  const rows = batches.filter(d => !date || d.asOf === date).flatMap(({ calls, intel }) =>
    calls.filter(c => c.horizon === h && (c.symbol + (stocks.get(c.symbol)?.name ?? "")).toLowerCase().includes(term))
      .map(call => ({ call, intel })));
  const detail = rows.filter(filters[filter]).sort(({call:a},{call:b}) =>
    b.asOf.localeCompare(a.asOf) || b.upProbability - a.upProbability || a.symbol.localeCompare(b.symbol));
  const pages = Math.max(1, Math.ceil(detail.length / pageSize));
  const index = Math.min(page, pages);
  return (
    <div className="grid min-w-0 gap-3">
      <p className={note}>每个预测日只保留首批记录。迟录和待核对的预测不计入命中率。以下时间均为北京时间。</p>
      <div className="flex min-w-0 flex-wrap gap-2">
        {versions.length > 1 && <select aria-label="择时归档版本" value={current} className={field}
          onChange={e => { setVersion(e.target.value); setDate(""); setPage(1); }}>
          {versions.map(v => <option key={v}>{v}</option>)}
        </select>}
        <select aria-label="择时预测日" className={field} value={date} onChange={e => { setDate(e.target.value); setPage(1); }}>
          <option value="">全部预测日</option>
          {batches.map(d => <option key={d.asOf}>{d.asOf}</option>)}
        </select>
        <input type="search" aria-label="检索择时股票" className={field + " w-full sm:w-60"}
          placeholder="股票名称或代码" value={query} onChange={e => { setQuery(e.target.value); setPage(1); }} />
      </div>
      {rows.length ? <>
        <Results rows={rows} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium">归档明细 · {detail.length} 条</h3>
          <select aria-label="择时明细筛选" className={field} value={filter}
            onChange={e => { setFilter(e.target.value as keyof typeof filters); setPage(1); }}>
            {Object.keys(filters).map(label => <option key={label}>{label}</option>)}
          </select>
        </div>
        <div className="min-w-0 divide-y divide-border rounded-lg border border-border bg-bg-elevated text-fg">
          {detail.slice((index - 1) * pageSize, index * pageSize).map(row =>
            <Detail key={[row.call.version, row.call.asOf, row.call.symbol, h].join("/")} entry={row} />)}
          {!detail.length && <p role="status" className="p-4 text-sm text-muted">当前筛选没有匹配的明细。</p>}
        </div>
        {pages > 1 && <nav className="flex items-center justify-between gap-2" aria-label="择时复盘分页">
          <Button className="h-11" variant="outline" disabled={index === 1} onClick={() => setPage(index - 1)}>上一页</Button>
          <span className="text-xs tabular text-muted">{index} / {pages}</span>
          <Button className="h-11" variant="outline" disabled={index === pages} onClick={() => setPage(index + 1)}>下一页</Button>
        </nav>}
      </> : <p role="status" className={note}>该周期、预测日和股票条件下没有匹配的归档记录。</p>}
    </div>
  );
}
