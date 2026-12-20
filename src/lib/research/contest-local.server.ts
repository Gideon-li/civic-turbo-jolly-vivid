import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hasLocalArchive } from "./forecast-archive.server.ts";
import { marketClock } from "./history-data.ts";
import type { Calendar, Period } from "./contest.ts";
import type report from "./contest-20261218.json";
import type fitted from "./contest-weights.json";
import type {Individual,Totals} from "./individual.ts";
import type {Slot} from "./shichen.ts";
import frozen from "./individual-snapshot.json" with {type:"json"};
import boostReport from "./boost-snapshot.json" with {type:"json"};
import type {BoostSnapshot} from "./boost.ts";

type Research={asOf:string;next:string;minuteAsOf:string|null;index:Slot[];
  panels:Record<string,{periods:Individual[];slots:Slot[]}>};
const fixed=frozen as unknown as Research;
type RecordRow = {h:Period;date:string;ref:string;recordedAt:string;count:number;resolved:number;
  accuracy:(number|null)[];top10:(number|null)[];top20:(number|null)[]};
type Snapshot = {summary:typeof report;weights:typeof fitted.weights;charts:Calendar;records:RecordRow[];updated:string;
  research?:Research; actual?:Record<string,Record<string,Totals[]>>};
const run=promisify(execFile);
const state=globalThis as typeof globalThis & {contestJob?:Promise<void>;contestFailed?:boolean;boostFailed?:boolean};
const data=(name:string)=>join(process.cwd(),".local","contest",name);
function boostSnapshot():BoostSnapshot|null {
  if(!hasLocalArchive()) return boostReport as unknown as BoostSnapshot;
  if(!existsSync(data("boost.json"))) return null;
  try {
    const b=JSON.parse(readFileSync(data("boost.json"),"utf8")) as BoostSnapshot;
    if(b.version==="B1"&&b.periods.length===3&&b.periods.every(p=>p.date===b.asOf&&p.signals.length)) return b;
  } catch { /* A malformed ML archive must not break the other experiments. */ }
  return null;
}
function snapshot(): Snapshot|null {
  if(!hasLocalArchive()||!existsSync(data("snapshot.json"))) return null;
  const value=JSON.parse(readFileSync(data("snapshot.json"),"utf8")) as Snapshot;
  if(value.summary.version!=="A1"||value.summary.results.length!==5||!Array.isArray(value.records))
    throw Error("多模型记录无效");
  return value;
}

// Runs only in the managed local close task. Browser requests cannot execute scripts.
export async function refreshContest() {
  if(!hasLocalArchive()) return;
  if(state.contestJob) return state.contestJob;
  const {date,minutes}=marketClock();
  const session = ![0,6].includes(new Date(date).getUTCDay());
  const previous=snapshot();
  const ready=previous&&boostSnapshot()?.asOf===previous.summary.asOf;
  if(ready&&previous?.research&&previous.summary.asOf===date&&previous.research.minuteAsOf===date) return;
  if(ready&&previous?.research&&(!session||minutes<17*60+15)&&previous.updated&&marketClock(new Date(previous.updated)).date===date) return;
  state.contestJob=(async()=>{
    state.contestFailed=false;
    try{
      const cli=(script:string,...args:string[])=>run(process.execPath,["--experimental-strip-types",join(process.cwd(),"scripts",script),...args],
        {windowsHide:true,timeout:script==="boost.mjs"?600000:240000,maxBuffer:2_000_000});
      await cli("contest-days.mjs");
      state.boostFailed=false;
      const boost=cli("boost.mjs","--capture").catch(()=>{
        state.boostFailed=true;
        console.warn("[contest] 机器学习更新未完成，保留上次结果。");
      });
      try {
        if(!existsSync(data("charts.json"))) return;
        for(const [script,...args] of [["contest-months.mjs"],["shichen-prices.mjs"],["contest.mjs","--capture"]]){
          try {
            await cli(script,...args);
          } catch (error) {
            if(script!=="shichen-prices.mjs") throw error;
            console.warn("[contest] 分钟行情未更新，继续校验日线。");
          }
        }
      } finally { await boost; }
    }catch{
      state.contestFailed=true;
      console.warn("[contest] 行情或排盘不完整，本机保留上一份结果。");
    }finally{state.contestJob=undefined;}
  })();
  return state.contestJob;
}

export function contestSnapshot(h:Period) {
  const local=hasLocalArchive(), store=snapshot();
  const result=store?.summary.results.find(r=>r.h===h);
  const b=typeof h==="number"?boostSnapshot():null;
  const boost=b?.periods.find(p=>p.h===h)??null;
  const live=boost?b?.actual?.[boost.h]:null;
  const individual=Object.entries(store?.research?.panels??fixed.panels).flatMap(([symbol,panel])=>{
    const item=panel.periods.find(p=>p.h===h);
    if(!item||item.date!==(result?.date??fixed.panels[symbol]?.periods.find(p=>p.h===h)?.date)) return [];
    return [{symbol,scores:item.models.slice(3).map(m=>({p:m.p,n:m.n,hits:m.hits}))}];
  });
  return {individual,local,running:!!state.contestJob,failed:!!state.contestFailed,boost,boostFailed:!!state.boostFailed,
    boostLive:live?{n:live.n,hits:live.hits,dates:live.dates,issued:live.issued}:null,
    updated:store?.updated??null, asOf:store?.summary.asOf??null, result:result??null,
    weights:store?.weights[h]??null, chart:result?store?.charts[result.ref]??null:null,
    records:store?.records.filter(r=>r.h===h)??[]};
}

export function individualSnapshot(symbol:string){
  const store=snapshot(), report=store?.research??fixed;
  const panel=Object.hasOwn(report.panels,symbol)?report.panels[symbol]:null;
  const b=boostSnapshot();
  const boost=b?.periods.flatMap(p=>{
    const s=p.signals.find(v=>v.symbol===symbol);
    return s?[{...s,h:p.h,date:p.date,ref:p.ref,weights:p.weights,live:b.actual?.[p.h]?.bySymbol[symbol]??null}]:[];
  })??[];
  return {panel,boost,latest:report.asOf,next:report.next,minuteAsOf:report.minuteAsOf,index:report.index,
    actual:store?.actual?.[symbol]??null,local:!!store?.research,updated:store?.research?store.updated:null,
    running:!!state.contestJob,failed:!!state.contestFailed};
}
