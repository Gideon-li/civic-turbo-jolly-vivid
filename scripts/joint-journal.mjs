// C5 must freeze the forecast and the account action together. A partial
// cross-section would change the rankings and bias the forward score.
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validDecision } from "./exit-journal.mjs";
import { publish } from "./profit-journal.mjs";
import { complete, eligible, id, listed, probability, text } from "./research-journal.mjs";

const horizons = [1, 3, 5];
const journal = root => join(root, "joint-journal");
const fresh = (series, date) => text(date) && series?.asOf === date && !series.stale &&
  text(series.source) && Array.isArray(series.bars) && complete(series.bars.at(-1), date);
const validDay = d => typeof d === "string" && /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;

function validBatch({ h, date, ref, market, blend, n, through, stocks, leader, decision }) {
  if (blend !== undefined) {
    const {raw,base,weights:w} = blend ?? {};
    if (!Array.isArray(w) || w.length !== 3 || ![raw,base,...w].every(probability) ||
      Math.abs(w[0]+w[1]+w[2]-1)>1e-9 || Math.abs(raw*w[0]+base*w[1]+.5*w[2]-market)>1e-9) return false;
  }
  if (!probability(market) || !Number.isSafeInteger(n) || n < 0 ||
      (n ? !validDay(through) || through > date : through !== null) ||
      !Array.isArray(stocks) || !stocks.length) return false;
  if (decision?.h !== h || decision.date !== date || decision.ref !== ref ||
      ![null, 1, 3, 4].includes(decision.choice) || !validDecision(decision) ||
      (leader === null) !== (decision.choice === null) ||
      (leader !== null && (!Number.isInteger(leader) || leader < 0 || leader > 5))) return false;
  const seen = new Set();
  for (const r of stocks) {
    if (!listed(r?.symbol) || seen.has(r.symbol) || !Number.isFinite(r.edge) ||
        ![r.relative, r.up, r.marketUp, r.marketDown].every(probability) ||
        Math.abs(r.up - (market * r.marketUp + (1 - market) * r.marketDown)) > 1e-9) return false;
    seen.add(r.symbol);
  }
  // A review can refer to a previously held stock outside today's universe.
  return decision.orders.every(o => seen.has(o.symbol));
}

function frozen({ h, date, ref, market, blend, n, through, stocks, leader, decision }, recordedAt) {
  const { choice, reason, orders, reviews } = decision;
  return { h, date, ref, market, n, through, leader, recordedAt,
    ...(blend ? {blend:{raw:blend.raw, base:blend.base, weights:blend.weights}} : {}),
    stocks: stocks.map(({ symbol, relative, up, edge, marketUp, marketDown }) =>
      ({ symbol, relative, up, edge, marketUp, marketDown })),
    decision: { h, date, ref, choice, reason,
      orders: orders.map(({ symbol, fraction, stop, take, raw, p }) => ({ symbol, fraction, stop, take, raw, p })),
      reviews: reviews.map(({ symbol, entry, issue, probability, edge, n, through, sell }) =>
        ({ symbol, entry, issue, probability, edge, n, through, sell })),
    },
  };
}

export function recordJoint(root, periods, days, now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw Error("市场联合首发时钟无效");
  const dir = journal(root);
  mkdirSync(dir, { recursive: true });
  const date = days?.sh000300?.asOf;
  if (!fresh(days?.sh000300, date)) return;
  const pending = new Map();
  for (const p of periods) {
    if (p.date !== date || !horizons.includes(p.h) || !eligible(p, now.getTime())) continue;
    const file = join(dir, id(p) + ".json");
    if (existsSync(file)) continue;
    if (pending.has(file)) throw Error("市场联合首发周期重复 " + id(p));
    if (!validBatch(p)) throw Error("市场联合预测或计划异常 " + id(p));
    if (![...p.stocks, ...p.decision.reviews].every(r => fresh(days[r.symbol], date))) continue;
    pending.set(file, frozen(p, now.toISOString()));
  }
  for (const [file, batch] of pending) publish(file, batch);
}

export function loadJoint(root) {
  const calls = new Map(horizons.map(h => [h, new Map()]));
  const dir = journal(root);
  if (!existsSync(dir)) return calls;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.name.endsWith(".json")) continue;
    if (!entry.isFile()) throw Error("市场联合首发路径异常");
    const p = JSON.parse(readFileSync(join(dir, entry.name), "utf8"));
    if (!horizons.includes(p?.h) || !text(p.recordedAt) || !eligible(p, Date.parse(p.recordedAt)) ||
        entry.name !== id(p) + ".json" || !validBatch(p)) throw Error("市场联合首发记录异常 " + entry.name);
    calls.get(p.h).set(p.date, frozen(p, p.recordedAt));
  }
  return calls;
}
