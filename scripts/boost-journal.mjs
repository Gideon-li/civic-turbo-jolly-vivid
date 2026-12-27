// Each competition has its own first calls and outcomes. Historical replays
// never enter live results, even when experiments share dates and symbols.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { complete, eligible, id, listed, loadOutcomes, probability, settle, text } from "./research-journal.mjs";

const horizons = [1, 3, 5];
// Five candidates, their weighted mix and the competition's benchmark.
const modelCount = 7;
const vector = (xs, size) => Array.isArray(xs) && xs.length === size && Array.from(xs).every(probability);
const fresh = (series, date) => series?.asOf === date && !series.stale && complete(series.bars?.at(-1), date);
const filename = batch => id(batch) + ".json";

function journalDir(root, version) {
  if (version === "B1") return join(root, "boost-journal");
  if (version === "B2") return join(root, "intel-journal");
  if (version === "B4") return join(root, "capital-journal");
  throw Error("机器学习存档版本无效");
}

function valid(batch, version) {
  if (batch?.version !== version || !horizons.includes(batch.h) ||
      !eligible(batch, Date.parse(batch.recordedAt)) || !vector(batch.weights, 5) ||
      Math.abs(batch.weights.reduce((a, b) => a + b, 0) - 1) > 1e-6 ||
      !Array.isArray(batch.signals) || !batch.signals.length) return false;
  const seen = new Set();
  if(version==="B4" && (!["bull","bear","range","policy","rotation"].includes(batch.key) ||
    ![null,.52,.55,.58].includes(batch.threshold))) return false;
  for (const row of batch.signals) {
    if (!listed(row?.symbol) || seen.has(row.symbol) || !text(row.source) || row.slots !== undefined ||
        (row.control !== undefined && !probability(row.control)) || !vector(row.probs, modelCount)) return false;
    if(version==="B4"&&(!probability(row.control)||
      row.selected!==(batch.threshold!==null&&row.probs[5]>=batch.threshold)||
      Math.abs(batch.weights.reduce((s,w,i)=>s+w*row.probs[i],0)-row.probs[5])>1e-6)) return false;
    seen.add(row.symbol);
  }
  return true;
}

function capture(dir, periods, days, now, version) {
  const date = days.sh000300?.asOf;
  if (!date || !fresh(days.sh000300, date)) return;
  const pending = new Map();
  for (const period of periods) {
    const { h, ref, weights } = period;
    if (period.date !== date || !horizons.includes(h) || !eligible(period, now.getTime())) continue;
    const file = join(dir, filename(period));
    if (existsSync(file)) continue;
    if (pending.has(file)) throw Error("机器学习预测周期重复 " + id(period));
    const signals = [];
    for (const { symbol, probs, control, selected } of period.signals) {
      const series = days[symbol];
      if (!fresh(series, date)) continue;
      signals.push({ symbol, probs, source: series.source, ...(version === "B2" ? { control } :
        version==="B4"?{control,selected}:{}) });
    }
    if (!signals.length) continue;
    const batch = { version, h, date, ref, weights, recordedAt: now.toISOString(), signals };
    if(version==="B4") Object.assign(batch,{key:period.key,threshold:period.threshold});
    if (!valid(batch, version)) throw Error("机器学习预测数据异常 " + id(period));
    pending.set(file, batch);
  }
  for (const [file, batch] of pending) {
    try {
      writeFileSync(file, JSON.stringify(batch), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

function* batches(dir, version) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.name.endsWith(".json") || entry.name.endsWith(".outcomes.json")) continue;
    if (!entry.isFile()) throw Error("机器学习存档路径异常");
    const batch = JSON.parse(readFileSync(join(dir, entry.name), "utf8"));
    if (!valid(batch, version) || entry.name !== filename(batch)) throw Error("机器学习首发记录异常 " + entry.name);
    yield batch;
  }
}

export function loadBoostCalls(root, version = "B1") {
  const calls = new Map(horizons.map(h => [h, new Map()]));
  const dir = journalDir(root, version);
  for (const batch of batches(dir, version)) {
    const { h, date, weights, signals } = batch;
    const outcomes = loadOutcomes(dir, batch);
    for (const { symbol, probs, control, selected } of signals) {
      // Return labels with their actual maturity for delayed feedback only.
      const price = outcomes[symbol]?.price;
      const outcome = price ? { target: price.date, up: price.actualReturn > 0 } : {};
      calls.get(h).set(date + "/" + symbol, { probs, weights, ...outcome, ...(control === undefined ? {} : { control }),
        ...(version==="B4"?{key:batch.key,threshold:batch.threshold,selected}:{}) });
    }
  }
  return calls;
}

const counters = () => ({ n: 0, hits: Array(modelCount).fill(0) });

export function recordBoost(root, periods, days, now = new Date(), version = "B1") {
  if (!Number.isFinite(now.getTime())) throw Error("机器学习复盘时钟无效");
  const dir = journalDir(root, version);
  mkdirSync(dir, { recursive: true });
  capture(dir, periods, days, now, version);
  const summary = Object.fromEntries(horizons.map(h => [
    h, { ...counters(), issued: 0, dates: 0, bySymbol: {}, ...(version==="B4"?{selected:0,checked:0,rises:0}:{}) },
  ]));
  for (const batch of batches(dir, version)) {
    const row = summary[batch.h];
    const outcomes = settle(dir, batch, days, null, null, now);
    const before = row.n;
    row.issued += batch.signals.length;
    for (const { symbol, probs, selected } of batch.signals) {
      const own = row.bySymbol[symbol] ??= counters();
      const price = outcomes[symbol]?.price;
      if(version==="B4"&&selected) {
        row.selected++;
        if(price){row.checked++;row.rises+=Number(price.actualReturn>0);}
      }
      if (!price) continue;
      row.n++;
      own.n++;
      probs.forEach((p, i) => {
        const hit = Number((p >= 0.5) === (price.actualReturn > 0));
        row.hits[i] += hit;
        own.hits[i] += hit;
      });
    }
    if (row.n > before) row.dates++;
  }
  return summary;
}
