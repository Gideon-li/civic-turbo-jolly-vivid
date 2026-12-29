// C1 freezes the full cross section, including both control rankings. Add the
// benchmark only to the settlement batch so its return is locked exactly once.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { complete, eligible, id, listed, loadOutcomes, probability, settle, text } from "./research-journal.mjs";

const benchmark = "sh000300";
const horizons = [1, 3, 5];
const journal = root => join(root, "cross-journal");
const vector = (xs, size) => Array.isArray(xs) && xs.length === size && Array.from(xs).every(probability);
const fresh = (series, date) => text(date) && series?.asOf === date && !series.stale && text(series.source) &&
  complete(series.bars?.at(-1), date);

function validSignals({ weights, signals }) {
  if (!vector(weights, 6) || Math.abs(weights.reduce((a, b) => a + b) - 1) > 1e-6 ||
      !Array.isArray(signals) || !signals.length) return false;
  const seen = new Set();
  for (const row of signals) {
    if (!listed(row?.symbol) || seen.has(row.symbol) || !vector(row.probs, 7) ||
        !probability(row.original) || !Number.isFinite(row.momentum) ||
        Math.abs(weights.reduce((v, w, i) => v + w * row.probs[i], 0) - row.probs[6]) > 1e-6) return false;
    seen.add(row.symbol);
  }
  const ranked = signals.slice().sort((a, b) => b.probs[6] - a.probs[6] || a.symbol.localeCompare(b.symbol));
  // Avoid manufacturing a top ten by ticker when the whole pool tied.
  const flat = ranked.length >= 10 && ranked[0].probs[6] === ranked.at(-1).probs[6];
  return ranked.every((row, i) => row.selected === (!flat && i < 10));
}

function capture(dir, periods, days, now) {
  const date = days[benchmark]?.asOf;
  if (!date || !fresh(days[benchmark], date)) return;
  const pending = new Map();
  for (const period of periods) {
    const { h, ref, weights } = period;
    if (period.date !== date || !horizons.includes(h) || !eligible(period, now.getTime())) continue;
    const file = join(dir, id(period) + ".json");
    if (existsSync(file)) continue;
    if (pending.has(file)) throw Error("横截面预测周期重复 " + id(period));
    if (!validSignals(period)) throw Error("横截面预测数据异常 " + id(period));
    // Do not remove stale members and silently promote the next ranked stock.
    if (!period.signals.every(row => fresh(days[row.symbol], date))) continue;
    const signals = period.signals.map(({ symbol, probs, original, momentum, selected }) =>
      ({ symbol, source: days[symbol].source, probs, original, momentum, selected }));
    pending.set(file, { version: "C1", h, date, ref, recordedAt: now.toISOString(), weights, signals, benchmark });
  }
  for (const [file, batch] of pending) {
    try {
      writeFileSync(file, JSON.stringify(batch), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

function* batches(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.name.endsWith(".json")) continue;
    if (!entry.isFile()) throw Error("横截面存档路径异常");
    if (entry.name.endsWith(".outcomes.json")) {
      if (!existsSync(join(dir, entry.name.replace(/\.outcomes\.json$/, ".json"))))
        throw Error("横截面结算缺少首发 " + entry.name);
      continue;
    }
    const batch = JSON.parse(readFileSync(join(dir, entry.name), "utf8"));
    if (batch?.version !== "C1" || batch.benchmark !== benchmark || !horizons.includes(batch.h) ||
        !eligible(batch, Date.parse(batch.recordedAt)) || entry.name !== id(batch) + ".json" ||
        !validSignals(batch) || batch.signals.some(s => !text(s.source) || s.slots !== undefined))
      throw Error("横截面首发记录异常 " + entry.name);
    yield batch;
  }
}

function outcomes(dir, batch, days, now) {
  // Reuse the daily journal's actual index calendar and matching-bar rules.
  // The two endpoints for each return must share one adjustment basis.
  const settlement = { ...batch, signals: [...batch.signals, { symbol: benchmark }] };
  const prior = loadOutcomes(dir, settlement);
  const target = prior[benchmark]?.price?.date;
  if ((!target && existsSync(join(dir, id(batch) + ".outcomes.json"))) ||
      Object.values(prior).some(row => !row.price || row.slots !== undefined || row.price.date !== target))
    throw Error("横截面结算记录异常 " + id(batch));
  if (!days || !fresh(days[benchmark], days[benchmark]?.asOf)) return prior;
  const bars = days[benchmark].bars;
  const start = bars.findIndex(b => b.date === batch.date);
  // A calendar revision must not pair new outcomes with a different end date.
  if (target && (start < 0 || bars[start + batch.h]?.date !== target)) return prior;
  return settle(dir, settlement, days, null, null, now);
}

export function recordCross(root, periods, days, now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw Error("横截面复盘时钟无效");
  const dir = journal(root);
  mkdirSync(dir, { recursive: true });
  capture(dir, periods, days, now);
  for (const batch of batches(dir)) outcomes(dir, batch, days, now);
}

export function loadCross(root) {
  const dir = journal(root);
  const calls = new Map(horizons.map(h => [h, new Map()]));
  for (const batch of batches(dir)) {
    const { h, date, ref, weights, signals } = batch;
    const results = outcomes(dir, batch);
    for (const { symbol, probs, original, momentum, selected } of signals) {
      const price = results[symbol]?.price;
      const result = price ? { target: price.date, excess: price.actualReturn - results[benchmark].price.actualReturn } : {};
      calls.get(h).set(date + "/" + symbol, { ref, probs, weights, original, momentum, selected, ...result });
    }
  }
  return calls;
}
