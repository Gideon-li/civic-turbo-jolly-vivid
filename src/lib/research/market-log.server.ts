import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { hasLocalArchive } from "./forecast-archive.server.ts";
import { reconcile } from "./forecast-log.ts";
import type { Experiment } from "./market-log.ts";
import { UNIVERSE } from "./universe.ts";
import type { Bar } from "./types.ts";

const allowed = new Set(UNIVERSE.filter(s => s.board !== "港股").map(s => s.symbol));
const folder = () => join(process.cwd(), ".local", "market-model");
const file = (symbol: string) => join(folder(), symbol + ".json");
function probability(n: unknown) { return typeof n === "number" && n >= 0 && n <= 1; }

function existing(symbol: string): Experiment[] {
  if (!allowed.has(symbol)) throw Error("未知股票");
  if (!existsSync(file(symbol))) return [];
  const entries = JSON.parse(readFileSync(file(symbol),"utf8"));
  if (!Array.isArray(entries) || entries.some(r => r?.symbol !== symbol || !r.version ||
    ![1,3,5].includes(r.horizon) || !Number.isFinite(Date.parse(r.asOf)) || !Number.isFinite(Date.parse(r.recordedAt)) ||
    !probability(r.upProbability) || !probability(r.baseline) || typeof r.selected !== "boolean" ||
    [r.light,r.boost].some(p => p !== null && !probability(p)) ||
    (r.outcome !== undefined && (typeof r.outcome?.late !== "boolean" || !Number.isFinite(r.outcome?.actualReturn))))) {
    throw Error("市场模型存档异常，原始数据已保留。");
  }
  return entries;
}

export function readExperiments() {
  return hasLocalArchive() ? [...allowed].flatMap(existing) : [];
}

export function saveExperiments(symbol: string, rows: Experiment[], bars: Bar[], source: string, now: Date) {
  if (!hasLocalArchive()) return;
  if (rows.some(r => r.symbol !== symbol)) throw Error("存档股票不一致");
  const old = existing(symbol);
  const next = reconcile(old, rows, bars, source, now);
  if (next.length === old.length && next.every((row,i) => row === old[i])) return;
  mkdirSync(folder(), {recursive:true});
  const temp = file(symbol)+"."+randomUUID()+".tmp";
  writeFileSync(temp, JSON.stringify(next), {flag:"wx", mode:0o600});
  renameSync(temp,file(symbol));
}
