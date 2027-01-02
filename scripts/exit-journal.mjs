// C4 locks one close decision per horizon, including hold, sell and cash days.
// Later fills and model refits cannot replace an issued decision.
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { publish } from "./profit-journal.mjs";
import { complete, eligible, id, listed, probability, text } from "./research-journal.mjs";

const horizons = [1, 3, 5];
const journal = root => join(root, "exit-journal");
const validDay = d => typeof d === "string" && /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
const fresh = (series, date) => text(date) && series?.asOf === date && !series.stale &&
  text(series.source) && Array.isArray(series.bars) && complete(series.bars.at(-1), date);
const positive = x => Number.isFinite(x) && x > 0;

function validOrders(rows, choice) {
  if (!Array.isArray(rows) || rows.length > 5) return false;
  if (choice === null) return !rows.length;
  if (!Number.isInteger(choice) || choice < 0 || choice >= 10) return false;
  const noBarriers = [1, 3].includes(choice % 5);
  const symbols = new Set();
  let total = 0;
  for (const o of rows) {
    if (!listed(o?.symbol) || symbols.has(o.symbol) || !probability(o.raw) || !probability(o.p) ||
        !positive(o.fraction) || o.fraction > 1) return false;
    if (noBarriers ? o.stop !== null || o.take !== null :
      !positive(o.stop) || o.stop >= 1 || !positive(o.take)) return false;
    symbols.add(o.symbol);
    total += o.fraction;
  }
  return total <= 1 + 1e-12;
}

export function validDecision({ date, choice, reason, orders, reviews }) {
  if (typeof reason !== "string" || !validOrders(orders, choice) || !Array.isArray(reviews) ||
      reviews.length > 5 || (orders.length && reviews.length)) return false;
  // A position follows its entry strategy, which need not be today's winner.
  const symbols = new Set();
  for (const r of reviews) {
    if (!listed(r?.symbol) || symbols.has(r.symbol) || !validDay(r.issue) || !validDay(r.entry) ||
        r.issue >= r.entry || r.entry > date || !Number.isSafeInteger(r.n) || r.n < 0 ||
        typeof r.sell !== "boolean") return false;
    if (r.n ? !validDay(r.through) || r.through > date : r.through !== null) return false;
    if (r.probability === null) {
      if (r.edge !== null || r.sell) return false;
    } else if (!r.n || !probability(r.probability) || !Number.isFinite(r.edge) ||
        (r.sell && (r.probability < .55 || r.edge < .002))) return false;
    symbols.add(r.symbol);
  }
  return true;
}

function frozen({ h, date, ref, choice, reason, orders, reviews }, recordedAt) {
  return { h, date, ref, choice, reason,
    orders: orders.map(({ symbol, fraction, stop, take, raw, p }) => ({ symbol, fraction, stop, take, raw, p })),
    reviews: reviews.map(({ symbol, entry, issue, probability, edge, n, through, sell }) =>
      ({ symbol, entry, issue, probability, edge, n, through, sell })),
    recordedAt };
}

export function recordExit(root, periods, days, now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw Error("退出策略首发时钟无效");
  const dir = journal(root);
  mkdirSync(dir, { recursive: true });
  const index = days?.sh000300;
  if (!fresh(index, index?.asOf)) return;
  const pending = new Map();
  for (const { decision: d } of periods) {
    if (d.date !== index.asOf || !horizons.includes(d.h) || !eligible(d, now.getTime())) continue;
    const file = join(dir, id(d) + ".json");
    if (existsSync(file)) continue;
    if (pending.has(file)) throw Error("退出策略首发周期重复 " + id(d));
    if (!validDecision(d)) throw Error("退出策略计划异常 " + id(d));
    if (![...d.orders, ...d.reviews].every(r => fresh(days[r.symbol], d.date))) continue;
    pending.set(file, frozen(d, now.toISOString()));
  }
  for (const [file, decision] of pending) publish(file, decision);
}

export function loadExit(root) {
  const dir = journal(root);
  const calls = new Map(horizons.map(h => [h, new Map()]));
  if (!existsSync(dir)) return calls;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!entry.name.endsWith(".json")) continue;
    if (!entry.isFile()) throw Error("退出策略首发路径异常");
    const d = JSON.parse(readFileSync(join(dir, entry.name), "utf8"));
    if (!horizons.includes(d?.h) || !text(d.recordedAt) || !eligible(d, Date.parse(d.recordedAt)) ||
        entry.name !== id(d) + ".json" || !validDecision(d)) throw Error("退出策略首发记录异常 " + entry.name);
    calls.get(d.h).set(d.date, frozen(d, d.recordedAt));
  }
  return calls;
}
