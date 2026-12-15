// Generate aggregate diagnostics only. Historical input and output stay local.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { CALIBRATION_UNIVERSE as stocks } from "../src/lib/research/calibration-universe.ts";
import { buildAdaptiveForecast } from "../src/lib/research/forecast.ts";
import { loadHistory } from "../src/lib/research/history.server.ts";
import { benchmark } from "../src/lib/research/prediction.server.ts";
import { calibrate, observations, CALIBRATION_VERSION, RAW_FLOOR, CALIBRATED_FLOOR } from "../src/lib/research/probability-calibration.ts";
import { evaluateCalibration } from "../src/lib/research/calibration-report.ts";

const offline = process.argv.includes("--offline");
const dir = new URL("../.local/wf-audit/", import.meta.url);
await mkdir(dir, { recursive: true });
const symbols = [...new Set(stocks.flatMap(s => [s.symbol, benchmark[s.board]]))];
const bars = new Map();
const sources = {};
const queue = symbols.values();
async function worker() {
  for (const symbol of queue) {
    const data = offline ? JSON.parse((await readFile(new URL(symbol+".json",dir),"utf8")).replace(/^\uFEFF/,"")) : await loadHistory(symbol);
    if (data.stale || !data.bars.length || data.asOf !== data.bars.at(-1).date) throw Error(symbol+" 缺少完整日线");
    bars.set(symbol, data.bars);
    sources[data.source] = (sources[data.source] ?? 0) + 1;
  }
}
await Promise.all([worker(),worker(),worker()]);
const asOf = bars.get("sh000300").at(-1).date;
for (const [symbol, series] of bars) {
  if (series.at(-1).date !== asOf) throw Error(symbol + " 收盘日不统一");
}
const inputs = stocks.map(({symbol, added, board}) => {
  const report = buildAdaptiveForecast(bars.get(symbol), bars.get(benchmark[board]));
  if (report.horizons.some(h => h.status !== "ready")) throw Error(symbol+" 样本不足");
  return {symbol, added, report};
});
const horizons = [1,3,5].map(h => {
  const labels = inputs.flatMap(s => observations(s.symbol,s.added,s.report,h));
  const {history,fit} = calibrate(labels, asOf);
  if (!fit || !history.length) throw Error("校准样本不足");
  const dates = [...new Set(history.map(s => s.date))].sort();
  const cutoff = dates[Math.floor(dates.length / 2)];
  function evaluate(rows) {
    const full = evaluateCalibration(rows,bars);
    const recent = evaluateCalibration(rows.filter(s => s.date >= cutoff),bars);
    console.log(h, rows.some(s => s.added) ? (rows.some(s => !s.added) ? "all" : "new") : "base", full.n,
      ...[full.raw,full.calibrated,full.raw55,full.picks].map(m => [m.brier,m.precision,m.coverage,m.net15].map(x => x?.toFixed(5) ?? "-").join("/")));
    return {full,recent};
  }
  return {h, cutoff, fit, all:evaluate(history), original:evaluate(history.filter(s=>!s.added)), added:evaluate(history.filter(s=>s.added))};
});
const output = {asOf, version:CALIBRATION_VERSION, rawFloor:RAW_FLOOR, calibratedFloor:CALIBRATED_FLOOR,
  sources:Object.fromEntries(Object.entries(sources).sort()), stocks:stocks.length, added:stocks.filter(s=>s.added).length, horizons};
await writeFile(new URL("calibration.json",dir), JSON.stringify(output,(_,v) => typeof v === "number" ? +v.toFixed(9) : v,2)+"\n");
