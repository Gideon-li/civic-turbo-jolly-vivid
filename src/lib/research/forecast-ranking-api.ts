import { createServerFn } from "@tanstack/react-start";
import { loadPrediction } from "./prediction.server";
import { UNIVERSE } from "./universe";
import { parseForecastRankingRequest, summarizeForecast } from "./forecast-ranking";
import type { ForecastRankingResult } from "./forecast-ranking";

const allowedSymbols = UNIVERSE.map((entry) => entry.symbol);
async function loadSummary(symbol: string): Promise<ForecastRankingResult> {
  try {
    const value = await loadPrediction(symbol);
    return { ...summarizeForecast(symbol, value.report, value), archived: value.archived };
  } catch (error) {
    return { ok: false, symbol, error: error instanceof Error ? error.message : "历史数据暂不可用，请重试。" };
  }
}

export const fetchForecastRanking = createServerFn({ method: "POST" })
  .validator((input: unknown) => parseForecastRankingRequest(input, allowedSymbols))
  .handler(async ({ data }): Promise<{ results: ForecastRankingResult[] }> => ({
    results: await Promise.all(data.symbols.map(loadSummary)),
  }));
