import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CALIBRATION_UNIVERSE } from "./calibration-universe.ts";
import { hasLocalArchive } from "./forecast-archive.server.ts";
import { reconcile, type ForecastEntry } from "./forecast-log.ts";
import { marketClock } from "./history-data.ts";
import type { Bar } from "./types.ts";

export interface CalibrationEntry extends ForecastEntry {
  /** Raw probability paired with the calibrated upProbability on this exact issue date. */
  baseline: number;
  selected: boolean;
  added: boolean;
}

const members = new Map(CALIBRATION_UNIVERSE.map(s => [s.symbol, s.added]));
const directory = () => join(process.cwd(), ".local", "calibrated");
const file = (symbol: string) => join(directory(), symbol + ".json");
const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const probability = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
const validDay = (v: string) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const timestamp = (v: string) => typeof v === "string" && validDay(v.slice(0, 10))
  && /^.{10}T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(v)
  && Number.isFinite(Date.parse(v));

function valid(row: CalibrationEntry, symbol: string) {
  if (row?.symbol !== symbol || !text(row.version) || !text(row.source) || ![1, 3, 5].includes(row.horizon)
    || !validDay(row.asOf) || !timestamp(row.recordedAt)
    || Date.parse(row.recordedAt) < Date.parse(row.asOf + "T17:15:00+08:00")
    || !probability(row.upProbability) || !probability(row.baseline)
    || typeof row.selected !== "boolean" || typeof row.added !== "boolean"
    || (row.expectedReturn !== null && !Number.isFinite(row.expectedReturn))) return false;
  const o = row.outcome;
  return o === undefined || (o != null && validDay(o.date) && o.date > row.asOf
    && Number.isFinite(o.actualReturn) && typeof o.late === "boolean" && text(o.source)
    && timestamp(o.confirmedAt) && Date.parse(o.confirmedAt) >= Date.parse(row.recordedAt)
    && Date.parse(o.confirmedAt) >= Date.parse(o.date + "T17:15:00+08:00"));
}

function existing(symbol: string): CalibrationEntry[] {
  if (!members.has(symbol)) throw Error("股票不在校准实验名单内。");
  const path = file(symbol);
  if (!existsSync(path)) return [];
  const rows: CalibrationEntry[] = JSON.parse(readFileSync(path, "utf8"));
  const keys = new Set<string>();
  if (!Array.isArray(rows) || rows.some(r => {
    if (!valid(r, symbol)) return true;
    const key = [r.asOf, r.horizon, r.version].join("/");
    if (keys.has(key)) return true;
    keys.add(key);
    return false;
  })) throw Error("概率校准存档异常，已保留原始文件。");
  return rows;
}

export function readCalibrated(): CalibrationEntry[] {
  return hasLocalArchive() ? [...members.keys()].flatMap(existing) : [];
}

/** An empty additions list still settles outstanding forecasts on completed stock sessions. */
export function saveCalibrated(symbol: string, rows: CalibrationEntry[], bars: Bar[], source: string, now: Date) {
  if (!hasLocalArchive()) return;
  const previous = existing(symbol);
  if (!Number.isFinite(now.getTime()) || !text(source) || rows.some(r => !valid(r, symbol)
    || r.added !== members.get(symbol) || r.outcome !== undefined || Date.parse(r.recordedAt) > now.getTime())) {
    throw Error("校准实验预测记录无效。");
  }
  const clock = marketClock(now);
  const completed: Bar[] = [];
  for (const bar of bars) {
    // Dropping a malformed date would silently move every later horizon forward.
    if (!validDay(bar?.date)) throw Error("用于校准复盘的日线日期异常。");
    if (bar.volume === 0 || bar.date > clock.date || (bar.date === clock.date && clock.minutes < 17 * 60 + 15)) continue;
    if (!Number.isFinite(bar.close) || bar.close <= 0 || !Number.isFinite(bar.volume) || bar.volume <= 0
      || (completed.length && bar.date <= completed[completed.length - 1].date)) {
      throw Error("用于校准复盘的日线数据异常。");
    }
    completed.push(bar);
  }
  const next = reconcile(previous, rows, completed, source, now);
  if (next.length === previous.length && next.every((row, i) => row === previous[i])) return;
  if (next.some(r => !valid(r, symbol))) throw Error("校准到期核对异常，已保留原始文件。");
  mkdirSync(directory(), { recursive: true });
  const path = file(symbol);
  const temp = path + "." + randomUUID() + ".tmp";
  writeFileSync(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
  renameSync(temp, path);
}
