import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { UNIVERSE } from "./universe.ts";
import { reconcile, type ForecastEntry } from "./forecast-log.ts";
import type { Bar } from "./types.ts";

// Only the managed, single-process loopback server has this flag. A shared
// deployment must never expose one visitor's journal to another visitor.
export function hasLocalArchive() {
  return Boolean(process.env.LOCAL_SERVER_TOKEN && process.env.NITRO_HOST === "127.0.0.1");
}

const allowed = new Set(UNIVERSE.map((s) => s.symbol));
function storage() {
  return join(process.cwd(), ".local", "forecasts");
}

function loadArray(file: string, symbol?: string): ForecastEntry[] {
  if (!existsSync(file)) return [];
  const rows = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(rows) || rows.some((r) => !allowed.has(r?.symbol) || (symbol && r.symbol !== symbol) ||
    [r.baseline, r.withEvents].some((p) => p !== undefined && (!Number.isFinite(p) || p < 0 || p > 1)) ||
    (r.outcome !== undefined && (!Number.isFinite(r.outcome?.actualReturn) || typeof r.outcome?.late !== "boolean" || !Number.isFinite(Date.parse(r.outcome?.date)))) ||
    ![1, 3, 5].includes(r.horizon) || !Number.isFinite(r.upProbability) || r.upProbability < 0 || r.upProbability > 1 ||
    !Number.isFinite(Date.parse(r.recordedAt)) || !Number.isFinite(Date.parse(r.asOf)) || !r.version)) {
    throw new Error("预测存档格式异常，已保留原件。");
  }
  return rows;
}

function fileFor(symbol: string) {
  if (!allowed.has(symbol)) throw new Error("股票不在研究范围内。");
  return join(storage(), symbol + ".json");
}

export function readArchive() {
  if (!hasLocalArchive()) return [];
  return UNIVERSE.flatMap((s) => loadArray(fileFor(s.symbol), s.symbol));
}

export function updateArchive(symbol: string, additions: ForecastEntry[], bars: Bar[], source: string, now = new Date()) {
  if (!hasLocalArchive()) return false;
  const file = fileFor(symbol);
  // Keep the read/merge/rename synchronous within the managed process. A
  // refresh may resolve pending rows, but never rewrite a signal or outcome.
  if (additions.some((row) => row.symbol !== symbol)) throw new Error("股票与存档不一致。");
  const previous = loadArray(file, symbol);
  const legacy = loadArray(join(process.cwd(), ".local", "forecast-legacy.json"))
    .filter((row) => row.symbol === symbol).map((row) => ({ ...row, legacy: true }));
  const next = reconcile(previous, [...legacy, ...additions], bars, source, now);
  if (next.length === 0) return false;
  if (next.length !== previous.length || next.some((row, i) => row !== previous[i])) {
    mkdirSync(storage(), { recursive: true });
    const temp = file + "." + randomUUID() + ".tmp";
    writeFileSync(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  }
  return additions.length > 0;
}
