// Local CLI only. Keep the probabilities and weights actually issued, even
// when a model has no vote. A later retraining can only add outcomes.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const stocks = new Set(Object.keys(JSON.parse(readFileSync(new URL("../src/lib/research/listings.json", import.meta.url), "utf8"))));
// A1 and R1 keep their file formats. Never reuse the independent-chart
// decisions or settlement counters for the layered experiment.
export const chartVersion = "layered-v1";
// An earlier experimental fit had the same seven columns but no amplitude
// cap. Its issued calls must remain immutable and outside this model's fit.
export const chartRoot = root => join(root, "internal-external-v1");
const researchDir = root => join(chartRoot(root), "research-layered-journal");
const horizons = [1, 3, 5, "month", "year"];
const slots = ["巳时", "午时", "未时"];
// R1 order: baseline, logit, tree, two non-voting references, joint chart, mix.
const modelCount = 7;
const daily = h => typeof h === "number";
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const at = (day, time) => Date.parse(day + "T" + time + ":00+08:00");
const weekday = stamp => ![0, 6].includes(new Date(stamp).getUTCDay());
const validDate = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
  Number.isFinite(Date.parse(d)) && iso(d) === d;
const nextMonth = date => iso(Date.UTC(+date.slice(0, 4), +date.slice(5, 7), 1));
const text = s => typeof s === "string" && !!s.trim();
const positive = x => Number.isFinite(x) && x > 0;
const probability = p => Number.isFinite(p) && p >= 0 && p <= 1;
const complete = (bar, date) => bar?.date === date && positive(bar.close) && positive(bar.volume);
const sourceOf = (h, series) => daily(h) ? series?.source : "东方财富 · 后复权月 K";
const id = ({ date, h }) => date + "-" + h;
const read = path => JSON.parse(readFileSync(path, "utf8"));

function eligible({ h, date, ref }, stamp) {
  if (!horizons.includes(h) || !validDate(date) || !weekday(date) || !validDate(ref) || ref <= date) return false;
  if (daily(h) ? !weekday(ref) : ref !== nextMonth(date) || (h === "year" && !ref.endsWith("-01-01"))) return false;
  let deadline = daily(h) ? Date.parse(date) + 86400000 : Date.parse(ref);
  // Use the next weekday even when a closure is suspected. Never reissue a
  // missed forecast on the strength of a stale quote or a revised calendar.
  while (!weekday(deadline)) deadline += 86400000;
  return stamp >= (daily(h) ? at(date, "17:15") : at(ref, "00:00")) && stamp < at(iso(deadline), "09:00");
}

function validForecast(record) {
  if (record?.version !== "R1" || record.chartVersion !== chartVersion || !eligible(record, Date.parse(record.recordedAt)) ||
      !Array.isArray(record.signals) || !record.signals.length) return false;
  const seen = new Set();
  for (const row of record.signals) {
    if (!stocks.has(row?.symbol) || seen.has(row.symbol) || !text(row.source) ||
        !(row.estimate === null || Number.isFinite(row.estimate)) ||
        !Array.isArray(row.models) || row.models.length !== modelCount ||
        !Array.isArray(row.slots) || (row.slots.length && (record.h !== 1 || row.slots.length !== slots.length))) return false;
    for (const model of row.models) if (!probability(model?.p) || !probability(model.weight)) return false;
    if (row.models[3].weight !== 0 || row.models[4].weight !== 0) return false;
    for (const [i, slot] of row.slots.entries()) {
      if (slot?.name !== slots[i] || !(slot.p === null || probability(slot.p))) return false;
    }
    seen.add(row.symbol);
  }
  return true;
}

