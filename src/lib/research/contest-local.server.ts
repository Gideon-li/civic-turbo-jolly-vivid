import { readFileSync, existsSync, statSync } from "node:fs";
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
import type {Coverage} from "./intel-features.ts";
import intelReport from "./intel-snapshot.json" with {type:"json"};
import regimeReport from "./regime-snapshot.json" with {type:"json"};
import type {RegimeSnapshot} from "./regime-race.ts";
import type {CapitalSnapshot} from "./capital-race.ts";
import type {ProfitSnapshot} from "./profit-race.ts";
import profitFixed from "./profit-snapshot.json" with {type:"json"};
import type {JointSnapshot} from "./joint-race.ts";
import jointFixed from "./joint-snapshot.json" with {type:"json"};
import type {ExitSnapshot} from "./exit-race.ts";
import exitFixed from "./exit-snapshot.json" with {type:"json"};
import type {SelectSnapshot} from "./select-race.ts";
import selectFixed from "./select-snapshot.json" with {type:"json"};
import type {CrossSnapshot} from "./cross-race.ts";
import crossFixed from "./cross-snapshot.json" with {type:"json"};
import type {Difference} from "./model-difference.ts";
import capitalReport from "./capital-snapshot.json" with {type:"json"};
import differenceText from "./difference-snapshot.json?raw";
type Comparison={asOf:string;chartVersion:string;results:{h:Period;date:string;ref:string;charts:Difference;technical:Difference;
  stocks:Record<string,Difference>}[]};
let savedDifference:{stamp:number;value:Comparison}|undefined;
type IntelSnapshot=Omit<BoostSnapshot,"version">&{version:"B2";coverage:Coverage;warnings:string[]};

type Research={asOf:string;chartVersion:string;next:string;minuteAsOf:string|null;index:Slot[];
  panels:Record<string,{periods:Individual[];slots:Slot[]}>};
const fixed=frozen as unknown as Research;
type RecordRow = {h:Period;date:string;ref:string;recordedAt:string;count:number;resolved:number;
  accuracy:(number|null)[];top10:(number|null)[];top20:(number|null)[]};
type Snapshot = {summary:typeof report;weights:typeof fitted.weights;charts:Calendar;records:RecordRow[];updated:string;
  research?:Research;legacyRecords?:RecordRow[];actual?:Record<string,Record<string,Totals[]>>};
const run=promisify(execFile);
const state=globalThis as typeof globalThis & {contestJob?:Promise<void>;contestFailed?:boolean;boostFailed?:boolean;intelFailed?:boolean;
  regimeFailed?:boolean;capitalFailed?:boolean;crossFailed?:boolean;selectFailed?:boolean;profitFailed?:boolean;jointFailed?:boolean;intelTimer?:ReturnType<typeof setInterval>;intake?:Promise<void>;intakeSlot?:string};
