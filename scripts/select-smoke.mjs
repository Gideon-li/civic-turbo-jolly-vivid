import assert from "node:assert/strict";
import {chromium} from "playwright";
import {checkedUrl} from "./browser-guard.mjs";

const origin=checkedUrl(process.argv.slice(2).find(s=>s!=="--local")||"http://127.0.0.1:8080");
const local=process.argv.includes("--local");
const browser=await chromium.launch({channel:process.env.QA_BROWSER_CHANNEL||undefined});
const button=(scope,name,pressed)=>scope.getByRole("button",{name,exact:true,pressed});
const periods=["1 日","3 日","5 日"];
async function choose(scope,name){
  await button(scope,name).click();
  await button(scope,name,true).waitFor();
}
async function bounds(locator){
  await locator.waitFor();
  assert.doesNotMatch(await locator.innerText(),/NaN|undefined|Infinity/);
  assert.ok(await locator.evaluate(el=>document.documentElement.scrollWidth<=innerWidth+1&&
    [...el.querySelectorAll("table, select, input")].every(t=>t.getBoundingClientRect().right<=innerWidth+1&&
      t.getBoundingClientRect().left>=-1&&t.scrollWidth<=t.clientWidth+1)), "overflow in "+await locator.getAttribute("aria-label"));
}
try{
  for(const [width,height] of [[1360,990],[390,844]]){
    const page=await browser.newPage({viewport:{width,height}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{if(m.type()==="error")errors.push(m.text());});
    await page.goto(new URL("/contest?view=select",origin).href,{waitUntil:"domcontentloaded",timeout:90000});
    const main=page.locator("main");
    const panel=main.locator('section[aria-label="高置信度精选池"]');
    const table=name=>main.getByRole("table",{name,exact:true});
    const ranking=table("精选股票排名"),rows=ranking.locator("tbody tr");
    const summary=table("同日跑赢率对照"),book=table("组合扣费回撤");
    const weights=table("行情模型权重");
    await panel.waitFor();
    await main.getByText(local?/本机训练/:/固定回测/).first().waitFor();
    for(const h of periods){
      await choose(main,h);
      await panel.getByRole("heading",{name:"高置信度精选池 · "+h}).waitFor();
      await choose(panel,"本期精选");
      assert.ok(await rows.count()<=5);
      await choose(panel,"观察名单");
      assert.equal(await rows.count(),5);
      await choose(panel,"跑赢概率");
      await bounds(panel);
      assert.equal(await rows.count(),10);
      const ps=await rows.evaluateAll(trs=>trs.map(r=>parseFloat(r.cells[1].innerText)));
      assert.ok(ps.every((v,i)=>v>=0&&v<=(ps[i-1]??100)));
      await choose(panel,"行业中性");
      const order=await rows.evaluateAll(trs=>trs.map(r=>parseFloat(r.cells[2].innerText)));
      assert.ok(order.every((v,i)=>v<=(order[i-1]??100)));
      assert.equal(await weights.locator("tbody tr").count(),6);
      assert.equal(await table("分行情跑赢率").locator("tbody tr").count(),5);
      assert.equal(await table("概率门槛验证").locator("tbody tr").count(),4);
      await choose(main,"精选同日对照");
      assert.equal(await summary.locator("tbody tr").count(),4);
      await choose(main,"每日观察对照");
      await choose(main,"近 60 期");
      const recent=await summary.innerText();
      await choose(main,"全部验证期");
      assert.notEqual(await summary.innerText(),recent);
      const before=await book.innerText();
      await choose(main,"成本 0.30%");
      assert.notEqual(await book.innerText(),before);
      await choose(main,"成本 0.15%");
      assert.equal(await book.innerText(),before);
      await bounds(main);
    }
    const market=main.getByLabel("对比市场环境");
    const before=await weights.innerText();
    await market.selectOption(await market.inputValue()==="range"?"bear":"range");
    assert.notEqual(await weights.innerText(),before);
    await choose(panel,"跑赢概率");
    await button(panel,"查看更多").click();
    assert.equal(await rows.count(),30);
    await panel.getByLabel("精选板块").selectOption("科创板");
    const codes=await rows.locator("a").allInnerTexts();
    assert.ok(codes.length&&codes.every(c=>/688\d{3}/.test(c)));
    await button(panel,"清除筛选").click();
    await panel.getByLabel("精选行业").selectOption("食品饮料");
    assert.ok((await rows.allInnerTexts()).every(s=>s.includes("食品饮料")));
    await panel.getByLabel("查找精选股票").fill("600519");
    assert.equal(await rows.count(),1);
    await rows.locator("a").click();
    await page.waitForURL(u=>u.hash==="#individual"&&u.pathname==="/stock/600519");
    const stock=main.locator("#individual");
    const detail=stock.locator('section[aria-label="个股精选判断"]');
    for(const h of periods){
      await choose(stock,h);
      await bounds(detail);
      assert.match(await detail.innerText(),/跑赢沪深 300/);
    }
    await detail.getByRole("link").click();
    await panel.getByRole("heading",{name:"高置信度精选池 · 5 日"}).waitFor();
    assert.deepEqual(errors,[]);
    await page.close();
    console.log(width,"passed");
  }
}finally{await browser.close();}