function capture(dir, panels, days, months, now) {
  const date = days.sh000300?.asOf;
  if (!date || days.sh000300.stale || !complete(days.sh000300.bars?.at(-1), date)) return;
  const batches = new Map();
  for (const [symbol, panel] of Object.entries(panels)) {
    if (!stocks.has(symbol)) continue;
    for (const period of panel.periods) {
      const { h, ref, models } = period;
      if (period.date !== date || !eligible(period, now.getTime())) continue;
      if (!batches.has(h)) {
        const file = join(dir, id(period) + ".json");
        batches.set(h, existsSync(file) ? null : {
          date, h, ref, version: "R1", chartVersion, recordedAt: now.toISOString(), signals: [],
        });
      }
      const batch = batches.get(h);
      if (!batch) continue;
      if (batch.ref !== ref) throw Error("个股排盘参考日不一致 " + id(period));
      const series = days[symbol];
      if (daily(h) ? series?.stale || series?.asOf !== date || !complete(series.bars?.at(-1), date)
        : !complete(months.sh000300?.at(-1), date) || !complete(months[symbol]?.at(-1), date)) continue;
      batch.signals.push({
        symbol, source: sourceOf(h, series), estimate: period.amplitude?.estimate ?? null,
        models: models.map(({ p, weight }) => ({ p, weight })),
        slots: h === 1 ? (panel.slots ?? []).map(({ name, p }) => ({ name, p })) : [],
      });
    }
  }
  for (const batch of batches.values()) {
    if (!batch?.signals.length) continue;
    if (!validForecast(batch)) throw Error("个股预测数据异常 " + id(batch));
    try {
      writeFileSync(join(dir, id(batch) + ".json"), JSON.stringify(batch), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

function calendar({ h, date, ref }, days, months, now) {
  if (daily(h)) {
    const index = days.sh000300;
    const start = index?.bars?.findIndex(b => b.date === date);
    if (index?.stale || !(start >= 0) || !index.bars[start + h]) return null;
    const bars = index.bars.slice(start, start + h + 1);
    if (bars.some((b, i) => !validDate(b.date) || !weekday(b.date) || !complete(b, b.date) ||
        (i && b.date <= bars[i - 1].date) || at(b.date, "17:15") > now)) return null;
    return bars.map(b => b.date);
  }
  const due = h === "month" ? ref.slice(0, 7) : ref.slice(0, 4) + "-12";
  const end = months.sh000300?.find(b => b.date.slice(0, 7) === due);
  if (!validDate(end?.date) || !weekday(end.date) || !complete(end, end.date) ||
      at(nextMonth(end.date), "00:00") > now) return null;
  return [date, end.date];
}

function priceOutcome(h, symbol, dates, days, months, confirmedAt) {
  const bars = daily(h) ? days[symbol]?.bars : months[symbol];
  const source = sourceOf(h, days[symbol]);
  if (!bars || !text(source) || (daily(h) && days[symbol].stale)) return;
  const start = bars.findIndex(b => b.date === dates[0]);
  if (start < 0 || !complete(bars[start], dates[0])) return;
  // Skip suspensions. Both endpoints must use the same fresh adjustment basis.
  if (daily(h) && !dates.every((d, i) => complete(bars[start + i], d))) return;
  const date = dates.at(-1);
  const end = daily(h) ? bars[start + h] : bars.find(b => b.date === date);
  if (complete(end, date)) return { date, actualReturn: end.close / bars[start].close - 1, source, confirmedAt };
}

export function minuteAnchor(series, date) {
  if (!Array.isArray(series?.days)) return;
  const rows = series.days.filter(d => d?.date === date);
  if (!text(series?.source) || rows?.length !== 1) return;
  const { prices } = rows[0];
  if (!Array.isArray(prices) || prices.length !== 49 || !Array.from(prices).every(positive)) return;
  return rows[0];
}

// A newer raw minute archive may contain the historic session. Rebuild the
// frozen public experiment from its exact prefix, never from old predictions.
export function fixedMinutes(intraday, asOf) {
  if (!validDate(asOf) || !validDate(intraday?.asOf) || intraday.asOf < asOf ||
      !minuteAnchor(intraday.series?.sh000300, asOf)) return null;
  const series = {};
  for (const [symbol, item] of Object.entries(intraday.series)) {
    if (!text(item?.source) || !Array.isArray(item.days)) continue;
    const days = item.days.filter(d => validDate(d?.date) && d.date <= asOf);
    if (days.length) series[symbol] = { source: item.source, days };
  }
  return { asOf, series };
}

function slotOutcome(symbol, date, intraday, confirmedAt) {
  if (!validDate(intraday?.asOf) || intraday.asOf < date) return;
  const series = intraday.series?.[symbol];
  const day = minuteAnchor(series, date);
  if (!day) return;
  const { prices, afternoonOpen } = day;
  // Do not attribute the midday gap to the 13:00–15:00 forecast.
  const returns = [prices[18] / prices[0] - 1, prices[24] / prices[18] - 1,
    positive(afternoonOpen) ? prices[48] / afternoonOpen - 1 : null];
  return { date, source: series.source, confirmedAt, returns };
}

const validResult = n => Number.isFinite(n) && n > -1;
const confirmed = (entry, date) => validDate(entry?.date) && entry.date > date && text(entry.source) &&
  Date.parse(entry.confirmedAt) >= at(entry.date, "17:15");

const outcomeFile = (dir, batch) => join(dir, id(batch) + ".outcomes.json");

export function loadOutcomes(dir, batch) {
  const file = outcomeFile(dir, batch);
  const saved = existsSync(file) ? read(file) : {};
  const issued = new Set(batch.signals.map(s => s.symbol));
  for (const [symbol, { price, slots: result }] of Object.entries(saved)) {
    if (!issued.has(symbol) || (!price && !result) ||
        (price && (!confirmed(price, batch.date) || !validResult(price.actualReturn))) ||
        (result && (batch.h !== 1 || !confirmed(result, batch.date) || result.date !== batch.ref ||
          !Array.isArray(result.returns) || result.returns.length !== 3 ||
          result.returns.some(v => v !== null && !validResult(v))))) {
      throw Error("个股结算记录异常 " + id(batch));
    }
  }
  return saved;
}

function settle(dir, batch, days, months, intraday, now) {
  const saved = loadOutcomes(dir, batch);
  const dates = calendar(batch, days, months, now.getTime());
  if (!dates) return saved;
  let changed = false;
  for (const { symbol, slots: calls = [] } of batch.signals) {
    const prior = saved[symbol] ?? {};
    if (!prior.price) {
      const price = priceOutcome(batch.h, symbol, dates, days, months, now.toISOString());
      if (price) { prior.price = price; changed = true; }
    }
    // A forecast for a particular shichen is void on a different calendar day.
    if (batch.ref === dates[1] && !prior.slots && calls.some(s => s.p !== null)) {
      const result = slotOutcome(symbol, batch.ref, intraday, now.toISOString());
      if (result) { prior.slots = result; changed = true; }
    }
    if (prior.price || prior.slots) saved[symbol] = prior;
  }
  if (changed) {
    const file = outcomeFile(dir, batch);
    const tmp = file + "." + randomUUID() + ".tmp";
    writeFileSync(tmp, JSON.stringify(saved), { flag: "wx", mode: 0o600 });
    renameSync(tmp, file);
  }
  return saved;
}

// The daily ML journal shares the same issuance window and settlement rules.
export const listed = symbol => stocks.has(symbol);
export { complete, eligible, id, probability, settle, text };

function counters() {
  return Object.fromEntries([...horizons, "slots"].map(h => [
    h, Array.from({ length: h === "slots" ? slots.length : modelCount }, () => ({ n: 0, hits: 0 })),
  ]));
}

function count(counter, p, actual) {
  if (p === null || actual == null) return;
  counter.n++;
  counter.hits += Number((p >= 0.5) === (actual > 0));
}

function* forecasts(dir) {
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    if (!f.name.endsWith(".json") || f.name.endsWith(".outcomes.json")) continue;
    if (!f.isFile()) throw Error("个股存档路径异常");
    const batch = read(join(dir, f.name));
    if (!validForecast(batch) || f.name !== id(batch) + ".json") throw Error("个股首发记录异常 " + f.name);
    yield batch;
  }
}

// Both training and model comparison use exactly the same immutable calls.
// A null root requests an empty public replay without any local feedback.
export function researchCalls(root, asOf) {
  const calls = new Map(horizons.map(h => [h, new Map()]));
  if (root === null) return calls;
  for (const { date, h, ref, signals } of forecasts(researchDir(root))) {
    if (date >= asOf) continue;
    for (const { symbol, models, estimate } of signals) {
      calls.get(h).set(date + "/" + symbol, { ref, models, estimate });
    }
  }
  return calls;
}

export function recordResearch(root, panels, days, months, intraday, now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw Error("个股复盘时钟无效");
  const dir = researchDir(root);
  mkdirSync(dir, { recursive: true });
  capture(dir, panels, days, months, now);
  const summary = Object.fromEntries([...stocks].map(symbol => [symbol, counters()]));
  for (const batch of forecasts(dir)) {
    const outcomes = settle(dir, batch, days, months, intraday, now);
    for (const { symbol, models, slots: calls } of batch.signals) {
      const row = summary[symbol], outcome = outcomes[symbol];
      if (outcome?.price) models.forEach((m, i) => count(row[batch.h][i], m.p, outcome.price.actualReturn));
      if (outcome?.slots) calls.forEach((s, i) => count(row.slots[i], s.p, outcome.slots.returns[i]));
    }
  }
  return summary;
}
