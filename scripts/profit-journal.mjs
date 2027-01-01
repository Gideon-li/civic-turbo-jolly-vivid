// C3 freezes the decision, including idle dates and all seven alternative
// plans. Execution and settlement are replayed separately from these calls.
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { complete, eligible, id, listed, probability, text } from "./research-journal.mjs";

const horizons = [1, 3, 5];
const regimes = ["bull", "bear", "range", "policy", "rotation"];
const journal = root => join(root, "profit-journal");
const fields = ["symbol", "fraction", "stop", "take", "p", "probability", "expected", "downside", "n", "days"];
const pick = row => Object.fromEntries(fields.map(field => [field, row[field]]));
const positive = v => Number.isFinite(v) && v > 0;
const fresh = (series, date) => text(date) && series?.asOf === date && !series.stale &&
  text(series.source) && Array.isArray(series.bars) && complete(series.bars.at(-1), date);

function validPlan(rows) {
  if (!Array.isArray(rows) || rows.length > 5) return false;
  const seen = new Set();
  let total = 0;
  for (const r of rows) {
    if (!listed(r?.symbol) || seen.has(r.symbol) || !positive(r.fraction) || r.fraction > 1 ||
        !((r.stop === null && r.take === null) || (positive(r.stop) && positive(r.take))) ||
        !probability(r.p) || !(r.probability === null || probability(r.probability)) ||
        !(r.expected === null || Number.isFinite(r.expected)) || !(r.downside === null || Number.isFinite(r.downside)) ||
        !Number.isSafeInteger(r.n) || !Number.isSafeInteger(r.days) || r.days < 0 || r.days > r.n) return false;
    seen.add(r.symbol);
    total += r.fraction;
  }
  return total <= 1 + 1e-12;
}

function validBatch({ key, reason, winner, candidates, orders }) {
  if (!regimes.includes(key) || typeof reason !== "string" || !Array.isArray(candidates) ||
      candidates.length !== 7 || !Array.from(candidates).every(validPlan) || !validPlan(orders)) return false;
  if (winner === null) return orders.length === 0;
  if (!Number.isInteger(winner) || winner < 0 || winner >= candidates.length) return false;
  return orders.every(order => {
    const source = candidates[winner].find(row => row.symbol === order.symbol);
    return source && fields.every(k => k === "fraction" ? order[k] <= source[k] : order[k] === source[k]);
  });
}

function decision({ h, date, ref, key, winner, reason, candidates, orders }, recordedAt) {
  return { h, date, ref, key, recordedAt, winner, reason,
    candidates: candidates.map(rows => rows.map(pick)), orders: orders.map(pick) };
}

export function publish(file, batch) {
  // Only a complete JSON document can become visible. Linking the finished
  // file fails if another worker already won the same date and horizon.
  const temp = file + "." + randomUUID() + ".tmp";
  writeFileSync(temp, JSON.stringify(batch), { flag: "wx", mode: 0o600 });
  try {
    linkSync(temp, file);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  } finally {
    unlinkSync(temp);
  }
}

export function recordProfit(root, periods, days, now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw Error("盈利竞赛首发时钟无效");
  const dir = journal(root);
  mkdirSync(dir, { recursive: true });
  const index = days?.sh000300;
  if (!fresh(index, index?.asOf)) return;
  const pending = new Map();
  for (const period of periods) {
    if (period.date !== index.asOf || !horizons.includes(period.h) || !eligible(period, now.getTime())) continue;
    const file = join(dir, id(period) + ".json");
    if (existsSync(file)) continue;
    if (pending.has(file)) throw Error("盈利竞赛首发周期重复 " + id(period));
    if (!validBatch(period)) throw Error("盈利竞赛计划异常 " + id(period));
    // Discarding even one alternative would change the future competition.
    if (!period.candidates.every(plan => plan.every(row => fresh(days[row.symbol], index.asOf)))) continue;
    pending.set(file, decision(period, now.toISOString()));
  }
  for (const [file, batch] of pending) publish(file, batch);
}

export function loadProfit(root) {
  const dir = journal(root);
  const calls = new Map(horizons.map(h => [h, new Map()]));
  if (!existsSync(dir)) return calls;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!entry.name.endsWith(".json")) continue;
    if (!entry.isFile()) throw Error("盈利竞赛首发路径异常");
    const batch = JSON.parse(readFileSync(join(dir, entry.name), "utf8"));
    if (!horizons.includes(batch?.h) || !text(batch.recordedAt) || !eligible(batch, Date.parse(batch.recordedAt)) ||
        entry.name !== id(batch) + ".json" || !validBatch(batch)) throw Error("盈利竞赛首发记录异常 " + entry.name);
    calls.get(batch.h).set(batch.date, decision(batch, batch.recordedAt));
  }
  return calls;
}
