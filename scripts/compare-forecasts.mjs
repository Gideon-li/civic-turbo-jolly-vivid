// node --experimental-strip-types scripts/compare-forecasts.mjs [--offline]
// Offline snapshots are read-only. Results are pooled by stock and forecast origin.
import { readFile } from "node:fs/promises";
import { UNIVERSE } from "../src/lib/research/universe.ts";
import { loadHistory } from "../src/lib/research/history.server.ts";
import { loadAnnouncementEvents } from "../src/lib/research/announcement-events.ts";
import { calibration } from "../src/lib/research/forecast-log.ts";
import {
  activeEvents, ADAPTIVE_FORECAST_VERSION, buildForecastPair, FORECAST_VERSION,
} from "../src/lib/research/forecast.ts";

const flags = process.argv.slice(2);
if (flags.some((flag) => flag !== "--offline")) throw new Error("Supported option: --offline");
const offline = flags.includes("--offline");
const benchmark = { 沪市: "sh000300", 深市主板: "sh000300", 创业板: "sz399006", 科创板: "sh000688", 港股: null };
const horizons = [1, 3, 5];
const failures = [];

async function snapshot(key) {
  return JSON.parse(await readFile(new URL(`../.local/wf-audit/${key}.json`, import.meta.url), "utf8"));
}

