import { activeEvents, buildForecastPair, buildAdaptiveForecast, type ForecastReport } from "./forecast.ts";
import { loadAnnouncementEvents } from "./announcement-events.ts";
import { hasLocalArchive, updateArchive } from "./forecast-archive.server.ts";
import type { ForecastEntry } from "./forecast-log.ts";
import { loadHistory } from "./history.server.ts";
import { marketClock } from "./history-data.ts";
import { UNIVERSE } from "./universe.ts";
import type { Board } from "./types.ts";

export const benchmark: Record<Board, string | null> = {
  沪市: "sh000300", 深市主板: "sh000300", 创业板: "sz399006", 科创板: "sh000688", 港股: null,
};
const pool = new Map(UNIVERSE.map((s) => [s.symbol, s]));

function comparison(report: ForecastReport) {
  return report.horizons.map((h) => ({
    horizon: h.horizon, upProbability: h.upProbability,
    accuracy: h.metrics.directionAccuracy, brier: h.metrics.brierScore,
  }));
}

async function predict(symbol: string) {
  const stock = pool.get(symbol);
  if (!stock) throw new Error("请选择研究名单内的股票。");
  const index = benchmark[stock.board];
  const [history, market, disclosures] = await Promise.all([
    loadHistory(symbol), index ? loadHistory(index).catch(() => null) : null, loadAnnouncementEvents(symbol),
  ]);
  const { bars, source, fetchedAt, asOf, stale } = history;
  const warnings = [...history.warnings];
  const indexBars = market && !market.stale && market.bars.some((b) => b.date === asOf) ? market.bars : [];
  const marketSymbol = index && indexBars.length ? index : null;
  if (index && !marketSymbol) warnings.push("基准指数未能对齐，本次方向预测只用个股行情。");
  const { baseline, adaptive: report } = buildForecastPair(bars, indexBars);
  // This variant is tracked separately. A title is not assigned a bullish/bearish return.
  const events = disclosures.events.filter((event) => event.date <= asOf);
  const candidate = events.length ? buildAdaptiveForecast(bars, indexBars, events) : null;
  const observed = activeEvents(events, asOf);
  const now = new Date();
  const additions: ForecastEntry[] = [];
  for (const [i, h] of report.horizons.entries()) {
    if (stale || h.status !== "ready" || !h.basePrice || h.upProbability == null || !h.asOf) continue;
    additions.push({
      symbol, source, asOf: h.asOf, recordedAt: now.toISOString(), horizon: h.horizon, version: report.version,
      upProbability: h.upProbability, expectedReturn: h.expectedReturn, basePrice: h.basePrice,
      baseline: baseline.horizons[i].upProbability ?? undefined,
      withEvents: candidate?.horizons[i].upProbability ?? undefined, mix: h.directionMix,
      eventCount: candidate ? observed.length : undefined, benchmark: marketSymbol ?? undefined,
    });
  }
  let archived = false;
  try {
    archived = updateArchive(symbol, additions, bars, source, now);
  } catch {
    warnings.push("本次存档失败，请检查本机文件。预测结果仍可查看。");
  }
  return {
    report, source, fetchedAt, asOf, stale, warnings, archived, marketSymbol,
    comparison: comparison(baseline), experimental: candidate ? comparison(candidate) : null,
    eventStart: events[0]?.date ?? null, eventCount: events.length, observed,
  };
}

type Prediction = Awaited<ReturnType<typeof predict>>;
// Nitro bundles the startup plugin separately from the SSR handlers. Share
// requests, limits and scan progress even when both bundles load this module.
interface PredictionRuntime {
  pending: Map<string, Promise<Prediction>>;
  cache: Map<string, Prediction>;
  waiting: (() => void)[];
  active: number;
  capturing?: Promise<number>;
}
const scope = globalThis as typeof globalThis & { stockForecastRuntime?: PredictionRuntime };
const runtime: PredictionRuntime = scope.stockForecastRuntime ??= {
  pending: new Map(), cache: new Map(), waiting: [], active: 0,
};
const { pending, cache, waiting } = runtime;

// Lists, stock details and automatic close capture use the same calculations.
export async function loadPrediction(symbol: string) {
  const cached = cache.get(symbol);
  if (cached && Date.parse(cached.fetchedAt) + 300_000 > Date.now()) return cached;
  const existing = pending.get(symbol);
  if (existing) return existing;
  const job = (async () => {
    if (runtime.active >= 3) await new Promise<void>((resolve) => waiting.push(resolve));
    else runtime.active++;
    try {
      const result = await predict(symbol);
      cache.set(symbol, result);
      return result;
    } finally {
      const next = waiting.shift();
      if (next) next(); else runtime.active--;
    }
  })();
  pending.set(symbol, job);
  try { return await job; } finally { pending.delete(symbol); }
}

export function isCapturing() { return Boolean(runtime.capturing); }

export function captureUniverse() {
  if (!hasLocalArchive()) return Promise.resolve(0);
  if (!runtime.capturing) {
    const queue = UNIVERSE.values();
    const worker = async () => {
      let saved = 0;
      for (const { symbol } of queue) {
        try {
          if ((await loadPrediction(symbol)).archived) saved++;
        } catch { /* One unavailable stock must not stop the other records. */ }
      }
      return saved;
    };
    runtime.capturing = Promise.all([worker(), worker(), worker()]).then((counts) => counts.reduce((a,b) => a+b, 0))
      .finally(() => { runtime.capturing = undefined; });
  }
  return runtime.capturing;
}

export function startCloseCapture(after?: () => Promise<void>) {
  if (!hasLocalArchive()) return;
  let last = "";
  function tick() {
    const { date, minutes } = marketClock();
    const slot = minutes >= 17 * 60 + 30 ? "close" : "start";
    if (last && (slot === "start" || last === date + slot || [0,6].includes(new Date(date).getUTCDay()))) return;
    last = date + slot;
    void captureUniverse().then(async (n) => {
      console.log("[forecast] 本次完成存档检查 " + n + " / " + pool.size);
      await after?.();
    }).catch(() => console.warn("[forecast] 部分存档未完成，请在复盘页复核。"));
  }
  tick();
  setInterval(tick, 60_000).unref();
}
