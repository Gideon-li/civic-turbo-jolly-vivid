// Generate aggregate diagnostics only. Historical input and output stay local.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { CALIBRATION_UNIVERSE as stocks } from "../src/lib/research/calibration-universe.ts";
import { buildAdaptiveForecast } from "../src/lib/research/forecast.ts";
import { loadHistory } from "../src/lib/research/history.server.ts";
import { benchmark } from "../src/lib/research/prediction.server.ts";
import { observations } from "../src/lib/research/probability-calibration.ts";
import { timingSessions, TIMING_VERSION } from "../src/lib/research/timing.ts";
import { flowPanel } from "../src/lib/research/timing-flow.server.ts";
import { evaluateTiming } from "../src/lib/research/timing-report.ts";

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
const flowFile = new URL("timing-flow-"+asOf.replaceAll("-","")+".json", dir);
const panel = offline ? new Map(Object.entries(JSON.parse(await readFile(flowFile,"utf8")))) : await flowPanel(asOf);
if (panel.size < 0.8*stocks.length) throw Error("可核实资金样本过少");
if (!offline) console.log("使用本次请求的最新资金数据，保留原有离线快照。");
const sessions = timingSessions(bars.get("sh000300"),stocks.map(s=>({...s,bars:bars.get(s.symbol)})),stocks.length,panel);
const horizons = [1,3,5].map(h => {
  const labels = inputs.flatMap(s=>observations(s.symbol,s.added,s.report,h));
  const rows = labels.flatMap(r=>{
    const session = sessions.get(r.date);
    const own = session?.signals.find(m=>m.symbol===r.symbol);
    if (!session || !own) return [];
    return [{...r,market:session.market,sector:own.sector,flow:own.flow,reasons:session.reasons}];
  });
  const comparable = rows.filter(r=>r.flow!==null);
  function periods(set) {
    const dates = [...new Set(set.map(r=>r.date))].sort();
    if (!dates.length) throw Error("没有有效择时样本");
    const cutoff = dates[Math.floor(dates.length/2)];
    return {full:evaluateTiming(set,bars),recent:evaluateTiming(set.filter(r=>r.date>=cutoff),bars)};
  }
  const price = periods(rows);
  const matched = periods(comparable);
  const funds = periods(comparable.map(r=>({...r,industryPass:r.sector,sector:r.sector && r.flow})));
  for(const [kind,report] of Object.entries({price,matched,funds})) {
    for (const r of [report.full,report.recent]) console.log(h,kind,r.from,r.n,r.sector.count,
      ...[r.baseline,r.market,r.sector].map(s=>[s.precision,s.net15].map(x=>x?.toFixed(4)??"-").join("/")));
  }
  return {h,omitted:labels.length-rows.length,price,matched,funds};
});
const output = { asOf, version:TIMING_VERSION, stocks:stocks.length, flows:panel.size,
  sources:Object.fromEntries(Object.entries(sources).sort()),horizons };
await writeFile(new URL("timing.json",dir), JSON.stringify(output,(_,v)=>typeof v==="number"?+v.toFixed(9):v,2)+"\n");
