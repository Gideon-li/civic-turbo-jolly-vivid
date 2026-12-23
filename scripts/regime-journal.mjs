// The B3 gate and the market classification are predictions too. Retain the
// original decisions even if a subsequent training run changes either one.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { complete, eligible, id, listed, loadOutcomes, probability, settle, text } from "./research-journal.mjs";
import { gate, qualifies } from "../src/lib/research/regime-race.ts";

const horizons = [1, 3, 5];
const strategies = 10;
const journal = root => join(root, "regime-journal");
const fresh = (series, date) => series?.asOf === date && !series.stale && complete(series.bars?.at(-1), date);
const count = n => Number.isSafeInteger(n) && n >= 0;
const vector = (xs, n) => Array.isArray(xs) && xs.length === n && Array.from(xs).every(probability);
const validWeights = xs => vector(xs, strategies) && Math.abs(xs.reduce((a, b) => a + b, 0) - 1) <= 1e-6;

function validState(s) {
  return ["bull", "bear", "range", "policy", "rotation"].includes(s?.key) &&
    ["偏强", "偏弱", "震荡"].includes(s.trend) && Number.isFinite(s.month) && s.month > -1 &&
    probability(s.breadth) && count(s.policies) && Number.isFinite(s.policyThreshold) && s.policyThreshold >= 0 &&
    probability(s.rotation) && Array.isArray(s.leaders) && Array.from(s.leaders).every(text) &&
    new Set(s.leaders).size === s.leaders.length;
}

function valid(batch) {
  if (batch?.version !== "B3" || !horizons.includes(batch.h) ||
      !eligible(batch, Date.parse(batch.recordedAt)) || !validState(batch.state) ||
      !validWeights(batch.weights) || !validWeights(batch.pooledWeights) || !count(batch.support) || batch.support>60 ||
      !Object.keys(gate).every(key => batch.gate?.[key] === gate[key]) ||
      !Array.isArray(batch.signals) || !batch.signals.length) return false;
  const seen = new Set();
  for (const row of batch.signals) {
    if (!listed(row?.symbol) || seen.has(row.symbol) || !text(row.source) || row.slots !== undefined ||
        !vector(row.probs, strategies + 3) || row.selected !== qualifies(row.probs,batch.support)) return false;
    for (const [i,weights] of [batch.weights,batch.pooledWeights].entries()) {
      const p = weights.reduce((v,w,j) => v + w * row.probs[j],0);
      if (Math.abs(row.probs[strategies+i]-p)>1e-6) return false;
    }
    seen.add(row.symbol);
  }
  return true;
}

function capture(dir, periods, days, now) {
  const date = days.sh000300?.asOf;
  if (!date || !fresh(days.sh000300, date)) return;
  const pending = new Map();
  for (const period of periods) {
    const { h, ref, weights, pooledWeights, state, support } = period;
    if (period.date !== date || !horizons.includes(h) || !eligible(period, now.getTime())) continue;
    const file = join(dir, id(period) + ".json");
    if (existsSync(file)) continue;
    if (pending.has(file)) throw Error("分行情预测周期重复 " + id(period));
    const signals = [];
    for (const { symbol, probs, selected } of period.signals) {
      const series = days[symbol];
      if (fresh(series, date)) signals.push({ symbol, source: series.source, probs, selected });
    }
    if (!signals.length) continue;
    const batch = { version: "B3", h, date, ref, recordedAt: now.toISOString(), weights, pooledWeights, state, support, gate, signals };
    if (!valid(batch)) throw Error("分行情预测数据异常 " + id(period));
    pending.set(file, batch);
  }
  // Validate all horizons before writing. An existing file always wins,
  // including when another close task claimed this date during validation.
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
    if (!entry.name.endsWith(".json") || entry.name.endsWith(".outcomes.json")) continue;
    if (!entry.isFile()) throw Error("分行情存档路径异常");
    const batch = JSON.parse(readFileSync(join(dir, entry.name), "utf8"));
    if (!valid(batch) || entry.name !== id(batch) + ".json") throw Error("分行情首发记录异常 " + entry.name);
    yield batch;
  }
}

export function loadRegimeCalls(root) {
  const calls = new Map(horizons.map(h => [h, new Map()]));
  const dir = journal(root);
  for (const batch of batches(dir)) {
    const { h, date, weights, pooledWeights, state, support } = batch;
    const outcomes = loadOutcomes(dir, batch);
    for (const { symbol, probs, selected } of batch.signals) {
      const price = outcomes[symbol]?.price;
      const outcome = price ? { target: price.date, up: price.actualReturn > 0 } : {};
      calls.get(h).set(date + "/" + symbol, { probs, selected, weights, pooledWeights, state, support, ...outcome });
    }
  }
  return calls;
}

function counts() {
  return { n: 0, hits: 0, selected: 0, checked: 0, rises: 0 };
}

function accumulate(row, { probs, selected }, up) {
  // Coverage uses all issued decisions. Only settled ones can contribute
  // to direction accuracy or the fraction of selected stocks that rose.
  row.selected += Number(selected);
  if (up === undefined) return;
  row.n++;
  row.hits += Number((probs[strategies] >= 0.5) === up);
  if (selected) {
    row.checked++;
    row.rises += Number(up);
  }
}

export function regimeSymbolStats(calls) {
  const bySymbol = Object.fromEntries(horizons.map(h => [h, {}]));
  for (const [h, entries] of calls) {
    for (const [key, call] of entries) {
      const symbol = key.split("/")[1];
      const row = bySymbol[h][symbol] ??= counts();
      accumulate(row, call, call.up);
    }
  }
  return bySymbol;
}

export function recordRegime(root, periods, days, now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw Error("分行情复盘时钟无效");
  const dir = journal(root);
  mkdirSync(dir, { recursive: true });
  capture(dir, periods, days, now);
  const summary = Object.fromEntries(horizons.map(h => [h, { ...counts(), issued: 0, dates: 0 }]));
  for (const batch of batches(dir)) {
    const row = summary[batch.h];
    const outcomes = settle(dir, batch, days, null, null, now);
    const before = row.n;
    row.issued += batch.signals.length;
    for (const signal of batch.signals) {
      const price = outcomes[signal.symbol]?.price;
      accumulate(row, signal, price ? price.actualReturn > 0 : undefined);
    }
    if (row.n > before) row.dates++;
  }
  return summary;
}
