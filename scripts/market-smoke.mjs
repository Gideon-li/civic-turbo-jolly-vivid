import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const base = checkedUrl(process.argv[2] || "http://127.0.0.1:8080");
mkdirSync("screenshots",{ recursive:true });
const browser = await chromium.launch({ headless: true, channel: process.env.QA_BROWSER_CHANNEL || undefined });
try {
  for (const [view,width,height] of [["desktop",1360,990],["mobile",390,844]]) {
    const page = await browser.newPage({viewport:{width,height}});
    const errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{ if (m.type()==="error") errors.push(m.text()); });
    const main = page.locator("main");
    const button = name=>main.getByRole("button",{name,exact: typeof name === "string"});
    const visit = name=>main.getByRole("link",{name,exact:true}).click();
    async function snap(name) {
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:"screenshots/market-"+name+"-"+view+".png",fullPage:true});
    }
    await page.goto(base+"/market-study",{waitUntil:"domcontentloaded"});
    await button("较前 5 日变化").waitFor({timeout:125000});
    await main.getByText("官方发布",{exact:false}).first().waitFor({timeout:25000});
    await button("较前 5 日变化").click();
    assert.equal(await button("较前 5 日变化").getAttribute("aria-pressed"),"true");
    await button("近 5 日相对强弱").click();
    await snap("market");
    const source = main.getByLabel("筛选政策来源");
    if(await source.locator("option").count()>1) {
      await source.selectOption({index:1});
      if(await button(/查看全部/).count()) {
        await button(/查看全部/).click();
        await button("收起").click();
      }
    }
    await visit("信号筛选");
    await button("3 日").click();
    await main.getByLabel("实验筛选").selectOption("all");
    await main.getByLabel("搜索实验股票").fill("600519");
    assert.match(await main.innerText(),/贵州茅台/);
    assert.match(await main.innerText(),/LightGBM/);
    await snap("signals");
    await visit("历史对照");
    await button("后半段").click();
    await main.getByText("树模型对照 · 后半段样本").waitFor();
    assert.match(await main.innerText(),/52.57%/);
    await button("5 日").click();
    assert.match(await main.innerText(),/52.86%/);
    await snap("history");
    await visit("实验复盘");
    await main.getByLabel("检索实验股票").waitFor({timeout:30000});
    await button("下一页").click();
    await main.getByLabel("检索实验股票").fill("600519");
    await main.locator("summary").filter({hasText:"贵州茅台"}).first().click();
    assert.match(await main.innerText(),/XGBoost/);
    await snap("journal");
    await visit("查看正式排名 →");
    await main.getByRole("checkbox",{name:/双条件/}).check();
    await button(/计算当前范围/).click();
    await main.getByText(/计算完成 48 \/ 48/).waitFor({timeout:180000});
    await main.getByText(/双条件入选 \d+ 只/).waitFor({timeout:60000});
    const heading = await main.getByText(/双条件入选 \d+ 只/).innerText();
    const rows = width>=768 ? main.locator("table[aria-label=准确率排名] tbody tr") : main.locator("article");
    assert.equal(await rows.count(),Number(heading.match(/双条件入选 (\d+)/)[1]));
    await main.getByRole("checkbox",{name:/双条件/}).uncheck();
    assert.ok(await rows.count()>0);
    await snap("ranking");
    console.log(view,heading,errors);
    assert.deepEqual(errors,[]);
    await page.close();
  }
} finally { await browser.close(); }
