// Eastmoney fqt=0. Only intraday changes are measured. Previous-day adjusted
// prices are not interchangeable with the historical unadjusted candles.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { CALIBRATION_UNIVERSE } from "../src/lib/research/calibration-universe.ts";
import { marketClock } from "../src/lib/research/history-data.ts";

const INDEX = "sh000300";
const SOURCE = "东方财富 · 5 分钟不复权";
const SYMBOLS = [INDEX, ...CALIBRATION_UNIVERSE.map(stock => stock.symbol)];
const SECONDS = 1000;
const positive = v => Number.isFinite(v) && v > 0;
const tradingDate = date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
  && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date
  && ![0, 6].includes(new Date(date).getUTCDay());

// 09:35...11:30, 13:05...15:00 (Shanghai). The gaps are not filled.
const ends = Array.from({length: 48}, (_, i) => {
  const minutes = (i < 24 ? 575 : 665) + i * 5;
  return new Date(minutes * 60_000).toISOString().slice(11, 16);
});

function decode(date, rows) {
  if (rows.length !== ends.length) return null;
  const prices = [];
  let afternoonOpen;
  for (const [i, row] of rows.entries()) {
    const [stamp, ...fields] = row.split(",");
    const [open, close, high, low, volume] = fields.slice(0, 5).map(Number);
    if (stamp !== date + " " + ends[i] || ![open, close, high, low, volume].every(positive)
        || low > Math.min(open, close) || high < Math.max(open, close)) return null;
    if (i === 0) prices.push(open);
    if (i === 24) afternoonOpen = open;
    prices.push(close);
  }
  return { date, prices, afternoonOpen };
}

function validateAnchor(day, bar) {
  // The most recent forward-adjusted daily candle has no future adjustments.
  // Tolerate at most one cent of rounding between providers.
  if (!bar || bar.date !== day.date || ![bar.open,bar.close].every(positive)
      || Math.abs(day.prices[0] - bar.open) > .0100001
      || Math.abs(day.prices[48] - bar.close) > .0100001) throw Error("最新开收盘价与日线不一致");
}

export function parseMinutes(symbol, payload, daily) {
  const {data} = payload ?? {};
  if (!SYMBOLS.includes(symbol) || payload?.rc !== 0 || data?.code !== symbol.slice(2)
      || data.market !== Number(symbol.startsWith("sh")) || !Array.isArray(data.klines))
    throw Error("分钟行情标的、市场或格式异常");
  const asOf = daily[INDEX].asOf;
  const dates = new Set(daily[INDEX].bars.map(b => b.date));
  const own = new Set(daily[symbol].bars.map(b => b.date));
  const groups = new Map();
  for (const line of data.klines) {
    if (typeof line !== "string") throw Error("分钟行情数据无效");
    const date = line.slice(0,10);
    if (!tradingDate(date)) throw Error("分钟行情日期无效");
    if (date > asOf || !dates.has(date) || !own.has(date)) continue;
    if (!groups.has(date)) groups.set(date, []);
    groups.get(date).push(line);
  }
  const days = [...groups.keys()].sort().map(date => decode(date, groups.get(date))).filter(Boolean);
  if (days.at(-1)?.date !== asOf) throw Error("最新交易日缺少完整 48 根 K 线");
  validateAnchor(days.at(-1), daily[symbol].bars.at(-1));
  return days;
}

async function eastmoney(symbol, daily) {
  const market = Number(symbol.startsWith("sh"));
  const url = "https://push2his.eastmoney.com/api/qt/stock/kline/get?fields1=f1,f2,f3,f4,f5,f6"
    + "&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=5&fqt=0"
    + "&secid=" + market + "." + symbol.slice(2) + "&lmt=4800&end=20500101";
  const res = await fetch(url, {
    headers: { Referer: "https://quote.eastmoney.com/", "User-Agent": "Mozilla/5.0 HengyanResearch" },
    signal: AbortSignal.timeout(8 * SECONDS),
  });
  if (!res.ok) throw Error("HTTP " + res.status);
  return parseMinutes(symbol, await res.json(), daily);
}

