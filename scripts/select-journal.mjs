// C2 records the entire candidate set, including abstentions and controls.
// A later recalibration can add outcomes but cannot change the first call.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { screen } from "../src/lib/research/select-race.ts";
import { complete, eligible, id, listed, loadOutcomes, probability, settle, text } from "./research-journal.mjs";

const horizons = [1, 3, 5];
const benchmark = "sh000300";
const journal = root => join(root, "select-journal");
const fields = ["symbol", "industry", "probs", "p", "base", "baseRank", "regimeRank",
  "neutralRank", "peerRank", "peerMean", "peers", "edge", "votes", "selected", "reason"];
const signal = row => Object.fromEntries(fields.map(k => [k, row[k]]));
const vector = xs => Array.isArray(xs) && xs.length === 6 && Array.from(xs).every(probability);
const fresh = (series, date) => text(date) && series?.asOf === date && !series.stale &&
  text(series.source) && complete(series.bars?.at(-1), date);

function validPool({ key, weights, threshold, signals }) {
  if (!["bull", "bear", "range", "policy", "rotation"].includes(key) ||
      ![null, .50, .52, .54, .56].includes(threshold) ||
      !vector(weights) || Math.abs(weights.reduce((s, x) => s + x, 0) - 1) > 1e-6 ||
      !Array.isArray(signals) || !signals.length) return false;
  const symbols = new Set(), chosen = new Set();
  const ranks = { baseRank: new Set(), regimeRank: new Set(), neutralRank: new Set() };
  for (const row of signals) {
    if (!listed(row?.symbol) || symbols.has(row.symbol) || !text(row.industry) ||
        !vector(row.probs) || !probability(row.p) || !probability(row.base) ||
        Math.abs(weights.reduce((s, w, i) => s + w * row.probs[i], 0) - row.p) > 1e-6 ||
        !Number.isInteger(row.votes) || row.votes < 0 || row.votes > 6 ||
        !Number.isInteger(row.peers) || row.peers < 0 ||
        !Number.isInteger(row.peerRank) || row.peerRank < 1 || row.peerRank > row.peers + 1 ||
        !(row.peerMean === null || probability(row.peerMean)) ||
        !Number.isFinite(row.edge) || Math.abs(row.edge) > 1 ||
        typeof row.reason !== "string" || typeof row.selected !== "boolean") return false;
    symbols.add(row.symbol);
    for (const [field, assigned] of Object.entries(ranks)) {
      const rank = row[field];
      if (rank === null) continue;
      if (!Number.isInteger(rank) || rank < 1 || rank > signals.length || assigned.has(rank)) return false;
      assigned.add(rank);
    }
    if (row.selected) {
      if (threshold === null || row.p < threshold || row.votes < 3 || row.edge <= 0 ||
          row.neutralRank === null || chosen.has(row.industry) || chosen.size >= 5) return false;
      chosen.add(row.industry);
    }
  }
  // Reproduce the rule from the persisted universe only. No lookups of
  // updated industry membership or today's standings during settlement.
  const expected = screen(signals.map(s => ({ symbol: s.symbol, probs: [...s.probs, s.base],
    excess: null })), weights, threshold, new Map(signals.map(s => [s.symbol, s.industry])));
  return signals.every((row, i) => fields.every(k => k === "probs" || row[k] === expected[i][k]));
}

function capture(dir, periods, days, now) {
  const date = days[benchmark]?.asOf;
  if (!fresh(days[benchmark], date)) return;
  const pending = new Map();
  for (const period of periods) {
    const { h, ref, key, weights, threshold } = period;
    if (period.date !== date || !horizons.includes(h) || !eligible(period, now.getTime())) continue;
    const file = join(dir, id(period) + ".json");
    if (existsSync(file)) continue;
    if (pending.has(file)) throw Error("精选池预测周期重复 " + id(period));
    if (!validPool(period)) throw Error("精选池预测数据异常 " + id(period));
    // Dropping even a non-selected member would change the peer/control set.
    if (!period.signals.every(row => fresh(days[row.symbol], date))) continue;
    const signals = period.signals.map(row => ({ ...signal(row), source: days[row.symbol].source }));
    pending.set(file, { version: "C2", benchmark, recordedAt: now.toISOString(),
      h, date, ref, key, weights, threshold, signals });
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
  const files = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of files) {
    if (!entry.name.endsWith(".json")) continue;
    if (!entry.isFile()) throw Error("精选池存档路径异常");
    if (entry.name.endsWith(".outcomes.json")) {
      if (!existsSync(join(dir, entry.name.replace(/\.outcomes\.json$/, ".json"))))
        throw Error("精选池结算缺少首发 " + entry.name);
      continue;
    }
    const batch = JSON.parse(readFileSync(join(dir, entry.name), "utf8"));
    if (batch?.version !== "C2" || batch.benchmark !== benchmark || !horizons.includes(batch.h) ||
        !eligible(batch, Date.parse(batch.recordedAt)) || entry.name !== id(batch) + ".json" ||
        !validPool(batch) || batch.signals.some(row => !text(row.source) || row.slots !== undefined))
      throw Error("精选池首发记录异常 " + entry.name);
    yield batch;
  }
}

function outcomes(dir, batch, days, now) {
  // The benchmark is settled with the original stocks, on the same actual
  // index dates, using the existing complete-path and 17:15 clock checks.
  const settlement = { ...batch, signals: [...batch.signals, { symbol: benchmark }] };
  const prior = loadOutcomes(dir, settlement);
  const target = prior[benchmark]?.price?.date;
  if ((!target && existsSync(join(dir, id(batch) + ".outcomes.json"))) ||
      Object.values(prior).some(row => !row.price || row.slots !== undefined || row.price.date !== target))
    throw Error("精选池结算记录异常 " + id(batch));
  if (!days || !fresh(days[benchmark], days[benchmark]?.asOf)) return prior;
  const bars = days[benchmark].bars;
  const start = bars.findIndex(b => b.date === batch.date);
  if (target && (start < 0 || bars[start + batch.h]?.date !== target)) return prior;
  return settle(dir, settlement, days, null, null, now);
}

export function recordSelect(root, periods, days, now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw Error("精选池复盘时钟无效");
  const dir = journal(root);
  mkdirSync(dir, { recursive: true });
  capture(dir, periods, days, now);
  for (const batch of batches(dir)) outcomes(dir, batch, days, now);
}

export function loadSelect(root) {
  const dir = journal(root);
  const calls = new Map(horizons.map(h => [h, new Map()]));
  for (const batch of batches(dir)) {
    const { date, ref, h, key, weights, threshold, recordedAt } = batch;
    const results = outcomes(dir, batch);
    const index = results[benchmark]?.price;
    const signals = batch.signals.map(row => {
      const price = results[row.symbol]?.price;
      return { ...signal(row), excess: price && index ? price.actualReturn - index.actualReturn : null };
    });
    calls.get(h).set(date, { date, ref, h, key, weights, threshold, recordedAt,
      ...(index ? { target: index.date } : {}), signals });
  }
  return calls;
}
