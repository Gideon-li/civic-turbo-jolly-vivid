import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hasLocalArchive } from "./forecast-archive.server.ts";
import { marketClock } from "./history-data.ts";
import type { Calendar, Period } from "./contest.ts";
import type report from "./contest-20261218.json";
import type fitted from "./contest-weights.json";

type RecordRow = {h:Period;date:string;ref:string;recordedAt:string;count:number;resolved:number;
  accuracy:(number|null)[];top10:(number|null)[];top20:(number|null)[]};
type Snapshot = {summary:typeof report;weights:typeof fitted.weights;charts:Calendar;records:RecordRow[];updated:string};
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
  if(previous&&previous.summary.asOf===date) return;
  if(previous&&(!session||minutes<17*60+15)&&previous.updated&&marketClock(new Date(previous.updated)).date===date) return;
  state.contestJob=(async()=>{
    state.contestFailed=false;
    try{
      for(const [script,...args] of [["contest-days.mjs"],["contest-months.mjs"],["contest.mjs","--capture"]]){
        await run(process.execPath,["--experimental-strip-types",join(process.cwd(),"scripts",script),...args],
          {windowsHide:true,timeout:240000,maxBuffer:2_000_000});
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
  return {local,running:!!state.contestJob,failed:!!state.contestFailed,
    updated:store?.updated??null, asOf:store?.summary.asOf??null, result:result??null,
    weights:store?.weights[h]??null, chart:result?store?.charts[result.ref]??null:null,
    records:store?.records.filter(r=>r.h===h)??[]};
}