const data=(name:string)=>join(process.cwd(),".local","contest",name);
const chartVersion="layered-v1";
let lastJoint:{stamp:number;report:JointSnapshot}|undefined;
function jointSnapshot():JointSnapshot|null {
  if(!hasLocalArchive())return jointFixed as unknown as JointSnapshot;
  try{
    const file=data("joint.json"),stamp=statSync(file).mtimeMs;
    if(lastJoint?.stamp===stamp)return lastJoint.report;
    const report=JSON.parse(readFileSync(file,"utf8")) as JointSnapshot & {chartVersion:string};
    if(report.version!=="C5"||report.chartVersion!==chartVersion||report.periods.length!==3||
      !report.periods.every((p,i)=>p.h===[1,3,5][i]&&p.date===report.asOf&&p.decision.date===p.date&&
        p.trials.length===6&&p.stocks.length>=96&&p.audit.market.n>0&&p.unchecked.days>0&&
        p.attribution.steps.length===4&&p.market>=0&&p.market<=1))return null;
    lastJoint={stamp,report};
    return report;
  }catch{return null;}
}
let lastExit:{stamp:number;report:ExitSnapshot}|undefined;
function exitSnapshot():ExitSnapshot|null {
  if(!hasLocalArchive())return exitFixed as unknown as ExitSnapshot;
  try{
    const file=data("exit.json"),stamp=statSync(file).mtimeMs;
    if(lastExit?.stamp===stamp)return lastExit.report;
    const report=JSON.parse(readFileSync(file,"utf8")) as ExitSnapshot & {chartVersion:string};
    if(report.version!=="C4"||report.chartVersion!==chartVersion||report.periods.length!==3||
      !report.periods.every((p,i)=>p.h===[1,3,5][i]&&p.date===report.asOf&&p.decision.date===p.date&&
        p.trials.length===10&&p.trials.every(t=>t.audit.bins.length&&t.stats.days>0)))return null;
    lastExit={stamp,report};
    return report;
  }catch{return null;}
}
let lastProfit:{stamp:number;report:ProfitSnapshot}|undefined;
function profitSnapshot():ProfitSnapshot|null {
  if(!hasLocalArchive())return profitFixed as unknown as ProfitSnapshot;
  try{
    const file=data("profit.json"),stamp=statSync(file).mtimeMs;
    if(lastProfit?.stamp===stamp)return lastProfit.report;
    const report=JSON.parse(readFileSync(file,"utf8")) as ProfitSnapshot & {chartVersion:string};
    if(report.chartVersion!==chartVersion)return null;
    if(report.version!=="C3"||report.periods.length!==3||!report.periods.every((p,i)=>
      p.h===[1,3,5][i]&&p.date===report.asOf&&p.signals.length>=96&&p.ranks.length===7&&
      p.candidates.length===7&&p.orders.length<=5&&p.reports.length===2&&
      p.reports.every(r=>r.books.length===4&&r.curve.length>=120)))return null;
    lastProfit={stamp,report};
    return report;
  }catch{return null;}
}
let lastSelect:{stamp:number;report:SelectSnapshot}|undefined;
function selectSnapshot():SelectSnapshot|null {
  if(!hasLocalArchive())return selectFixed as unknown as SelectSnapshot;
  try{
    const file=data("select.json"),stamp=statSync(file).mtimeMs;
    if(lastSelect?.stamp===stamp)return lastSelect.report;
    const report=JSON.parse(readFileSync(file,"utf8")) as SelectSnapshot & {chartVersion:string};
    if(report.chartVersion!==chartVersion)return null;
    if(report.version!=="C2"||report.periods.length!==3||!report.periods.every((p,i)=>
      p.h===[1,3,5][i]&&p.date===report.asOf&&p.signals.length>=96&&p.all.models.length===4&&
      p.all.shadow.length===4&&p.weights.length===6&&p.groups.length===5&&p.risk.length===2&&p.actual))return null;
    lastSelect={stamp,report};
    return report;
  }catch{return null;}
}
let lastCross:{stamp:number;report:CrossSnapshot}|undefined;
function crossSnapshot():CrossSnapshot|null {
  if(!hasLocalArchive())return crossFixed as unknown as CrossSnapshot;
  try{
    const file=data("cross.json"),stamp=statSync(file).mtimeMs;
    if(lastCross?.stamp===stamp)return lastCross.report;
    const report=JSON.parse(readFileSync(file,"utf8")) as CrossSnapshot & {chartVersion:string};
    if(report.chartVersion!==chartVersion)return null;
    if(report.version!=="C1"||report.periods.length!==3||!report.periods.every((p,i)=>
      p.h===[1,3,5][i]&&p.date===report.asOf&&p.signals.length>=96&&p.all.models.length===9&&
      p.weights.length===6&&p.omitted.length===6&&p.risk.length===2&&p.actual))return null;
    lastCross={stamp,report};
    return report;
  }catch{return null;}
}
function differencesSnapshot(){
  try {
    const local=hasLocalArchive(),file=data("difference.json");
    const stamp=local?statSync(file).mtimeMs:-1;
    if(savedDifference?.stamp===stamp)return savedDifference.value;
    const value=JSON.parse(local?readFileSync(file,"utf8"):differenceText) as Comparison;
    if(value.chartVersion!==chartVersion)return null;
    if(value.results.length!==5||!value.results.every(p=>p.charts?.labels.length===12&&p.technical?.labels.length===7&&p.stocks))return null;
    savedDifference={stamp,value};
    return value;
  } catch {return null;}
}
function capitalSnapshot():CapitalSnapshot|null {
  if(!hasLocalArchive())return capitalReport as unknown as CapitalSnapshot;
  try{
    const b=JSON.parse(readFileSync(data("capital.json"),"utf8")) as CapitalSnapshot;
    if(b.version==="B4"&&b.periods.length===3&&b.periods.every(p=>p.date===b.asOf&&p.signals.length&&
      p.comparison?.models.length===7&&p.risk?.length===2&&p.options?.length===3&&p.validated))return b;
  } catch { /* Keep the other studies available. */ }
  return null;
}
function regimeSnapshot():RegimeSnapshot|null {
  if(!hasLocalArchive()) return regimeReport as unknown as RegimeSnapshot;
  if(!existsSync(data("regime.json"))) return null;
  try {
    const b=JSON.parse(readFileSync(data("regime.json"),"utf8")) as RegimeSnapshot;
    if(b.version==="B3"&&b.periods.length===3&&[1,3,5].every(h=>b.periods.some(p=>
      p.h===h&&p.date===b.asOf&&p.state?.key&&p.allocations?.length===5&&p.weights?.length===10&&
      p.all?.all?.models?.length===13&&p.recent?.groups?.length===5&&p.signals.length&&
      p.signals.every(s=>s.probs.length===13&&typeof s.selected==="boolean")))) return b;
  } catch { /* A broken B3 report must not block the other models. */ }
  return null;
}
function intelSnapshot():IntelSnapshot|null {
  if(!hasLocalArchive()) return intelReport as unknown as IntelSnapshot;
  if(!existsSync(data("intel.json"))) return null;
  try {
    const b=JSON.parse(readFileSync(data("intel.json"),"utf8")) as IntelSnapshot;
    if(b.version==="B2"&&b.coverage?.detail&&b.periods.length===3&&
      b.periods.every(p=>p.date===b.asOf&&p.signals.length&&p.all.matched)) return b;
  } catch { /* Other competitions stay available during an archive failure. */ }
  return null;
}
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
  if(value.summary.chartVersion!==chartVersion||value.research?.chartVersion!==chartVersion)return null;
  if(value.summary.version!=="A1"||value.summary.results.length!==5||!Array.isArray(value.records))
    throw Error("多模型记录无效");
  return value;
}

