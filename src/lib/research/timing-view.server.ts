import { CALIBRATION_UNIVERSE as stocks } from "./calibration-universe.ts";
import { calibrationInputs } from "./calibration-view.server.ts";
import { hasLocalArchive } from "./forecast-archive.server.ts";
import { marketClock, closeWindow } from "./history-data.ts";
import { loadMarketIntel } from "./market-intel.server.ts";
import { flowPanel } from "./timing-flow.server.ts";
import { timingIntel, type TimingIntel } from "./timing-intel.ts";
import { updateTiming, readTiming, type TimingDay } from "./timing-log.server.ts";
import { limitAlert, timingSessions, TIMING_VERSION, type TimingSession } from "./timing.ts";

type Inputs = Awaited<ReturnType<typeof calibrationInputs>>;
type Panel = Awaited<ReturnType<typeof flowPanel>>;

export function timingResults({view,histories,index}:Inputs, panel:Panel) {
  const included = new Set(view.horizons[0]?.rows.map(r=>r.symbol));
  const aligned = stocks.flatMap(({symbol,industry})=>{
    const history = histories.get(symbol);
    if (!history || history.stale || history.asOf !== view.asOf || !included.has(symbol)) return [];
    return [{symbol,industry,bars:history.bars}];
  });
  if (!view.asOf || index.at(-1)?.date !== view.asOf) return null;
  return timingSessions(index,aligned,stocks.length,panel,true).get(view.asOf) ?? null;
}

export function timingDay(inputs:Inputs, session:TimingSession|null, intel:TimingIntel, now:Date):TimingDay|null {
  const {date,minutes} = marketClock(now);
  if (!session || date !== session.date || date !== inputs.view.asOf || minutes < 17 * 60 + 15 ||
      inputs.view.horizons.map(p=>p.h).sort().join(",") !== "1,3,5") return null;
  const version = TIMING_VERSION, recordedAt = now.toISOString();
  const signals = new Map(session.signals.map(r=>[r.symbol,r]));
  const alert = limitAlert(intel);
  const calls = inputs.view.horizons.flatMap(({h,rows})=>rows.flatMap(({symbol,raw})=>{
    const signal = signals.get(symbol);
    if (!signal) return [];
    return [{symbol, asOf:date, recordedAt, version, source:inputs.histories.get(symbol)!.source, horizon:h,
      upProbability:raw, expectedReturn:null, market:session.market, sector:signal.sector, flow:signal.flow, alert}];
  }));
  if (calls.length !== signals.size*3 || !calls.length ||
      new Set(calls.map(c=>c.symbol+"/"+c.horizon)).size !== calls.length) return null;
  return {asOf:date, version, recordedAt, intel, calls};
}

async function analyze() {
  const intelJob = loadMarketIntel().catch(()=>null);
  const inputs = await calibrationInputs();
  const {view,histories} = inputs;
  const panel:Panel = view.asOf ? await flowPanel(view.asOf) : new Map();
  const session = timingResults(inputs,panel);
  const snapshot = await intelJob;
  const now = new Date();
  const intel = timingIntel(snapshot,view.asOf ?? "",now);
  const local = hasLocalArchive();
  let failed = false;
  if (local) {
    try { updateTiming(timingDay(inputs,session,intel,now),histories,now); }
    catch { failed = true; console.warn("[timing] 择时预测归档未完成。"); }
  }
  const horizons = view.horizons.map(({h,rows})=>({h,quotes:rows.map(({symbol,raw})=>({symbol,raw}))}));
  return {local,failed,session,intel,alert:limitAlert(intel),horizons,asOf:view.asOf,
    total:stocks.length,available:view.count,computed:now.toISOString()};
}

type Result = Awaited<ReturnType<typeof analyze>>;
type Job = {window:number;local:boolean;done:boolean;expires:number;value:Promise<Result>};
const scope = globalThis as typeof globalThis & { timingJob?:Job };

function scan() {
  const local = hasLocalArchive();
  const cached = scope.timingJob;
  if (cached?.local===local && cached.window===closeWindow() && cached.expires>Date.now()) return cached;
  const job:Job = {window:closeWindow(),local,done:false,expires:Infinity,value:analyze()};
  scope.timingJob = job;
  void job.value.then(data=>{
    job.done = true;
    const partial = !data.session || data.available < stocks.length || data.failed;
    job.expires = Date.now() + (partial ? 60_000 : 300_000);
  },()=>{job.done = true; job.expires = Date.now()+15_000;});
  return job;
}

export const loadTiming = () => scan().value;
export async function timingStatus() {
  const state = scan();
  return state.local && !state.done ? null : await state.value;
}

export async function timingJournal() {
  if (!hasLocalArchive()) return {local:false,pending:false,failed:false,days:[]};
  const state = scan();
  const data = state.done ? await state.value.catch(()=>null) : null;
  return {local:true,pending:!state.done,failed:state.done && (!data || data.failed || !data.session),days:readTiming()};
}
