import {rename,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import {crossInputs,fitCross,layeredRoot} from "./cross-fit.mjs";
import {loadCross,recordCross} from "./cross-journal.mjs";
import {fitTrees} from "./boost-fit.mjs";
import {loadBoostCalls} from "./boost-journal.mjs";
import {race} from "../src/lib/research/boost.ts";
import {crossRace,crossLive} from "../src/lib/research/cross-race.ts";

const capture=process.argv.includes("--capture"),publish=process.argv.includes("--export");
const root=resolve(".local/contest"),force=process.argv.includes("--force");
const {asOf,days,cache,panel,bars,calls,sections,origins}=await crossInputs(root,publish,capture);
const trained=await fitCross(cache,sections,force);
const original=await fitTrees(cache,panel,bars,force);
const baseline=publish?null:loadBoostCalls(root);
const periods=sections.map(({h,rows})=>{
  const reference=new Map();
  race(panel.get(h),original.periods.find(p=>p.h===h),bars,baseline?.get(h),undefined,reference);
  const result=crossRace(rows,trained.periods.find(p=>p.h===h),reference,calls?.get(h)??new Map(),bars);
  if(result.date!==asOf||result.signals.length<96||result.all.dates<120)throw Error("横截面覆盖不足");
  console.log(h,asOf,result.ref,result.all.n,result.all.models.slice(6).map(m=>m.topRate),result.weights);
  return result;
});
if(capture){
  recordCross(layeredRoot(root),periods,days);
  const issued=loadCross(layeredRoot(root));
  for(const p of periods)p.actual=crossLive(issued.get(p.h),asOf);
}
const report={version:"C1",chartVersion:"layered-v1",asOf,periods,origins};
const out=publish?"src/lib/research/cross-snapshot.json":join(root,capture?"cross.json":"cross-report.json");
const temp=out+"."+process.pid+".tmp";
await writeFile(temp,JSON.stringify(report)+"\n",{flag:"wx"});
await rename(temp,out);