function priorSeries(previous, asOf) {
  if (previous === null) return {};
  if (!tradingDate(previous?.asOf) || previous.asOf > asOf ||
      previous.series?.[INDEX]?.days?.at(-1)?.date !== previous.asOf) throw Error("分钟快照日期异常或倒退");
  for (const [symbol, series] of Object.entries(previous.series)) {
    if (!SYMBOLS.includes(symbol) || series?.source !== SOURCE || !Array.isArray(series.days)) throw Error("分钟快照标的异常");
    let last = "";
    for (const d of series.days) {
      if (!tradingDate(d?.date) || d.date <= last || d.date > previous.asOf || !positive(d.afternoonOpen) ||
          !Array.isArray(d.prices) || d.prices.length !== 49 || !Array.from(d.prices).every(positive))
        throw Error("分钟快照记录异常 " + symbol);
      last = d.date;
    }
  }
  return {...previous.series};
}

export async function collectMinutes(daily, previous, now = new Date(), load = eastmoney) {
  const asOf = daily?.[INDEX]?.asOf;
  const clock = marketClock(now);
  if (!tradingDate(asOf) || asOf > clock.date || (asOf === clock.date && clock.minutes < 17 * 60 + 15)
      || daily[INDEX].stale || daily[INDEX].bars.at(-1)?.date !== asOf) throw Error("指数日线无效或尚未收盘");
  const series = priorSeries(previous, asOf);
  const current = s => series[s]?.days.at(-1)?.date === asOf;
  const aligned = s => daily[s]?.asOf === asOf && !daily[s].stale && daily[s].bars.at(-1)?.date === asOf;
  const deadline = Date.now() + 110 * SECONDS;
  for (let pass = 0; pass < 3; pass++) {
    const queue = SYMBOLS.filter(s => !current(s) && aligned(s)).values();
    async function worker() {
      for (const symbol of queue) {
        if (Date.now() > deadline) break;
        try {
          const incoming = await load(symbol, daily);
          const days = new Map(series[symbol]?.days.map(d => [d.date, d]));
          // Keep the first complete historical observation; append newly seen dates.
          for (const day of incoming) if (!days.has(day.date)) days.set(day.date, day);
          series[symbol] = { source: SOURCE, days: [...days.values()].sort((a,b) => a.date.localeCompare(b.date)) };
        } catch (error) {
          if (pass === 2) console.warn(symbol, error.message);
        }
        if (load === eastmoney) await sleep(550 + pass * 300);
      }
    }
    await Promise.all([worker(),worker(),worker()]);
    if (SYMBOLS.every(s => current(s) || !aligned(s)) || Date.now() > deadline) break;
  }
  for (const symbol of SYMBOLS.filter(current)) validateAnchor(series[symbol].days.at(-1), daily[symbol]?.bars.at(-1));
  if (!current(INDEX) || SYMBOLS.filter(current).length - 1 < Math.ceil(CALIBRATION_UNIVERSE.length * 0.8))
    throw Error("沪深 300 或当日完整个股覆盖不足，保留原有分钟快照");
  return { asOf, series };
}

async function main() {
  const dir = new URL("../.local/contest/", import.meta.url);
  const file = new URL("intraday.json", dir);
  const latest = (await readdir(dir)).filter(s => /^days-\d{4}-\d\d-\d\d\.json$/.test(s)).sort().at(-1);
  if (!latest) throw Error("请先获取日线");
  const daily = JSON.parse(await readFile(new URL(latest,dir), "utf8"));
  const previous = await readFile(file,"utf8").then(JSON.parse).catch(e => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
  const data = await collectMinutes(daily, previous);
  const tmp = new URL("../shichen/" + randomUUID() + ".tmp", dir);
  await mkdir(new URL(".", tmp), {recursive: true});
  await writeFile(tmp, JSON.stringify(data), {flag:"wx"});
  await rename(tmp, file);
  const live = SYMBOLS.filter(s => data.series[s]?.days.at(-1)?.date === data.asOf).length - 1;
  console.log(data.asOf, SOURCE, "沪深 300 与 " + live + " 只个股完整");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
