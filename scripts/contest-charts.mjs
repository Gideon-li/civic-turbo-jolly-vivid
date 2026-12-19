// Generate local-only, outcome-free features from the two installed stock adapters.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
const root=resolve(process.env.CHART_ADAPTERS || ".local/partners");
const company=resolve(root,process.env.COMPANY_MODULE || "jiyuan-api");
const market=resolve(root,process.env.MARKET_MODULE || "wechat-Qimen-Divination-Service");
createRequire(resolve(company,"package.json"))("tsx/esm/api").register();
const {createStockChart}=await import(pathToFileURL(resolve(company,"src/stock.ts")));
const {stockMarket,stockInteraction}=await import(pathToFileURL(resolve(market,"src/stock.ts")));
const listings=JSON.parse(await readFile("src/lib/research/listings.json","utf8"));
const issuers=Object.entries(listings).map(([symbol,listing])=>({symbol,...listing,chart:createStockChart({symbol,...listing})}));
const last=Number(process.argv[2] || new Date().getFullYear()+2);
if (!Number.isInteger(last)||last<2026||last>2099) throw Error("年份异常");
const calendar={};
for(let t=Date.UTC(2005,0,1);t<Date.UTC(last+1,0,1);t+=86400000){
 const day=new Date(t), date=day.toISOString().slice(0,10);
 if(day.getUTCDate()!==1&&(date<"2024-01-01"||[0,6].includes(day.getUTCDay()))) continue;
 const {market,hours}=stockMarket(date);
 const companies={};
 for (const {symbol,listingDate,chart} of issuers) {
   if(listingDate>date) continue;
   const {bazi,ziwei,layers}=chart(date);
   stockInteraction(market,bazi,ziwei);
   companies[symbol]=[bazi,ziwei,...layers.flatMap(x=>[x.bazi,x.ziwei])];
 }
 calendar[date]={market,companies,hours:hours.map(({name,pillar,minutes,score})=>({name,pillar,minutes,score}))};
}
await mkdir(".local/contest",{recursive:true});
await writeFile(".local/contest/charts.json",JSON.stringify(calendar,(_,v)=>typeof v==="number"?+v.toFixed(9):v));
console.log(Object.keys(calendar).length,issuers.length);
