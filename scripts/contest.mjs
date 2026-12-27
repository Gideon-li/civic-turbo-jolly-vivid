import {readFile,writeFile,readdir,rename} from "node:fs/promises";
import {resolve} from "node:path";
import {measure} from "../src/lib/research/contest-metrics.ts";
import {periods,compete,version,names} from "../src/lib/research/contest.ts";
import {dailyPanel,longPanel} from "../src/lib/research/contest-panel.ts";
import {fitIndividual} from "../src/lib/research/individual.ts";
import {trainShichen} from "../src/lib/research/shichen.ts";

const root=".local/contest/";
const files=await readdir(root);
const latest=type=>files.filter(s=>s.startsWith(type+"-")&&s.endsWith(".json")).sort().at(-1);
const read=async name=>JSON.parse(await readFile(root+name,"utf8"));
const refreshFixed=process.argv.includes("--refresh-fixed");
if(refreshFixed&&process.argv.includes("--capture")) throw Error("公开回放不能写首发");
const fixed=refreshFixed?JSON.parse(await readFile("src/lib/research/individual-snapshot.json","utf8")):null;
const days=await read(fixed?"days-"+fixed.asOf+".json":latest("days"));
const months=await read(fixed?"months-"+Object.values(fixed.panels)[0].periods.find(p=>p.h==="month").date+".json":latest("months"));
const calendar=await read("charts.json");
const listings=JSON.parse(await readFile("src/lib/research/listings.json","utf8"));
const asOf=days.sh000300.asOf;
const intraday=fixed?null:await read("intraday.json").catch(e=>{if(e.code==="ENOENT")return null;throw e;});
const calls=new Map(periods.map(h=>[h,new Map()]));
const histories=fixed?[]:await readdir(root+"research-journal").catch(e=>{if(e.code==="ENOENT")return [];throw e;});
for(const file of histories.filter(s=>/^\d{4}-\d\d-\d\d-(1|3|5|month|year)\.json$/.test(s))){
  const d=await read("research-journal/"+file);
  if(d.version!=="R1"||d.date>=asOf||file!==d.date+"-"+d.h+".json") continue;
  for(const {symbol,models} of d.signals){
    calls.get(d.h).set(d.date+"/"+symbol,{ref:d.ref,models});
  }
}
const bars=new Map(Object.entries(days).map(([s,v])=>[s,v.bars]));
const closures=await read("closed.json").catch(e=>{if(e.code==="ENOENT")return [];throw e;});
if(!Array.isArray(closures)||closures.some(d=>!/^\d{4}-\d\d-\d\d$/.test(d)))throw Error("休市日格式无效");
const data=dailyPanel(bars,closures);
const weights={},results=[],panels={};
const round=(_,v)=>typeof v==="number"?+v.toFixed(9):v;
for(const h of periods){
  const batches=typeof h==="number"?data.get(h):longPanel(months,h,listings);
  const {history,latest:signals,weights:w}=compete(batches,h,calendar);
  if(!history.length||!signals.length||!w.samples) throw Error("无有效样本");
  const final=signals[0];
  if(final.date!==w.through||final.date>asOf||final.ref<=w.through||signals.some(s=>s.up!==null)) throw Error("日期错位 "+final.date);
  weights[h]=w;
  const {snapshot}=fitIndividual(history,signals,h,calendar,calls.get(h));
  for(const [symbol,point] of Object.entries(snapshot)){
    (panels[symbol]??={periods:[],slots:[]}).periods.push(point);
  }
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
const next=results[0].ref;
if(fixed) {
  if(asOf!==fixed.asOf||next!==fixed.next||Object.keys(fixed.panels).length!==Object.keys(panels).length)
    throw Error("固定回测的日期或股票池不符");
  for(const [symbol,panel] of Object.entries(panels)) fixed.panels[symbol].periods=panel.periods;
  const save=async (name,value)=>writeFile("src/lib/research/"+name+".json",JSON.stringify(value,
    (key,v)=>key==="values"||key==="beta"?[]:round(key,v),name==="contest-weights"?2:0)+"\n");
  await save("contest-"+asOf.replaceAll("-",""),summary);
  await save("contest-weights",{version,asOf,weights});
  await save("individual-snapshot",fixed);
  process.exit(0);
}
const slots=intraday?trainShichen(intraday,calendar,asOf,next):{};
for(const [symbol,panel] of Object.entries(panels)) panel.slots=slots[symbol]??[];
const research={version:"R1",asOf,next,panels,index:slots.sh000300??[],minuteAsOf:intraday?.asOf??null};
await writeFile(root+"individual.json",JSON.stringify(research,round)+"\n");
// A public result package never contains private journals, adapters, raw prices
// or per-chart feature vectors. Leave the local archive outside the checkout.
if(process.argv.includes("--export")){
  if([...calls.values()].some(m=>m.size)) throw Error("含本机首发反馈的快照不可公开导出");
  const payload=JSON.stringify(research,(key,v)=>key==="values"||key==="beta"?[]:round(key,v));
  await writeFile("src/lib/research/individual-snapshot.json",payload+"\n");
}
const exportWeights={version,asOf,weights};
await writeFile(root+"report.json",JSON.stringify(summary,round,2)+"\n");
await writeFile(root+"stock-weights.json",JSON.stringify(exportWeights,round,2)+"\n");
if(process.argv.includes("--capture")){
  const {journal}=await import("./contest-journal.mjs");
  const {recordResearch}=await import("./research-journal.mjs");
  const actual=recordResearch(resolve(root),panels,days,months,intraday);
  const records=journal(resolve(root),summary,days,months);
  const charts=Object.fromEntries(results.map(r=>[r.ref,calendar[r.ref]]));
  const tmp=root+"snapshot-"+process.pid+".tmp";
  await writeFile(tmp,JSON.stringify({summary,weights,charts,records,research,actual,updated:new Date().toISOString()},round),{flag:"wx"});
  await rename(tmp,root+"snapshot.json");
}
