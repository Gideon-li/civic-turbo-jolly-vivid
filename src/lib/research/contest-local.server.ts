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

type Research={asOf:string;next:string;minuteAsOf:string|null;index:Slot[];
  panels:Record<string,{periods:Individual[];slots:Slot[]}>};
const fixed=frozen as unknown as Research;
type RecordRow = {h:Period;date:string;ref:string;recordedAt:string;count:number;resolved:number;
  accuracy:(number|null)[];top10:(number|null)[];top20:(number|null)[]};
type Snapshot = {summary:typeof report;weights:typeof fitted.weights;charts:Calendar;records:RecordRow[];updated:string;
  research?:Research; actual?:Record<string,Record<string,Totals[]>>};
const run=promisify(execFile);
const state=globalThis as typeof globalThis & {contestJob?:Promise<void>;contestFailed?:boolean};
const data=(name:string)=>join(process.cwd(),".local","contest",name);
function snapshot(): Snapshot|null {
  if(!hasLocalArchive()||!existsSync(data("snapshot.json"))) return null;
  const value=JSON.parse(readFileSync(data("snapshot.json"),"utf8")) as Snapshot;
  if(value.summary.version!=="A1"||value.summary.results.length!==5||!Array.isArray(value.records))
    throw Error("多模型记录无效");
  return value;
}

// Runs only in the managed local close task. Browser requests cannot execute scripts.
export async function refreshContest() {
  if(!hasLocalArchive()||!existsSync(data("charts.json"))) return;
  if(state.contestJob) return state.contestJob;
  const {date,minutes}=marketClock();
  const session = ![0,6].includes(new Date(date).getUTCDay());
  const previous=snapshot();
  if(previous?.research&&previous.summary.asOf===date&&previous.research.minuteAsOf===date) return;
  if(previous?.research&&(!session||minutes<17*60+15)&&previous.updated&&marketClock(new Date(previous.updated)).date===date) return;
  state.contestJob=(async()=>{
    state.contestFailed=false;
    try{
      for(const [script,...args] of [["contest-days.mjs"],["contest-months.mjs"],["shichen-prices.mjs"],["contest.mjs","--capture"]]){
        try {
          await run(process.execPath,["--experimental-strip-types",join(process.cwd(),"scripts",script),...args],
            {windowsHide:true,timeout:240000,maxBuffer:2_000_000});
        } catch (error) {
          if(script!=="shichen-prices.mjs") throw error;
          console.warn("[contest] 分钟行情未更新，继续校验日线。");
        }
      }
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
  const individual=Object.entries(store?.research?.panels??fixed.panels).flatMap(([symbol,panel])=>{
    const item=panel.periods.find(p=>p.h===h);
    if(!item||item.date!==(result?.date??fixed.panels[symbol]?.periods.find(p=>p.h===h)?.date)) return [];
    return [{symbol,scores:item.models.slice(3).map(m=>({p:m.p,n:m.n,hits:m.hits}))}];
  });
  return {individual,local,running:!!state.contestJob,failed:!!state.contestFailed,
    updated:store?.updated??null, asOf:store?.summary.asOf??null, result:result??null,
    weights:store?.weights[h]??null, chart:result?store?.charts[result.ref]??null:null,
    records:store?.records.filter(r=>r.h===h)??[]};
}

export function individualSnapshot(symbol:string){
  const store=snapshot(), report=store?.research??fixed;
  const panel=Object.hasOwn(report.panels,symbol)?report.panels[symbol]:null;
  return {panel,latest:report.asOf,next:report.next,minuteAsOf:report.minuteAsOf,index:report.index,
    actual:store?.actual?.[symbol]??null,local:!!store?.research,updated:store?.research?store.updated:null,
    running:!!state.contestJob,failed:!!state.contestFailed};
}