// Poll before the 17:15 feature cutoff as well as after close. A late
// observation retains its actual timestamp and can enter the next run only.
function collectIntel() {
  if(!state.intake) state.intake=run(process.execPath,
    ["--experimental-strip-types",join(process.cwd(),"scripts","intel-collect.mjs")],
    {windowsHide:true,timeout:240000,maxBuffer:2_000_000}).then(()=>undefined)
    .finally(()=>{state.intake=undefined;});
  return state.intake;
}
function scheduleIntel() {
  if(state.intelTimer) return;
  const poll=()=>{
    const {date,minutes}=marketClock();
    const slot=[12*60,16*60+30].find(t=>minutes>=t&&minutes<t+40);
    if(slot===undefined||state.intakeSlot===date+"/"+slot) return;
    state.intakeSlot=date+"/"+slot;
    void collectIntel().catch(()=>console.warn("[contest] 盘中情报采集未完成，收盘后重试。"));
  };
  state.intelTimer=setInterval(poll,5*60_000);
  state.intelTimer.unref();
  poll();
}

// Runs only in the managed local close task. Browser requests cannot execute scripts.
export async function refreshContest() {
  if(!hasLocalArchive()) return;
  scheduleIntel();
  if(state.contestJob) return state.contestJob;
  const {date,minutes}=marketClock();
  const session = ![0,6].includes(new Date(date).getUTCDay());
  const previous=snapshot();
  const ready=previous&&boostSnapshot()?.asOf===previous.summary.asOf&&intelSnapshot()?.asOf===previous.summary.asOf&&
    regimeSnapshot()?.asOf===previous.summary.asOf&&differencesSnapshot()?.asOf===previous.summary.asOf&&
    capitalSnapshot()?.asOf===previous.summary.asOf&&crossSnapshot()?.asOf===previous.summary.asOf&&
    selectSnapshot()?.asOf===previous.summary.asOf&&profitSnapshot()?.asOf===previous.summary.asOf&&
    exitSnapshot()?.asOf===previous.summary.asOf&&jointSnapshot()?.asOf===previous.summary.asOf;
  if(ready&&previous?.research&&previous.summary.asOf===date&&previous.research.minuteAsOf===date) return;
  if(ready&&previous?.research&&(!session||minutes<17*60+15)&&previous.updated&&marketClock(new Date(previous.updated)).date===date) return;
  state.contestJob=(async()=>{
    state.contestFailed=false;
    try{
      const cli=(script:string,...args:string[])=>run(process.execPath,["--experimental-strip-types",join(process.cwd(),"scripts",script),...args],
        {windowsHide:true,timeout:args.includes("--intel")||args.includes("--regime")||script==="capital.mjs"||script==="cross.mjs"||script==="select.mjs"||script==="profit.mjs"||script==="joint.mjs"?1800000:script==="boost.mjs"?600000:240000,maxBuffer:2_000_000});
      await cli("contest-days.mjs");
      state.boostFailed=false;
      state.intelFailed=false;
      state.regimeFailed=false;
      state.capitalFailed=false;
      state.crossFailed=state.selectFailed=state.profitFailed=state.jointFailed=false;
      const boost=cli("boost.mjs","--capture").then(async()=>{
        try {
          await collectIntel();
          await cli("boost.mjs","--intel","--capture");
        } catch {
          state.intelFailed=state.regimeFailed=state.capitalFailed=state.crossFailed=state.selectFailed=state.profitFailed=state.jointFailed=true;
          console.warn("[contest] 情报来源或模型未更新，保留上次结果。");
          return;
        }
        try {
          await cli("boost.mjs","--regime","--capture");
        } catch {
          state.regimeFailed=true;
          console.warn("[contest] 分行情竞赛未更新，保留上次结果。");
        }
        try{
          await cli("capital-feed.mjs",...(existsSync(data("capital-feed.json"))?[]:["--backfill"]));
        }catch{
          state.capitalFailed=state.crossFailed=state.selectFailed=state.profitFailed=state.jointFailed=true;
          console.warn("[contest] 资金档案未更新，保留上次结果。");
          return;
        }
        try{await cli("cross.mjs","--capture");}
        catch{
          state.crossFailed=state.selectFailed=state.profitFailed=state.jointFailed=true;
          console.warn("[contest] 横截面选股未更新，保留上次结果。");
        }
        if(!state.crossFailed){
          try{await cli("profit.mjs","--capture");}
          catch{
            state.profitFailed=true;
            console.warn("[contest] 盈利竞赛未更新，保留上次结果。");
          }
          try{await cli("joint.mjs","--capture");}
          catch{
            state.jointFailed=true;
            console.warn("[contest] 市场联合未更新，保留上次结果。");
          }
          try{await cli("select.mjs","--capture");}
          catch{
            state.selectFailed=true;
            console.warn("[contest] 精选股票池未更新，保留上次结果。");
          }
        }
        try{await cli("capital.mjs","--capture");}
        catch{
          state.capitalFailed=true;
          console.warn("[contest] 资金行为竞赛未更新，保留上次结果。");
        }
      },()=>{
        state.boostFailed=state.intelFailed=state.regimeFailed=state.capitalFailed=state.crossFailed=state.selectFailed=state.profitFailed=state.jointFailed=true;
        console.warn("[contest] 机器学习更新未完成，保留上次结果。");
      });
      try {
        if(!existsSync(data("charts.json"))) return;
        for(const [script,...args] of [["contest-months.mjs"],["shichen-prices.mjs"],["contest.mjs","--capture"],["model-difference.mjs"]]){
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
  const news=typeof h==="number"?intelSnapshot():null;
  const intel=news?.periods.find(p=>p.h===h)??null;
  const checked=intel?news?.actual?.[intel.h]:null;
  const regimes=typeof h==="number"?regimeSnapshot():null;
  const regime=regimes?.periods.find(p=>p.h===h)??null;
  const funds=typeof h==="number"?capitalSnapshot():null;
  const capital=funds?.periods.find(p=>p.h===h)??null;
  const cross=typeof h==="number"?crossSnapshot():null;
  const comparison=differencesSnapshot()?.results.find(p=>p.h===h);
  const individual=Object.entries(store?.research?.panels??fixed.panels).flatMap(([symbol,panel])=>{
    const item=panel.periods.find(p=>p.h===h);
    if(!item||item.date!==(result?.date??fixed.panels[symbol]?.periods.find(p=>p.h===h)?.date)) return [];
    return [{symbol,scores:item.models.slice(3).map(m=>({p:m.p,n:m.n,hits:m.hits}))}];
  });
  return {individual,local,running:!!state.contestJob,failed:!!state.contestFailed,boost,boostFailed:!!state.boostFailed,
    profit:typeof h==="number"?profitSnapshot()?.periods.find(p=>p.h===h)??null:null,profitFailed:!!state.profitFailed,
    joint:typeof h==="number"?jointSnapshot()?.periods.find(p=>p.h===h)??null:null,jointFailed:!!state.jointFailed,
    exit:typeof h==="number"?exitSnapshot()?.periods.find(p=>p.h===h)??null:null,
    selection:typeof h==="number"?selectSnapshot()?.periods.find(p=>p.h===h)??null:null,selectFailed:!!state.selectFailed,
    cross:cross?.periods.find(p=>p.h===h)??null,crossOrigins:cross?.origins??null,crossFailed:!!state.crossFailed,
    comparison:comparison?{date:comparison.date,ref:comparison.ref,charts:comparison.charts,technical:comparison.technical}:null,
    capital,capitalFailed:!!state.capitalFailed,capitalSources:funds?.sources??[],capitalWarnings:funds?.warnings??[],
    capitalLive:capital?funds?.actual?.[capital.h]??null:null,
    regime,regimeLive:regime?regimes?.actual?.[regime.h]??null:null,regimeFailed:!!state.regimeFailed,
    intel,intelFailed:!!state.intelFailed,coverage:news?{byKind:news.coverage.byKind,market:news.coverage.market,
      news:news.coverage.news,warnings:news.warnings}:null,
    intelLive:checked?{n:checked.n,hits:checked.hits,dates:checked.dates,issued:checked.issued}:null,
    boostLive:live?{n:live.n,hits:live.hits,dates:live.dates,issued:live.issued}:null,
    updated:store?.updated??null, asOf:store?.summary.asOf??null, result:result??null,
    weights:store?.weights[h]??null, chart:result?store?.charts[result.ref]??null:null,
    records:store?.records.filter(r=>r.h===h)??[],legacy:store?.legacyRecords?.filter(r=>r.h===h)??[]};
}

export function individualSnapshot(symbol:string){
  const store=snapshot(), report=store?.research??fixed;
  const panel=Object.hasOwn(report.panels,symbol)?report.panels[symbol]:null;
  const b=boostSnapshot();
  const boost=b?.periods.flatMap(p=>{
    const s=p.signals.find(v=>v.symbol===symbol);
    return s?[{...s,h:p.h,date:p.date,ref:p.ref,weights:p.weights,live:b.actual?.[p.h]?.bySymbol[symbol]??null}]:[];
  })??[];
  const news=intelSnapshot();
  const intel=news?.periods.flatMap(p=>{
    const s=p.signals.find(v=>v.symbol===symbol);
    const detail=news.coverage.detail[symbol];
    return s&&detail?[{...s,h:p.h,date:p.date,ref:p.ref,weights:p.weights,live:news.actual?.[p.h]?.bySymbol[symbol]??null,detail}]:[];
  })??[];
  const regimes=regimeSnapshot();
  const regime=regimes?.periods.flatMap(p=>{
    const s=p.signals.find(v=>v.symbol===symbol);
    return s?[{...s,h:p.h,date:p.date,ref:p.ref,key:p.state.key,support:p.support,live:regimes.bySymbol?.[p.h]?.[symbol]??null}]:[];
  })??[];
  const comparison=differencesSnapshot()?.results.flatMap(r=>r.stocks[symbol]?[{date:r.date,h:r.h,ref:r.ref,charts:r.stocks[symbol]}]:[])??[];
  const funds=capitalSnapshot();
  const capital=funds?.periods.flatMap(p=>{
    const s=p.signals.find(r=>r.symbol===symbol);
    return s?[{...s,h:p.h,date:p.date,ref:p.ref,threshold:p.threshold,live:funds.actual?.[p.h]?.bySymbol[symbol]??null}]:[];
  })??[];
  const cross=crossSnapshot()?.periods.flatMap(p=>{
    const s=p.signals.find(r=>r.symbol===symbol);
    return s?[{...s,h:p.h,date:p.date,ref:p.ref,live:p.actual?.bySymbol[symbol]??null}]:[];
  })??[];
  const selection=selectSnapshot()?.periods.flatMap(p=>{
    const s=p.signals.find(r=>r.symbol===symbol);
    return s?[{...s,h:p.h,date:p.date,ref:p.ref,key:p.key,threshold:p.threshold,
      stats:p.history[symbol]??null,live:p.actual?.bySymbol[symbol]??null}]:[];
  })??[];
  const profit=profitSnapshot()?.periods.flatMap(p=>{
    if(!p.signals.includes(symbol)&&!p.positions.some(s=>s.symbol===symbol)&&!p.orders.some(s=>s.symbol===symbol))return [];
    return [{h:p.h,date:p.date,ref:p.ref,next:p.next,reason:p.reason,winner:p.winner,
      order:p.orders.find(s=>s.symbol===symbol)??null,holding:p.positions.find(s=>s.symbol===symbol)??null,
      forecasts:p.candidates.flatMap((c,i)=>c.filter(r=>r.symbol===symbol).map(r=>({...r,i})))}];
  })??[];
  const joint=jointSnapshot()?.periods.flatMap(p=>{
    const s=p.stocks.find(r=>r.symbol===symbol);
    return s?[{...s,h:p.h,date:p.date,market:p.market,ref:p.ref,frozen:p.frozen,
      score:p.audit.symbols[symbol]??null,actual:p.actual?.audit.symbols[symbol]??null}]:[];
  })??[];
  const exit=exitSnapshot()?.periods.map(p=>({h:p.h,date:p.date,reason:p.decision.reason,choice:p.decision.choice,
    order:p.decision.orders.find(o=>o.symbol===symbol)??null,holding:p.positions.find(o=>o.symbol===symbol)??null,
    review:p.decision.reviews.find(o=>o.symbol===symbol)??null}))??[];
  return {panel,boost,intel,regime,comparison,capital,cross,selection,profit,exit,joint,latest:report.asOf,next:report.next,minuteAsOf:report.minuteAsOf,index:report.index,
    actual:store?.actual?.[symbol]??null,local:!!store?.research,updated:store?.research?store.updated:null,
    running:!!state.contestJob,failed:!!state.contestFailed};
}
