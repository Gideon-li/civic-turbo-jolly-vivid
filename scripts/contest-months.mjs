// Full, completed calendar months only. One provider and one adjusted series per security.
import { CALIBRATION_UNIVERSE as stocks } from "../src/lib/research/calibration-universe.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { marketClock } from "../src/lib/research/history-data.ts";

const dir = new URL("../.local/contest/",import.meta.url);
await mkdir(dir,{recursive:true});
const today = marketClock().date;
const end = new Date(Date.parse(today.slice(0,7)+"-01")-86400000).toISOString().slice(0,10);
const file = new URL("months-"+end+".json",dir);
const data = await readFile(file,"utf8").then(JSON.parse).catch(()=>({}));
async function get(symbol) {
  const code=symbol.slice(2), m=symbol.startsWith("sh")?1:0;
  const url="https://push2his.eastmoney.com/api/qt/stock/kline/get?fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=103&fqt="+(symbol==="sh000300"?0:2)+"&secid="+m+"."+code+"&beg=20050101&end="+end.replaceAll("-","");
  const response=await fetch(url,{headers:{Referer:"https://quote.eastmoney.com/","User-Agent":"Mozilla/5.0 HengyanResearch"},signal:AbortSignal.timeout(8500)});
  if (!response.ok) throw Error(String(response.status));
  const {data:d}=await response.json();
  if(d?.code!==code||d.market!==m||!d.klines.length) throw Error(symbol);
  let previous="";
  return d.klines.map(line=>{
    const [date,...parts]=line.split(",");
    const close=Number(parts[1]), volume=Number(parts[4]);
    if(!(close>0&&volume>=0&&Number.isFinite(Date.parse(date)))||date>end||date.slice(0,7)<=previous) throw Error(symbol+" "+date);
    previous=date.slice(0,7);
    return {date,close,volume};
  }).filter(b=>b.volume>0);
}
const symbols=["sh000300",...stocks.map(s=>s.symbol)];
for(let retry=0;retry<3;retry++){
  const queue=symbols.filter(s=>!data[s]).values();
  async function worker(){
    for(const s of queue){
      try{data[s]=await get(s);}catch(e){console.warn(s,e.message);}
      await new Promise(r=>setTimeout(r,200+retry*300));
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  await writeFile(file,JSON.stringify(data));
  console.log(end,Object.keys(data).length);
  if(symbols.every(s=>data[s])) break;
}
if(symbols.some(s=>!data[s])) throw Error("缺少月线，未启动训练");
