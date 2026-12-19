import {readFile,writeFile,readdir,rename} from "node:fs/promises";
import {resolve} from "node:path";
import {measure} from "../src/lib/research/contest-metrics.ts";
import {periods,compete,version,names} from "../src/lib/research/contest.ts";
import {dailyPanel,longPanel} from "../src/lib/research/contest-panel.ts";

const root=".local/contest/";
const files=await readdir(root);
const latest=type=>files.filter(s=>s.startsWith(type+"-")&&s.endsWith(".json")).sort().at(-1);
const read=async name=>JSON.parse(await readFile(root+name,"utf8"));
const days=await read(latest("days"));
const months=await read(latest("months"));
const calendar=await read("charts.json");
const listings=JSON.parse(await readFile("src/lib/research/listings.json","utf8"));
const asOf=days.sh000300.asOf;
const bars=new Map(Object.entries(days).map(([s,v])=>[s,v.bars]));
const closures=await read("closed.json").catch(e=>{if(e.code==="ENOENT")return [];throw e;});
if(!Array.isArray(closures)||closures.some(d=>!/^\d{4}-\d\d-\d\d$/.test(d)))throw Error("休市日格式无效");
const data=dailyPanel(bars,closures);
const weights={},results=[];
const round=(_,v)=>typeof v==="number"?+v.toFixed(9):v;
for(const h of periods){
  const batches=typeof h==="number"?data.get(h):longPanel(months,h,listings);
  const {history,latest:signals,weights:w}=compete(batches,h,calendar);
  if(!history.length||!signals.length||!w.samples) throw Error("无有效样本");
  const final=signals[0];
  if(final.date!==w.through||final.date>asOf||final.ref<=w.through||signals.some(s=>s.up!==null)) throw Error("日期错位 "+final.date);
  weights[h]=w;
  const groups=[...new Set(history.flatMap(r=>[r.board,r.regime]))].sort();
  const dates=[...new Set(history.map(r=>r.date))];
  const mid=dates[Math.floor(dates.length/2)];
  const ranges=["全部","后半段",...groups].map(key=>{
    const rows=key==="全部"?history:history.filter(r=>key==="后半段"?r.date>=mid:r.board===key||r.regime===key);
    const report=measure(rows,bars,h);
    return {key,...report};
  });
  const {date,ref,regime}=final;
  results.push({h,date,ref,regime,ranges,signals:signals.map(({symbol,scores,mix})=>({symbol,scores,mix}))});
  const full=ranges[0];
  console.log(h,w,full.from,full.dates,full.n,signals.length,date,ref);
  console.table(full.models.map((row,i)=>[names[i],...[row.accuracy,row.brier,row.top10.rate,row.top20.rate,row.top10.net].map(v=>v?.toFixed(5)),full.intervals[i]?.low.toFixed(4),full.intervals[i]?.high.toFixed(4)]));
}
const summary={version,asOf,results};
const exportWeights={version,asOf,weights};
await writeFile(root+"report.json",JSON.stringify(summary,round,2)+"\n");
await writeFile(root+"stock-weights.json",JSON.stringify(exportWeights,round,2)+"\n");
if(process.argv.includes("--capture")){
  const {journal}=await import("./contest-journal.mjs");
  const records=journal(resolve(root),summary,days,months);
  const charts=Object.fromEntries(results.map(r=>[r.ref,calendar[r.ref]]));
  const tmp=root+"snapshot-"+process.pid+".tmp";
  await writeFile(tmp,JSON.stringify({summary,weights,charts,records,updated:new Date().toISOString()},round),{flag:"wx"});
  await rename(tmp,root+"snapshot.json");
}
