import { CALIBRATION_UNIVERSE as stocks } from "./calibration-universe.ts";
import { readCalibrated, saveCalibrated, type CalibrationEntry } from "./calibration-log.server.ts";
import { buildAdaptiveForecast, type ForecastReport } from "./forecast.ts";
import { scorePredictions } from "./forecast-log.ts";
import { hasLocalArchive } from "./forecast-archive.server.ts";
import { loadHistory } from "./history.server.ts";
import { closeWindow } from "./history-data.ts";
import { benchmark } from "./prediction.server.ts";
import { calibrate, calibratedProbability, observations, selectedSignal, CALIBRATION_VERSION } from "./probability-calibration.ts";

export type CalibrationRankRow = {
  symbol: string; raw: number; calibrated: number; selected: boolean;
  accuracy: number | null; precision: number | null; n: number; bullish: number;
};
type History = Awaited<ReturnType<typeof loadHistory>>;
type Input = { symbol: string; added: boolean; report: ForecastReport };
const originalCount = stocks.filter(s => !s.added).length;

export function rankCalibration(inputs: Input[], asOf: string) {
  const aligned = inputs.filter(s => s.report.asOf === asOf && s.report.horizons.length === 3 &&
    s.report.horizons.every(p => p.status === "ready" && p.upProbability !== null && p.asOf === asOf));
  const originals = aligned.filter(s => !s.added).length;
  const ready = originals >= 0.8 * originalCount;
  const horizons = ([1,3,5] as const).map(h => {
    const labels = ready ? aligned.flatMap(s => observations(s.symbol, s.added, s.report, h)) : [];
    const {history, fit} = calibrate(labels, asOf);
    const byStock = new Map<string, typeof history>();
    for (const entry of history) {
      if (!byStock.has(entry.symbol)) byStock.set(entry.symbol, []);
      byStock.get(entry.symbol)!.push(entry);
    }
    const rows: CalibrationRankRow[] = !fit ? [] : aligned.map(({ symbol, report }) => {
      const raw = report.horizons.find(p => p.horizon === h)!.upProbability!;
      const calibrated = calibratedProbability(raw,fit);
      const tail = (byStock.get(symbol) ?? []).slice(-60);
      const scores = scorePredictions(tail.map(r => ({ probability: r.calibrated, actualReturn: Number(r.up) })));
      return { symbol, raw, calibrated, selected: selectedSignal(raw,calibrated),
        n: scores.count, accuracy: scores.accuracy, bullish: scores.bullish, precision: scores.precision };
    });
    return { h, rows, samples: fit?.samples ?? 0, through: fit?.through ?? null };
  });
  return { originals, count: aligned.length, horizons };
}

async function analyze(progress: () => void) {
  const indices = new Map<string, History>();
  await Promise.all([...new Set(stocks.map(s => benchmark[s.board]!))].map(async symbol => {
    const index = await loadHistory(symbol).catch(() => null);
    if (index && !index.stale) indices.set(symbol, index);
  }));
  const asOf = indices.get("sh000300")?.asOf ?? null;
  const histories = new Map<string, History>();
  const inputs: Input[] = [];
  const queue = stocks.values();
  async function worker() {
    for (const { symbol, added, board } of queue) {
      try {
        const history = await loadHistory(symbol);
        if (history.stale) continue;
        // Even if today's benchmark is delayed we can reconcile older calls.
        histories.set(symbol, history);
        const market = indices.get(benchmark[board]!);
        if (!market || market.asOf !== asOf || history.asOf !== asOf) continue;
        const report = buildAdaptiveForecast(history.bars,market.bars);
        inputs.push({ symbol, added, report });
      } catch {
        // Never substitute a price or a proxy stock for a missing series.
      } finally { progress(); }
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  inputs.sort((a,b) => a.symbol.localeCompare(b.symbol));
  const result = asOf ? rankCalibration(inputs,asOf) : { originals: 0, count: 0, horizons: [] };
  const now = new Date();
  const errors: string[] = [];
  if (hasLocalArchive()) {
    const entries = new Map<string, CalibrationEntry[]>();
    for (const {h,rows} of result.horizons) {
      for (const r of rows) {
        const {symbol} = r;
        if (!entries.has(symbol)) entries.set(symbol, []);
        entries.get(symbol)!.push({
          symbol, source: histories.get(symbol)!.source, version: CALIBRATION_VERSION, horizon: h,
          asOf: asOf!, recordedAt: now.toISOString(), baseline: r.raw, upProbability: r.calibrated,
          expectedReturn: null, added: stocks.find(s => s.symbol === symbol)!.added, selected: r.selected,
        });
      }
    }
    for (const [symbol, history] of histories) {
      try { saveCalibrated(symbol,entries.get(symbol) ?? [],history.bars,history.source,now); }
      catch { errors.push(symbol); }
    }
  }
  // Retain the exact input candles in the server cache for the timing study.
  // Only the public summary crosses the server-function boundary.
  return { view: { ...result, asOf, errors, total: stocks.length, computed: now.toISOString() },
    histories, index: indices.get("sh000300")?.bars ?? [] };
}

type View = Awaited<ReturnType<typeof analyze>>;
type Scan = {
  window: number; local: boolean; expires: number; checked: number; value: Promise<View>; done: boolean;
};
const host = globalThis as typeof globalThis & { calibrationScan?: Scan };

// The local close task and all tabs share one bounded scan, including the
// separately bundled Nitro plugin. Serverless requests await their own result.
function scan() {
  const local = hasLocalArchive();
  const cached = host.calibrationScan;
  if (cached?.local === local && cached.window === closeWindow() && cached.expires > Date.now()) return cached;
  const state: Scan = {
    window: closeWindow(), local, checked: 0, done: false, expires: Infinity,
    value: analyze(() => state.checked++),
  };
  host.calibrationScan = state;
  void state.value.then(({view:data}) => {
    state.done = true;
    state.expires = Date.now() + (data.count < stocks.length || data.errors.length ? 60_000 : 300_000);
  }, () => { state.done = true; state.expires = Date.now()+15_000; });
  return state;
}

export const calibrationInputs = () => scan().value;
export const loadCalibration = async () => (await calibrationInputs()).view;

export async function calibrationStatus() {
  const state = scan();
  const data = state.local && !state.done ? null : (await state.value).view;
  return { data, checked: state.checked, total: stocks.length };
}

export async function calibrationJournal() {
  if (!hasLocalArchive()) return { local: false, pending: false, rows: [], failed: false };
  const state = scan();
  const result = state.done ? await state.value.then(r => r.view).catch(() => null) : null;
  return { local: true, pending: !state.done, rows: readCalibrated(),
    failed: state.done && (!result?.asOf || !!result.errors.length || result.count < stocks.length) };
}
