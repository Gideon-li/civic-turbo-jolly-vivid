import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CALIBRATION_UNIVERSE } from "./calibration-universe.ts";
import { hasLocalArchive } from "./forecast-archive.server.ts";
import { reconcile, type ForecastEntry } from "./forecast-log.ts";
import { marketClock } from "./history-data.ts";
import { timingSession, validTimingIntel, type TimingIntel } from "./timing-intel.ts";
import type { Bar } from "./types.ts";

export type TimingCall = ForecastEntry & {
  market: boolean;
  sector: boolean;
  flow: boolean | null;
  alert: boolean | null;
};
export type TimingDay = {
  asOf: string;
  recordedAt: string;
  version: string;
  intel: TimingIntel;
  calls: TimingCall[];
};

type Series = { bars: Bar[]; source: string };
const stocks = new Set(CALIBRATION_UNIVERSE.map(s => s.symbol));
const directory = () => join(process.cwd(), ".local", "timing");
const text = (v: unknown) => typeof v === "string" && !!v.trim();
const close = (date: string) => Date.parse(date + "T17:15:00+08:00");
const validStamp = (v: string) => typeof v === "string" && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;

function valid(day: TimingDay, date: string) {
  if (!day || day.asOf !== date || !timingSession(date) || !validStamp(day.recordedAt) ||
      marketClock(new Date(day.recordedAt)).date !== date || Date.parse(day.recordedAt) < close(date) ||
      !text(day.version) || !validTimingIntel(day.intel,date,Date.parse(day.recordedAt)) ||
      !Array.isArray(day.calls) || !day.calls.length) return false;
  const seen = new Set<string>();
  for (const row of day.calls) {
    if (!row || !stocks.has(row.symbol) || ![1,3,5].includes(row.horizon) || row.version !== day.version ||
        row.asOf !== date || row.recordedAt !== day.recordedAt || !text(row.source) ||
        !Number.isFinite(row.upProbability) || row.upProbability < 0 || row.upProbability > 1 ||
        (row.expectedReturn !== null && !Number.isFinite(row.expectedReturn)) ||
        typeof row.market !== "boolean" || typeof row.sector !== "boolean" ||
        ![row.flow,row.alert].every(flag => flag === null || typeof flag === "boolean")) return false;
    const id = row.symbol + "/" + row.horizon;
    if (seen.has(id)) return false;
    seen.add(id);
    const o = row.outcome;
    if (o !== undefined && (!o || !timingSession(o.date) || o.date <= date || !validStamp(o.confirmedAt) ||
        Date.parse(o.confirmedAt) < close(o.date) || !text(o.source) || typeof o.late !== "boolean" ||
        !Number.isFinite(o.actualReturn) || o.actualReturn < -1)) return false;
  }
  return true;
}

function write(day: TimingDay) {
  if (!valid(day,day.asOf)) throw Error("择时记录异常，已保留原始文件。");
  mkdirSync(directory(), { recursive: true });
  const path = join(directory(),day.asOf + ".json");
  const tmp = path + "." + randomUUID() + ".tmp";
  writeFileSync(tmp,JSON.stringify(day),{flag:"wx",mode:0o600});
  renameSync(tmp,path);
}

export function readTiming(): TimingDay[] {
  if (!hasLocalArchive() || !existsSync(directory())) return [];
  return readdirSync(directory(),{withFileTypes:true}).filter(f => f.name.endsWith(".json"))
    .map(f => {
      const date = f.name.slice(0,-5);
      if (!f.isFile() || !timingSession(date)) throw Error("择时存档日期异常。");
      const day: TimingDay = JSON.parse(readFileSync(join(directory(),f.name),"utf8"));
      if (!valid(day,date)) throw Error("择时存档异常，已保留原始文件。");
      return day;
    }).sort((a,b) => b.asOf.localeCompare(a.asOf));
}

function completed({bars,source}: Series, asOf: string, closed: boolean) {
  if (!text(source)) throw Error("择时复盘缺少行情来源。");
  const result: Bar[] = [];
  for (const bar of bars) {
    if (!timingSession(bar?.date)) throw Error("择时复盘日线日期无效。");
    if (bar.date > asOf || (bar.date === asOf && !closed) || bar.volume === 0) continue;
    if (!Number.isFinite(bar.volume) || bar.volume < 0 || !Number.isFinite(bar.close) || bar.close <= 0 ||
        (result.length && result[result.length-1].date >= bar.date)) throw Error("择时复盘日线异常。");
    result.push(bar);
  }
  return result;
}

/** Local single-process capture. Keep the entire first cross-section intact,
 * even if later refreshes return more stocks or different risk indicators. */
export function updateTiming(day: TimingDay | null, histories: Map<string, Series>, now: Date): void {
  if (!hasLocalArchive()) return;
  if (!Number.isFinite(now.getTime())) throw Error("择时复盘时间无效。");
  const {date,minutes} = marketClock(now);
  const closed = minutes >= 17 * 60 + 15;
  const prior = readTiming();
  const bars = new Map<string,Bar[]>();
  for (const [symbol,series] of histories) {
    if (stocks.has(symbol)) bars.set(symbol,completed(series,date,closed));
  }
  if (day && !timingSession(day.asOf)) throw Error("择时预测日无效。");
  if (day && day.asOf === date && closed && !prior.some(d => d.asOf === date)) {
    if (!valid(day,date) || Date.parse(day.recordedAt) > now.getTime() ||
        day.calls.some(r => r.outcome !== undefined || bars.get(r.symbol)?.at(-1)?.date !== date)) {
      throw Error("择时预测与当日完整行情不一致。");
    }
    write(day);
  }
  for (const saved of prior) {
    const pending = new Map<string,TimingCall[]>();
    for (const row of saved.calls) {
      if (row.outcome || !bars.has(row.symbol)) continue;
      if (!pending.has(row.symbol)) pending.set(row.symbol,[]);
      pending.get(row.symbol)!.push(row);
    }
    const settled = new Map<TimingCall,TimingCall>();
    for (const [symbol,rows] of pending) {
      const next = reconcile(rows,[],bars.get(symbol)!,histories.get(symbol)!.source,now);
      next.forEach((r,i) => { if (r.outcome) settled.set(rows[i],r); });
    }
    if (settled.size) write({ ...saved, calls:saved.calls.map(r => settled.get(r) ?? r) });
  }
}
