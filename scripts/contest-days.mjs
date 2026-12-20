import {CALIBRATION_UNIVERSE as stocks} from "../src/lib/research/calibration-universe.ts";
import {loadHistory} from "../src/lib/research/history.server.ts";
import {writeFile,mkdir,rename} from "node:fs/promises";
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
const missing=symbols.filter(s=>all[s]?.asOf!==asOf);
if(!asOf||symbols.slice(0,3).some(s=>missing.includes(s))||missing.length>stocks.length*.2)
  throw Error("缺少同日行情 "+missing.join(","));
// Keep valid historical rows for a suspended issue, never rank its stale close.
console.log(asOf,symbols.length-missing.length);
const tmp=new URL("days-"+asOf+"-"+process.pid+".tmp",out);
await writeFile(tmp,JSON.stringify(all));
await rename(tmp,new URL("days-"+asOf+".json",out));