// At most one request per worker at a time, including optional announcements.
async function collect(keys, load, kind = "history") {
  const results = new Map();
  const queue = keys.values();
  async function worker() {
    for (const key of queue) {
      try {
        results.set(key, await load(key));
      } catch (error) {
        failures.push({ key, kind, reason: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return results;
}

const indices = [...new Set(Object.values(benchmark).filter(Boolean))];
const histories = await collect([...indices, ...UNIVERSE.map((s) => s.symbol)], async (symbol) => {
  const history = offline ? await snapshot(symbol) : await loadHistory(symbol);
  if (!history.bars?.length || history.asOf !== history.bars.at(-1).date || history.stale !== false) {
    throw new Error(`Missing, stale or inconsistent history (${history.asOf ?? "unknown"})`);
  }
  return history;
});

const available = UNIVERSE.filter((s) => histories.has(s.symbol));
const latestAsOf = available.map((s) => histories.get(s.symbol).asOf).sort().at(-1) ?? null;
const universe = available.filter((s) => histories.get(s.symbol).asOf === latestAsOf);
const announcements = await collect(universe.filter((s) => s.board !== "港股").map((s) => s.symbol), async (symbol) => {
  const input = offline ? await snapshot(symbol + "-events") : await loadAnnouncementEvents(symbol);
  if (!Array.isArray(input?.events)) throw new Error("Invalid event snapshot");
  return input.events.filter((event) => event.date <= latestAsOf);
}, "announcements");

function paired(symbol, horizon, bars, events, models) {
  const sets = models.map((model) => model.horizons.find((h) => h.horizon === horizon).history);
  if (!sets.every((set) => set.length === sets[0].length)) throw new Error(`${symbol} ${horizon}d lengths differ`);
  return sets[0].map((base, i) => {
    const { originDate, targetDate, originIndex, targetIndex, actualReturn, majorityUp } = base;
    const points = sets.map((set) => set[i]);
    if (originDate !== bars[originIndex].date || targetDate !== bars[targetIndex].date
        || targetIndex - originIndex !== horizon || (i > 0 && sets[0][i - 1].targetIndex > originIndex)
        || actualReturn !== bars[targetIndex].close / bars[originIndex].close - 1
        || points.some((p) => p.originDate !== originDate || p.targetDate !== targetDate
          || p.originIndex !== originIndex || p.targetIndex !== targetIndex || p.trainedThroughIndex > originIndex
          || p.actualReturn !== actualReturn || p.majorityUp !== majorityUp
          || !Number.isFinite(p.upProbability) || p.upProbability < 0 || p.upProbability > 1)) {
      throw new Error(`${symbol} ${horizon}d unpaired or invalid sample at ${originDate}`);
    }
    return {
      originDate, targetDate, up: actualReturn > 0, majorityUp,
      probabilities: points.map((p) => p.upProbability),
      activeEvent: activeEvents(events, originDate).length > 0,
    };
  });
}

const series = [];
const missingMarkets = [];
const missingAnnouncements = [];
for (const { symbol, board } of universe) {
  const { bars } = histories.get(symbol);
  const index = benchmark[board];
  const indexBars = histories.get(index)?.bars ?? [];
  const events = announcements.get(symbol) ?? [];
  if (index && indexBars.at(-1)?.date !== latestAsOf) missingMarkets.push(symbol);
  if (board !== "港股" && !events.length) missingAnnouncements.push(symbol);
  const { baseline, adaptive: withoutEvents } = buildForecastPair(bars, indexBars);
  const adaptive = events.length ? buildForecastPair(bars, indexBars, events).adaptive : withoutEvents;
  const models = [baseline, withoutEvents, adaptive];
  const rows = horizons.map((h) => paired(symbol, h, bars, events, models));
  series.push({ symbol, rows });
}

function summarize(j, count) {
  const selected = series.filter(({ rows }) => rows[j].length >= (count || 1));
  const points = selected.flatMap(({ rows }) => count ? rows[j].slice(-count) : rows[j]);
  const n = points.length;
  const mean = (fn) => n ? points.reduce((sum, p) => sum + Number(fn(p)), 0) / n : null;
  function metrics(k) {
    const predicted = points.filter((p) => p.probabilities[k] >= 0.5);
    return {
      directionAccuracy: mean((p) => (p.probabilities[k] >= 0.5) === p.up),
      brierScore: mean((p) => (p.probabilities[k] - Number(p.up)) ** 2),
      predictedUpCount: predicted.length,
      predictedUpPrecision: predicted.length ? predicted.filter((p) => p.up).length / predicted.length : null,
    };
  }
  return {
    stocks: selected.length, samples: n,
    insufficient: series.filter(({ rows }) => rows[j].length < (count || 1)).map((s) => s.symbol),
    firstOrigin: points.map((p) => p.originDate).sort()[0] ?? null,
    lastTarget: points.map((p) => p.targetDate).sort().at(-1) ?? null,
    originsWithActiveEvents: points.filter((p) => p.activeEvent).length,
    calibration: calibration(points.map((p) => ({ probability: p.probabilities[1], up: p.up }))),
    majorityAccuracy: mean((p) => p.majorityUp === p.up), alwaysUpAccuracy: mean((p) => p.up),
    baseline: metrics(0), adaptiveWithoutEvents: metrics(1), adaptiveWithEvents: metrics(2),
  };
}

const result = {
  mode: offline ? "offline" : "live",
  versions: { baseline: FORECAST_VERSION, adaptive: ADAPTIVE_FORECAST_VERSION },
  method: "Pooled historical reconstruction. Windows require the full count per stock. Fractions, up if p>=0.5, flat counted as non-up. Events optional, disclosure coverage partial. Stocks can share dates.",
  coverage: {
    requested: UNIVERSE.length, included: universe.length, latestAsOf, benchmark,
    otherDates: available.filter((s) => histories.get(s.symbol).asOf !== latestAsOf)
      .map(({ symbol }) => ({ symbol, asOf: histories.get(symbol).asOf })),
    missingMarkets, missingAnnouncements, failures: failures.sort((a, b) => a.key.localeCompare(b.key)),
    announcementCount: [...announcements.values()].reduce((sum, events) => sum + events.length, 0),
    firstEventDate: [...announcements.values()].flatMap((events) => events.map((event) => event.date)).sort()[0] ?? null,
  },
  horizons: horizons.map((days, j) => ({
    days, all: summarize(j, 0), recent60: summarize(j, 60), recent20: summarize(j, 20),
  })),
};
console.log(JSON.stringify(result, null, 2));
if (!result.horizons.some((h) => h.all.samples)) process.exitCode = 1;
