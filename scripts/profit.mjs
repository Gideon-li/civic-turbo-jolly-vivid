import {writeFile,rename} from "node:fs/promises";
import {join,resolve} from "node:path";
import {crossInputs,fitCross,layeredRoot} from "./cross-fit.mjs";
import {crossReplay} from "../src/lib/research/cross-race.ts";
import {classifyMarket} from "../src/lib/research/regime-state.ts";
import {profitRace,profitLive} from "../src/lib/research/profit-race.ts";
import {loadProfit,recordProfit} from "./profit-journal.mjs";
import {exitRace,exitLedger} from "../src/lib/research/exit-race.ts";
import {loadExit,recordExit} from "./exit-journal.mjs";
import {isDeepStrictEqual} from "node:util";

const capture=process.argv.includes("--capture"),publish=process.argv.includes("--export");
if(capture&&publish)throw Error("首发与固定回测必须分开");
const root=resolve(".local/contest");
const {asOf,days,cache,panel,bars,calls,sections,factors,closed}=await crossInputs(root,publish,false);
const states=classifyMarket(panel.get(1),bars,factors);
const trained=await fitCross(cache,sections,process.argv.includes("--force"));
const archive=layeredRoot(root);
const first=publish?null:loadProfit(archive);
const legacy=capture?loadProfit(root):null;
const exits=publish?null:loadExit(archive);
const strategies=[];
const periods=sections.map(({h,rows})=>{
  const {groups}=crossReplay(rows,trained.periods.find(p=>p.h===h),new Map(),calls?.get(h)??new Map(),bars,true);
  const pools=[];
  const result=profitRace(groups,states,bars,h,first?.get(h)??new Map(),closed,d=>pools.push(d));
  if(result.date!==asOf||result.signals.length<96||result.reports[0].curve.length<120)throw Error("盈利验证覆盖不足");
  console.log(h,asOf,result.winner,result.reason,result.orders.length,result.reports[0].books.map(b=>b.all.net));
  const strategy=exitRace(pools,bars,h,exits?.get(h)??new Map(),closed);
  console.log("C4",h,strategy.decision.reason,strategy.stats.net,strategy.stats.trades,strategy.audit.calibrated);
  strategies.push(strategy);
  return result;
});
if(capture){
  recordProfit(archive,periods,days);
  const issued=loadProfit(archive);
  for(const p of periods){
    const journal=issued.get(p.h);
    p.actual=profitLive(journal,bars,p.h,asOf);
    p.legacy=profitLive(legacy.get(p.h),bars,p.h,asOf);
    p.frozen=journal.has(asOf);
    const frozen=journal.get(asOf);
    if(frozen&&(frozen.winner!==p.winner||frozen.reason!==p.reason||frozen.orders.length!==p.orders.length||
      frozen.orders.some((r,i)=>Object.keys(r).some(k=>p.orders[i][k]!==r[k]))))throw Error("首发计划冲突，请重试");
  }
  recordExit(archive,strategies,days);
  const locked=loadExit(archive);
  for(const p of strategies){
    const journal=locked.get(p.h),d=journal.get(asOf);
    if(d&&!isDeepStrictEqual({...p.decision,recordedAt:d.recordedAt},d))throw Error("退出策略首发冲突");
    p.frozen=!!d;
    p.actual=exitLedger(journal,bars,p.h).actual;
  }
}
for(const [name,version,items] of [["profit","C3",periods],["exit","C4",strategies]]){
  const out=publish?"src/lib/research/"+name+"-snapshot.json":join(root,name+(capture?".json":"-report.json"));
  const temp=out+"."+process.pid+".tmp";
  await writeFile(temp,JSON.stringify({version,chartVersion:"layered-v1",asOf,periods:items})+"\n",{flag:"wx"});
  await rename(temp,out);
}
