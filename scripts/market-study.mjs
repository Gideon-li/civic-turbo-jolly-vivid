// Rebuild model comparisons from snapshots or the latest complete provider data.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { UNIVERSE } from "../src/lib/research/universe.ts";
import { buildAdaptiveForecast } from "../src/lib/research/forecast.ts";
import { loadHistory } from "../src/lib/research/history.server.ts";
import { studyMarket } from "../src/lib/research/market-study.ts";
import { tradeStudy } from "../src/lib/research/trade-study.ts";
import { benchmark } from "../src/lib/research/prediction.server.ts";

const offline = process.argv.includes("--offline");
const dir = new URL("../.local/wf-audit/", import.meta.url);
await mkdir(dir, { recursive: true });
const stocks = UNIVERSE.filter(s => s.board !== "港股");
const symbols = [...new Set([...stocks.map(s => s.symbol), ...stocks.map(s => benchmark[s.board])])];
const map = new Map();
const queue = symbols.values();
async function worker() {
  for (const symbol of queue) {
    const data = offline ? JSON.parse(await readFile(new URL(symbol+".json",dir),"utf8")) : await loadHistory(symbol);
    if (data.stale || !data.bars.length || data.asOf !== data.bars.at(-1).date) throw Error(symbol + " 需要新鲜完整日线");
    map.set(symbol,data.bars);
  }
}
await Promise.all([worker(),worker(),worker()]);
const index = map.get("sh000300");
const asOf = index.at(-1).date;
const inputs = stocks.map(({ symbol, industry, board }) => {
  const bars = map.get(symbol), indexBars = map.get(benchmark[board]);
  if (bars.at(-1).date !== asOf || indexBars.at(-1).date !== asOf) throw Error(symbol+" 日期不一致");
  return { symbol, industry, bars, report: buildAdaptiveForecast(bars,indexBars) };
});
const { current, results, signals } = studyMarket(index,inputs,stocks.length);
if (!current) throw Error("市场样本不足");
function summary(history) {
  const n = history.length;
  const measure = (key) => {
    const bullish = history.filter(r => r[key] >= 0.5);
    return {
      accuracy: n ? history.filter(r => (r[key]>=0.5) === r.up).length/n : null,
      brier: n ? history.reduce((sum,r)=> sum+(r[key]-Number(r.up))**2,0)/n : null,
      bullish: bullish.length, precision: bullish.length ? bullish.filter(r=>r.up).length / bullish.length : null,
    };
  };
  const picks = history.filter(r => r.selected);
  return {
    n, dates: new Set(history.map(r=>r.date)).size,
    nonUp: n ? history.filter(r => !r.up).length / n : null,
    models: ["p","calibrated","market","mood","context"].map(measure),
    count: picks.length, hits: picks.filter(r=>r.up).length,
    signalDates: new Set(picks.map(r=>r.date)).size,
    nearDates: new Set(history.filter(r=>r.p >= 0.55).map(r=>r.date)).size,
    lastOrigin: history.at(-1)?.date,
    near: history.filter(r=>r.p>=0.55).length, nearHits: history.filter(r=>r.p>=0.55 && r.up).length,
    trades: tradeStudy(history.map(({symbol,t,h,selected}) => ({symbol,bars:map.get(symbol),t,h,selected}))),
  };
}
const report = { asOf, stocks: stocks.length, horizons: results.map(({h,history}) => {
  const dates = [...new Set(history.map(r=>r.date))].sort();
  const cutoff = dates[Math.floor(dates.length/2)];
  return { h, from: dates[0], cutoff, all: summary(history), recent: summary(history.filter(r=>r.date>=cutoff)) };
}) };
await writeFile(new URL("market-training.jsonl",dir), results.flatMap(r=>r.history).map(r=>JSON.stringify(r)).join("\n")+"\n");
await writeFile(new URL("market-study.json",dir), JSON.stringify(report,null,2)+"\n");
for (const r of report.horizons) {
  console.log(r.h, "signals", signals.filter(s=>s.h===r.h && s.selected).length);
  for (const s of [r.all, r.recent]) console.log(s.n,s.models.map(m=>[m.accuracy.toFixed(4),m.brier.toFixed(5)]),
    "55%",s.nearHits,s.near,"selected",s.hits,s.count,"net",s.trades.selected.net);
}
