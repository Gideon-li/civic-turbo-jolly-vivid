import { hasLocalArchive } from "./forecast-archive.server.ts";
import { loadHistory } from "./history.server.ts";
import { loadPrediction, benchmark } from "./prediction.server.ts";
import { STUDY_VERSION, studyMarket, type Input } from "./market-study.ts";
import { readExperiments, saveExperiments } from "./market-log.server.ts";
import { treePredict } from "./tree-predict.server.ts";
import { UNIVERSE } from "./universe.ts";

const mainland = UNIVERSE.filter(s => s.board !== "港股");

async function analyze() {
  const main = await loadHistory("sh000300").catch(() => null);
  const local = hasLocalArchive();
  const stocks: (Input & {source: string})[] = [];
  const queue = mainland.values();
  async function worker() {
    for (const stock of queue) {
      const { symbol, industry, board } = stock;
      try {
        const prediction = await loadPrediction(symbol);
        const { bars, source, fetchedAt } = await loadHistory(symbol);
        if (prediction.stale || prediction.fetchedAt !== fetchedAt || prediction.source !== source) continue;
        if (prediction.marketSymbol !== benchmark[board]) continue;
        stocks.push({symbol, industry, bars, source, report: prediction.report});
      } catch { /* A failed security is absent, never classified as a decline. */ }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  stocks.sort((a,b) => a.symbol.localeCompare(b.symbol));
  const asOf = main && !main.stale ? main.asOf : null;
  const sameDate = stocks.filter(s => s.report.asOf === asOf);
  const { current, signals } = studyMarket(asOf ? main!.bars : [], sameDate, mainland.length);
  const forecasts = signals.map(({x,...s}) => {
    const trees = treePredict(s.h, s.date, x);
    return { ...s, light: trees?.light ?? null, boost: trees?.boost ?? null };
  });
  const now = new Date();
  const errors: string[] = [];
  if (local) {
    for (const { symbol, bars, source } of stocks) {
      const additions = forecasts.filter(s => s.symbol === symbol).map(s => ({
        symbol, source, version: STUDY_VERSION, horizon: s.h, asOf: s.date, recordedAt: now.toISOString(),
        baseline: s.p, upProbability: s.context, expectedReturn: null, selected: s.selected,
        light: s.light, boost: s.boost, peer: s.peer, regime: s.regime,
      }));
      try { saveExperiments(symbol, additions, bars, source, now); }
      catch { errors.push(symbol); }
    }
  }
  return { local, asOf, current, forecasts, errors, total: mainland.length, computed: now.toISOString() };
}

type View = Awaited<ReturnType<typeof analyze>>;
const scope = globalThis as typeof globalThis & { marketViewCache?: {
  expires: number; value: Promise<View>; local: boolean;
} };

export async function loadMarketView() {
  const cached = scope.marketViewCache;
  const local = hasLocalArchive();
  if (cached && cached.local === local && cached.expires > Date.now()) return cached.value;
  const entry = {local, expires: Date.now()+300_000, value: analyze()};
  scope.marketViewCache = entry;
  try {
    const data = await entry.value;
    if (!data.current || data.errors.length || data.current.count < mainland.length) entry.expires = Date.now()+60_000;
    return data;
  } catch (error) {
    entry.expires = 0;
    throw error;
  }
}

export async function marketJournal() {
  await loadMarketView().catch(() => null);
  return { local: hasLocalArchive(), rows: readExperiments() };
}
