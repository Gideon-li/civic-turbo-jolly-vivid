import {mkdir,readFile,readdir,rename,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import {dailyPanel} from "../src/lib/research/contest-panel.ts";
import {capitalFeatures} from "../src/lib/research/capital-features.ts";
import {evaluateCapital} from "../src/lib/research/capital-race.ts";
import {race} from "../src/lib/research/boost.ts";
import {intelFeatures} from "../src/lib/research/intel-features.ts";
import {classifyMarket} from "../src/lib/research/regime-state.ts";
import {fitVariants} from "./intel-fit.mjs";
import {fitTrees} from "./boost-fit.mjs";
import {recordBoost,loadBoostCalls} from "./boost-journal.mjs";

const capture=process.argv.includes("--capture"),publish=process.argv.includes("--export");
if(capture&&publish)throw Error("不能同时首发和公开");
const root=resolve(".local/contest"),cache=publish?join(root,"fixed"):root;
await mkdir(cache,{recursive:true});
const read=async name=>JSON.parse(await readFile(join(root,name),"utf8"));
const date=publish?JSON.parse(await readFile("src/lib/research/boost-snapshot.json","utf8")).asOf:null;
const file=date?"days-"+date+".json":(await readdir(root)).filter(f=>/^days-\d{4}-\d\d-\d\d\.json$/.test(f)).sort().at(-1);
const days=await read(file);
const asOf=days.sh000300.asOf;
if(file!=="days-"+asOf+".json"||days.sh000300.stale)throw Error("资金回测缺少最新行情");
const bars=new Map(Object.entries(days).map(([s,v])=>[s,v.bars]));
const closed=await read("closed.json").catch(e=>{if(e.code==="ENOENT")return [];throw e;});
const panel=dailyPanel(bars,closed);
const feeds={};
for(const kind of ["policy","news","ann"])feeds[kind]=(await read("intel-"+kind+".json")).events;
const states=classifyMarket(panel.get(1),bars,intelFeatures(panel.get(1),feeds).factors);
const archive=await read("capital-feed.json");
const events=archive.rows.filter(e=>e.available<=asOf);
const sources=["flow","margin","billboard"].map(kind=>{
  const rows=events.filter(e=>e.kind===kind).sort((a,b)=>a.date.localeCompare(b.date));
  return {kind,count:rows.length,stocks:new Set(rows.map(r=>r.symbol)).size,
    first:rows[0]?.date??"",latest:rows.at(-1)?.date??"",history:rows.filter(e=>e.history).length};
});
if(sources.some(s=>!s.count)||archive.asOf<asOf)throw Error("资金采集不完整，保留上次竞赛结果");
const factors=capitalFeatures(panel.get(1),bars,events);
const force=process.argv.includes("--force");
const trained=await fitTrees(cache,panel,bars,force);
const variants=await fitVariants(cache,panel,bars,force,factors,true);
if(capture)recordBoost(root,[],days,new Date(),"B4");
const first=publish?null:loadBoostCalls(root,"B4"), original=publish?null:loadBoostCalls(root);
const periods=[1,3,5].map(h=>{
  const baseline=new Map(),rows=[];
  const tree=trained.periods.find(p=>p.h===h);
  race(panel.get(h),tree,bars,original?.get(h),undefined,baseline);
  const calls=first?.get(h);
  const result=race(panel.get(h),tree,bars,calls,{baseline,variants:variants.map(v=>v.find(p=>p.h===h))},
    undefined,row=>rows.push(row));
  if(result.date!==asOf||result.signals.length<96)throw Error("资金预测覆盖不足");
  const evaluation=evaluateCapital(rows,states,calls??new Map(),h,bars);
  if(result.all.n!==evaluation.comparison.n)throw Error("资金评测样本不齐");
  const signals=result.signals.map(signal=>{
    const [flow,limits,board,sector]=factors.get(asOf+"/"+signal.symbol);
    return {...signal,selected:evaluation.names.includes(signal.symbol),flow:flow[0]<0?null:flow[1],
      lag:flow[0],streak:flow[4],limit:limits[0]-limits[1],broken:!!limits[2],institutions:board[6],leader:!!sector[1]};
  });
  console.log(h,result.date,result.ref,"n",result.all.n,"correct",result.all.models[5].accuracy,"cutoff",
    evaluation.threshold,"selected",evaluation.names.length,"checked",evaluation.validated.checked);
  return {...result,...evaluation,signals};
});
const report={version:"B4",asOf,sources,periods,warnings:publish?[]:archive.warnings};
if(capture)report.actual=recordBoost(root,periods,days,new Date(),"B4");
const out=publish?"src/lib/research/capital-snapshot.json":join(root,capture?"capital.json":"capital-report.json");
const tmp=out+"."+process.pid+".tmp";
await writeFile(tmp,JSON.stringify(report,(_,v)=>typeof v==="number"?+v.toFixed(10):v)+"\n",{flag:"wx"});
await rename(tmp,out);
