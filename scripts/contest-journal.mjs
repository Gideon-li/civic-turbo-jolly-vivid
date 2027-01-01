// Local CLI only. Forecasts are write-once; settlements live in separate files.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chartRoot, chartVersion } from "./research-journal.mjs";

const stocks = new Set(Object.keys(JSON.parse(readFileSync(new URL("../src/lib/research/listings.json", import.meta.url), "utf8"))));
const periods = [1, 3, 5, "month", "year"];
const models = [0, 1, 2, 3, 4, 5, 6];
const monthlySource = "东方财富 · 后复权月 K";
const positive = v => Number.isFinite(v) && v > 0;
const validDate = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const weekday = date => ![0, 6].includes(new Date(date).getUTCDay());
const iso = date => new Date(date).toISOString().slice(0, 10);
const local = (date, time) => Date.parse(date + "T" + time + ":00+08:00");
const nextMonth = date => iso(Date.UTC(+date.slice(0, 4), +date.slice(5, 7), 1));
const id = ({ date, h }) => date + "-" + h;
const complete = (bar, date) => bar?.date === date && positive(bar.close) && positive(bar.volume);

function inWindow({ date, ref, h }, stamp) {
  if (!periods.includes(h) || !validDate(date) || !weekday(date) || !validDate(ref) || ref <= date) return false;
  const daily = typeof h === "number";
  if (daily ? !weekday(ref) : ref !== nextMonth(date) || (h === "year" && !ref.endsWith("-01-01"))) return false;
  // Without a published holiday calendar, use the first weekday as the
  // conservative deadline. A weekend is never a new exchange session.
  let deadline = daily ? Date.parse(date) + 86400000 : Date.parse(ref);
  while (!weekday(deadline)) deadline += 86400000;
  const start = daily ? local(date, "17:15") : local(ref, "00:00");
  return stamp >= start && stamp < local(iso(deadline), "09:00");
}

function valid(record, expectedVersion) {
  if (record?.version !== "A1" || record.chartVersion !== expectedVersion) return false;
  const { h, signals, recordedAt } = record;
  if (!inWindow(record, Date.parse(recordedAt)) ||
      !Array.isArray(signals) || !signals.length || (typeof h === "number" && signals.length !== stocks.size)) return false;
  const seen = new Set();
  for (const row of signals) {
    if (!stocks.has(row?.symbol) || seen.has(row.symbol) || typeof row.source !== "string" || !row.source.trim() ||
        !Array.isArray(row.scores) || row.scores.length !== models.length ||
        models.some(i => !(Number.isFinite(row.scores[i]) && row.scores[i] >= 0 && row.scores[i] <= 1))) return false;
    seen.add(row.symbol);
  }
  return true;
}

