import {chromium} from "playwright";
import assert from "node:assert/strict";
import {mkdirSync} from "node:fs";
import {checkedUrl} from "./browser-guard.mjs";
const base=checkedUrl(process.argv[2]||"http://127.0.0.1:8080");
const local=process.argv.includes("--local");
const browser=await chromium.launch({channel:process.env.QA_BROWSER_CHANNEL||undefined});
mkdirSync("screenshots",{recursive:true});
try{
 for(const [size,width,height] of [["desktop",1400,920],["mobile",390,844]]){
  const page=await browser.newPage({viewport:{width,height}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("console",m=>{if(m.type()==="error")errors.push(m.text())});
  const main=page.locator("main");
  const click=name=>main.getByRole("button",{name,exact:true}).click();
  const visit=name=>main.getByRole("link",{name,exact:true}).click();
  const select=(name,value)=>main.getByLabel(name,{exact:true}).selectOption(value);
  async function check(tab){
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),tab+" overflow");
   await page.screenshot({path:"screenshots/contest-"+tab+"-"+size+".png"});
  }
  await page.goto(base+"/contest",{waitUntil:"domcontentloaded",timeout:90000});
  await main.getByRole("table",{name:"模型回测"}).waitFor();
  await page.waitForLoadState("networkidle",{timeout:12000}).catch(()=>{});
  await main.getByRole("table",{name:"模型回测"}).waitFor();
  assert.equal(await main.locator("tbody tr").count(),7);
  await check("history");
  await click("3 日"); await click("前 20"); await click("成本 0.15%");
  await select("回测分组","科创板");
  await main.getByText(/无法组成完整榜单/).waitFor();
  await click("自然年"); await main.getByText(/不足 60 期/).waitFor();
  await click("自然月"); await click("5 日"); await visit("概率排名");
  const rows=main.locator("tbody tr");
  await rows.first().waitFor();
  for (const i of ["3","6","0","1","2","4","5"]){
   await select("排名模型",i);
   const ranks=(await rows.locator("td:nth-child(2)").allTextContents()).map(parseFloat);
   assert.equal(ranks.length,20);
   assert.ok(ranks.every((p,j)=>!j||p<=ranks[j-1]));
  }
  await select("上市板块","科创板");
  assert.ok((await rows.locator("td:first-child a span").allTextContents()).every(s=>s.startsWith("688")));
  await select("排名数量","10");assert.equal(await rows.count(),10);
  await check("rank");
  await select("上市板块","全部");
  await main.getByLabel("搜索股票").fill("600519");
  await rows.first().getByRole("button").click();
  await main.getByText(/2001-08-27/).waitFor();
  if(local){
   await main.getByRole("table",{name:"财运分层"}).waitFor();
   assert.equal(await main.getByText(/^[子丑寅卯辰巳午未申酉戌亥]时 /).count(),12);
   await click("自然月");await main.getByRole("table",{name:"财运分层"}).waitFor();
   await click("1 日");await main.getByRole("table",{name:"财运分层"}).waitFor();
  }
  await check("chart");
  await visit("留存复盘");
  if(local)await main.getByText(/核对 \d+ \/ 120/).first().waitFor();
  else await main.getByText("留存记录仅在本机部署版可见。").waitFor();
  await check("journal");
  assert.deepEqual(errors,[]);
  console.log(size,"passed");
  await page.close();
 }
}finally{await browser.close()}
