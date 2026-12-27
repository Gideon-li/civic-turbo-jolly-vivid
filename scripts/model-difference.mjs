// Reconstruct both chart experiments on the same stock/date intersection.
// Public runs never read local first calls or overwrite operational reports.
import {readFile,writeFile,readdir,rename} from "node:fs/promises";
import {resolve,join} from "node:path";
import {fitIndividual,fitIntercept} from "../src/lib/research/individual.ts";
import {dailyPanel,longPanel} from "../src/lib/research/contest-panel.ts";
import {periods,compete,names} from "../src/lib/research/contest.ts";
import {chartDifference,differences,stockDifferences} from "../src/lib/research/model-difference.ts";

const root=resolve(".local/contest"), publish=process.argv.includes("--export");
const read=async name=>JSON.parse(await readFile(join(root,name),"utf8"));
const fixed=JSON.parse(await readFile("src/lib/research/contest-20261218.json","utf8"));
const report=publish?fixed:(await read("snapshot.json")).summary;
const asOf=report.asOf;
const calendar=await read("charts.json"), days=await read("days-"+asOf+".json");
const bars=new Map(Object.entries(days).map(([s,v])=>[s,v.bars]));
const closures=await read("closed.json").catch(e=>{if(e.code==="ENOENT")return [];throw e;});
const data=dailyPanel(bars,closures);
const months=await read("months-"+report.results.find(r=>r.h==="month").date+".json");
const listings=JSON.parse(await readFile("src/lib/research/listings.json","utf8"));
const calls=new Map(periods.map(h=>[h,new Map()]));
if(!publish){
  const files=await readdir(join(root,"research-journal")).catch(e=>{if(e.code==="ENOENT")return [];throw e;});
  for(const file of files.filter(f=>/^\d{4}-\d\d-\d\d-(1|3|5|month|year)\.json$/.test(f))){
    const c=await read("research-journal/"+file);
    if(c.version!=="R1"||c.date>=asOf||file!==c.date+"-"+c.h+".json")continue;
    for(const {symbol,models} of c.signals) calls.get(c.h).set(c.date+"/"+symbol,{ref:c.ref,models});
  }
}
const results=periods.map(h=>{
  const panel=typeof h==="number"?data.get(h):longPanel(months,h,listings);
  const {history,latest}=compete(panel,h,calendar);
  const base=report.results.find(r=>r.h===h);
  const technical=differences(names,history.map(r=>({...r,probs:r.scores})));
  if(latest[0].date!==base.date||latest[0].ref!==base.ref||technical.n!==base.ranges[0].n||
     technical.models.some((v,i)=>Math.abs(v.accuracy-base.ranges[0].models[i].accuracy)>1e-6))
    throw Error("动态组合回放与页面报告不一致 "+h);
  const {log}=fitIndividual(history,latest,h,calendar,calls.get(h));
  const control=fitIntercept(history,latest,h).log;
  const charts=chartDifference(history,log,control);
  const stocks=stockDifferences(history,log,control);
  console.log(h,technical.n,charts.n,technical.pairs.find(p=>p.i===3&&p.j===6));
  return {h,date:base.date,ref:base.ref,technical,charts,stocks};
});
const file=publish?"src/lib/research/difference-snapshot.json":join(root,"difference.json");
const temp=file+"."+process.pid+".tmp";
await writeFile(temp,JSON.stringify({asOf,results},(_,v)=>typeof v==="number"?+v.toFixed(10):v)+"\n",{flag:"wx"});
await rename(temp,file);
