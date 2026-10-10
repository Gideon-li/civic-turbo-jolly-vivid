import { createServerFn } from "@tanstack/react-start";
import { buildForecast } from "./forecast";
import { loadHistory } from "./history.server";
import { UNIVERSE } from "./universe";
import { parseForecastRankingRequest, summarizeForecast } from "./forecast-ranking";
import type { ForecastRankingResult, ForecastRankingSuccess } from "./forecast-ranking";

const allowedSymbols = UNIVERSE.map((entry) => entry.symbol);
const cache = new Map<string, { expires: number; value: ForecastRankingSuccess }>();
const pending = new Map<string, Promise<ForecastRankingResult>>();
const waiting: (() => void)[] = [];
let active = 0;

// Shared across concurrent batches on this server instance, not three per batch.
async function withProviderSlot<T>(action: () => Promise<T>): Promise<T> {
  await new Promise<void>((resolve) => {
    if (active < 3) { active += 1; resolve(); } else waiting.push(resolve);
  });
  try { return await action(); } finally {
    const next = waiting.shift();
    if (next) next(); else active -= 1;
  }
}

async function loadSummary(symbol: string): Promise<ForecastRankingResult> {
  const cached = cache.get(symbol);
  if (cached && cached.expires > Date.now()) return cached.value;
  const existing = pending.get(symbol);
  if (existing) return existing;
  const request = withProviderSlot(async (): Promise<ForecastRankingResult> => {
    try {
      const history = await loadHistory(symbol);
      const value = summarizeForecast(symbol, buildForecast(history.bars), history);
      if (cache.size >= allowedSymbols.length) cache.delete(cache.keys().next().value!);
      cache.set(symbol, { value, expires: Date.parse(value.fetchedAt) + 5 * 60_000 });
      return value;
    } catch (error) {
      return { ok: false, symbol, error: error instanceof Error ? error.message : "历史数据暂不可用，请重试。" };
    }
  });
  pending.set(symbol, request);
  try { return await request; } finally { pending.delete(symbol); }
}

export const fetchForecastRanking = createServerFn({ method: "POST" })
  .validator((input: unknown) => parseForecastRankingRequest(input, allowedSymbols))
  .handler(async ({ data }): Promise<{ results: ForecastRankingResult[] }> => ({
    results: await Promise.all(data.symbols.map(loadSummary)),
  }));