function capture(dir, report, days, months, now) {
  for (const result of report.results) {
    const { h, date, ref } = result;
    if (!inWindow(result, now.getTime()) || date !== report.asOf || days.sh000300?.asOf !== date ||
        !complete(days.sh000300.bars.at(-1), date)) continue;
    const file = join(dir, id(result) + ".json");
    if (existsSync(file)) continue;
    const daily = typeof h === "number";
    if (!daily && !complete(months.sh000300?.at(-1), date)) continue;
    if (daily && result.signals.length !== stocks.size) continue;
    const signals = result.signals.map(({ symbol, scores }) => {
      const series = days[symbol];
      if (daily && (series?.stale || series?.asOf !== date || !complete(series.bars.at(-1), date))) return null;
      if (!daily && !complete(months[symbol]?.at(-1), date)) return null;
      return { symbol, scores, source: daily ? series.source : monthlySource };
    });
    const record = { date, ref, h, version: report.version, chartVersion: report.chartVersion,
      recordedAt: now.toISOString(), signals };
    if (!valid(record, chartVersion)) throw Error("预测记录不完整 " + id(record));
    // Exclusive create protects the first complete ranking against overlapping CLI runs.
    try {
      writeFileSync(file, JSON.stringify(record), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

function datesDue({ date, ref, h }, days, months, now) {
  if (typeof h === "number") {
    const index = days.sh000300?.bars ?? [];
    const at = index.findIndex(b => b.date === date);
    if (at < 0 || !index[at + h]) return null;
    // The live index, not a guessed reference date, determines maturity.
    const sequence = index.slice(at, at + h + 1);
    for (const [i, bar] of sequence.entries()) {
      if (!validDate(bar.date) || !weekday(bar.date) || !complete(bar, bar.date) ||
          (i && sequence[i - 1].date >= bar.date) || now < local(bar.date, "17:15")) return null;
    }
    return sequence.map(b => b.date);
  }
  const due = h === "year" ? ref.slice(0, 4) + "-12" : ref.slice(0, 7);
  const end = months.sh000300?.find(b => b.date.slice(0, 7) === due);
  if (!validDate(end?.date) || !weekday(end.date) || !complete(end, end.date) ||
      now < local(nextMonth(end.date), "00:00")) return null;
  return [date, end.date];
}

function outcomes(dir, record) {
  const file = join(dir, id(record) + ".outcomes.json");
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const issued = new Set(record.signals.map(r => r.symbol));
  for (const [symbol, value] of Object.entries(saved)) {
    if (!issued.has(symbol) || !validDate(value?.date) || value.date <= record.date ||
        !Number.isFinite(value.actualReturn) || value.actualReturn <= -1 || !value.source ||
        !(Date.parse(value.confirmedAt) >= local(value.date, "17:15"))) throw Error("结算记录异常 " + id(record));
  }
  return { saved, issued, file };
}

function settle(dir, record, days, months, now) {
  const { saved, issued, file } = outcomes(dir, record);
  if (Object.keys(saved).length === issued.size) return saved;
  const dates = datesDue(record, days, months, now);
  if (!dates) return saved;
  const daily = typeof record.h === "number";
  let changed = false;
  for (const symbol of issued) {
    if (saved[symbol]) continue;
    const series = daily ? days[symbol]?.bars : months[symbol];
    const source = daily ? days[symbol]?.source : monthlySource;
    const start = series?.findIndex(b => b.date === record.date);
    if (!series || start < 0 || !source || (daily && days[symbol].stale)) continue;
    const end = dates.at(-1);
    if (daily && !dates.every((d, i) => complete(series[start + i], d))) continue;
    const target = daily ? series[start + record.h] : series.find(b => b.date === end);
    if (!complete(series[start], record.date) || !complete(target, end)) continue;
    // Recalculate both endpoints from a single fresh adjustment basis.
    saved[symbol] = { date: end, actualReturn: target.close / series[start].close - 1,
      source, confirmedAt: now.toISOString() };
    changed = true;
  }
  if (changed) {
    const tmp = file + "." + randomUUID() + ".tmp";
    writeFileSync(tmp, JSON.stringify(saved), { flag: "wx", mode: 0o600 });
    renameSync(tmp, file);
  }
  return saved;
}

function summarize({ h, date, ref, recordedAt, signals }, outcomes) {
  const resolved = signals.filter(s => outcomes[s.symbol]);
  const up = s => outcomes[s.symbol].actualReturn > 0;
  const accuracy = models.map(i => resolved.length ?
    resolved.filter(s => (s.scores[i] >= 0.5) === up(s)).length / resolved.length : null);
  const ranks = models.map(i => signals.slice().sort((a, b) =>
    b.scores[i] - a.scores[i] || a.symbol.localeCompare(b.symbol)));
  const top = k => ranks.map(ranked => {
    // Select the original top K first. A suspended constituent leaves a gap.
    const known = ranked.slice(0, k).filter(s => outcomes[s.symbol]);
    return ranked.length >= k && known.length ? known.filter(up).length / known.length : null;
  });
  return { h, date, ref, recordedAt, count: signals.length, resolved: resolved.length,
    accuracy, top10: top(10), top20: top(20) };
}

function summaries(dir, expectedVersion, results) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(f => f.name.endsWith(".json") && !f.name.endsWith(".outcomes.json"))
    .map(f => {
      if (!f.isFile()) throw Error("存档路径异常");
      const record = JSON.parse(readFileSync(join(dir, f.name), "utf8"));
      if (!valid(record, expectedVersion) || f.name !== id(record) + ".json") throw Error("首发预测存档异常 " + f.name);
      return summarize(record, results(record));
    })
    .sort((a, b) => b.date.localeCompare(a.date) || periods.indexOf(a.h) - periods.indexOf(b.h));
}

// Legacy review is read-only, even if today's prices could settle a pending
// entry. Keep its historical records out of the active model's scorecard.
export function legacyJournal(root) {
  const dir = join(root, "journal");
  return existsSync(dir) ? summaries(dir, undefined, record => outcomes(dir, record).saved) : [];
}

export function journal(root, report, days, months, now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw Error("复盘时钟无效");
  if (report.chartVersion !== chartVersion) throw Error("排盘模型版本异常");
  const dir = join(chartRoot(root), "contest-layered-journal");
  mkdirSync(dir, { recursive: true });
  capture(dir, report, days, months, now);
  return summaries(dir, chartVersion, record => settle(dir, record, days, months, now));
}
