import {writeFile,rename} from "node:fs/promises";
import {join,resolve} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {crossInputs,fitCross,layeredRoot} from "./cross-fit.mjs";
import {crossReplay} from "../src/lib/research/cross-race.ts";
import {classifyMarket} from "../src/lib/research/regime-state.ts";
import {profitRace} from "../src/lib/research/profit-race.ts";
import {exitRace} from "../src/lib/research/exit-race.ts";
import {fitJoint} from "../src/lib/research/joint-fit.ts";
import {jointRace,jointLedger} from "../src/lib/research/joint-race.ts";
import {loadProfit} from "./profit-journal.mjs";
import {loadJoint,recordJoint} from "./joint-journal.mjs";

const capture=process.argv.includes("--capture"),publish=process.argv.includes("--export");
if(capture&&publish)throw Error("首发与固定回测必须分开");
const root=resolve(".local/contest");
const {asOf,days,cache,panel,bars,calls,sections,factors,closed}=await crossInputs(root,publish,false);
const states=classifyMarket(panel.get(1),bars,factors);
const trained=await fitCross(cache,sections,process.argv.includes("--force"));
const archive=layeredRoot(root);
const first=publish?null:loadProfit(archive);
const saved=publish?null:loadJoint(archive);
const periods=sections.map(({h,rows})=>{
  const {groups}=crossReplay(rows,trained.periods.find(p=>p.h===h),new Map(),calls?.get(h)??new Map(),bars,true);
  const pools=[];
  profitRace(groups,states,bars,h,first?.get(h)??new Map(),closed,p=>pools.push(p));
  const forecasts=fitJoint(groups,bars,h);
  let result;
  const old=exitRace(pools,bars,h,new Map(),closed,replay=>{
    result=jointRace(pools,forecasts,bars,h,replay,saved?.get(h)??new Map(),closed);
  });
  if(result.date!==asOf||result.stocks.length<96||result.audit.market.n<100||result.previous.net!==old.stats.net)
    throw Error("联合建模对照或覆盖异常");
  console.log("C5",asOf,h,"C4",old.stats.net,"C5",result.stats.net,"30bp",result.stress,
    "trades",result.stats.trades,"drawdown",result.stats.drawdown,"leader",result.leader);
  return result;
});
if(capture){
  recordJoint(archive,periods,days);
  const issued=loadJoint(archive);
  for(const p of periods){
    const journal=issued.get(p.h),d=journal.get(asOf);
    if(d&&Object.keys(d).some(k=>k!=="recordedAt"&&!isDeepStrictEqual(p[k],d[k])))
      throw Error("市场联合首发冲突，请重新读取");
    p.frozen=!!d;
    p.actual=jointLedger(journal,bars,p.h);
  }
}
const out=publish?"src/lib/research/joint-snapshot.json":join(root,capture?"joint.json":"joint-report.json");
const temp=out+"."+process.pid+".tmp";
await writeFile(temp,JSON.stringify({version:"C5",chartVersion:"layered-v1",asOf,periods})+"\n",{flag:"wx"});
await rename(temp,out);
