import {CALIBRATION_UNIVERSE as stocks} from "../src/lib/research/calibration-universe.ts";
import {loadHistory} from "../src/lib/research/history.server.ts";
import {writeFile,mkdir,rename,readFile} from "node:fs/promises";
import {dailyArchive} from "./contest-daily-archive.mjs";
const out=new URL("../.local/contest/",import.meta.url);
await mkdir(out,{recursive:true});
const symbols=["sh000300","sh000688","sz399006",...stocks.map(s=>s.symbol)];
const all={};
for(let pass=0;pass<3;pass++){
 const queue=symbols.filter(s=>!all[s]).values();
 async function worker(){
   for(const s of queue){
     try { const v=await loadHistory(s); if(!v.stale) all[s]=v; } catch(e) {console.warn(s,e.message)}
   }
 }
 await Promise.all([worker(),worker(),worker()]);
 if(Object.keys(all).length===symbols.length) break;
}
const asOf=all.sh000300?.asOf;
if(!asOf)throw Error("缺少沪深 300 收盘行情");
const file=new URL("days-"+asOf+".json",out);
const previous=await readFile(file,"utf8").catch(e=>{if(e.code!=="ENOENT")throw e;});
const {days,missing}=dailyArchive(symbols,all,previous===undefined?{}:JSON.parse(previous));
// Keep valid historical rows for a suspended issue, never rank its stale close.
console.log(asOf,symbols.length-missing.length);
const tmp=new URL("days-"+asOf+"-"+process.pid+".tmp",out);
const data=JSON.stringify(days);
if(data!==previous){
  await writeFile(tmp,data,{flag:"wx"});
  await rename(tmp,file);
}
