import {rename,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import {crossInputs,fitCross,layeredRoot} from "./cross-fit.mjs";
import {fitTrees} from "./boost-fit.mjs";
import {loadBoostCalls} from "./boost-journal.mjs";
import {loadSelect,recordSelect} from "./select-journal.mjs";
import {race} from "../src/lib/research/boost.ts";
import {crossReplay} from "../src/lib/research/cross-race.ts";
import {classifyMarket} from "../src/lib/research/regime-state.ts";
import {selectRace,selectLive} from "../src/lib/research/select-race.ts";

const capture=process.argv.includes("--capture"),publish=process.argv.includes("--export");
if(capture&&publish)throw Error("首发与公开回测必须分开");
const root=resolve(".local/contest"),force=process.argv.includes("--force");
const {asOf,days,cache,panel,bars,calls,sections,factors}=await crossInputs(root,publish,false);
const states=classifyMarket(panel.get(1),bars,factors);
if(capture)recordSelect(root,[],days);
if(capture)recordSelect(layeredRoot(root),[],days);
const first=publish?null:loadSelect(layeredRoot(root));
const trained=await fitCross(cache,sections,force);
const original=await fitTrees(cache,panel,bars,force);
const baseline=publish?null:loadBoostCalls(root);
const periods=sections.map(({h,rows})=>{
  const reference=new Map();
  race(panel.get(h),original.periods.find(p=>p.h===h),bars,baseline?.get(h),undefined,reference);
  const replay=crossReplay(rows,trained.periods.find(p=>p.h===h),reference,calls?.get(h)??new Map(),bars);
  const result=selectRace(replay,states,first?.get(h)??new Map(),h,bars);
  if(result.date!==asOf||result.signals.length<96||result.all.dates<120)throw Error("精选池覆盖不足");
  console.log(h,asOf,result.key,result.threshold,result.signals.filter(r=>r.selected).length,
    result.all.active,result.all.models.map(m=>m.rate));
  return result;
});
if(capture){
  recordSelect(layeredRoot(root),periods,days);
  const issued=loadSelect(layeredRoot(root));
  for(const p of periods){
    p.actual=selectLive(issued.get(p.h),asOf);
    p.frozen=issued.get(p.h).has(asOf);
  }
}
const report={version:"C2",chartVersion:"layered-v1",asOf,periods};
const out=publish?"src/lib/research/select-snapshot.json":join(root,capture?"select.json":"select-report.json");
const temp=out+"."+process.pid+".tmp";
await writeFile(temp,JSON.stringify(report)+"\n",{flag:"wx"});
await rename(temp,out);
