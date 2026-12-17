import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { checkedUrl } from "./browser-guard.mjs";

const base = checkedUrl(process.argv[2] || "http://127.0.0.1:8080");
mkdirSync("screenshots",{recursive:true});
const browser = await chromium.launch({channel:process.env.QA_BROWSER_CHANNEL || undefined});
try {
  for (const [view,width,height] of [["desktop",1360,990],["mobile",390,844]]) {
    const page = await browser.newPage({viewport:{width,height}});
    const errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{ if (m.type()==="error") errors.push(m.text()); });
    const main = page.locator("main");
    const button = name=>main.getByRole("button",{name,exact:true});
    const visit = name=>main.getByRole("link",{name,exact:true}).click();
    async function capture(name) {
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:"screenshots/timing-"+name+"-"+view+".png"});
    }
    await page.goto(base+"/timing?view=history",{waitUntil:"networkidle"});
    await main.getByText(/57,417 条/).waitFor();
    await button("3 日").click();
    await button("加上资金确认").click();
    await main.getByText(/4,431 条/).waitFor();
    await button("后半段").click();
    await main.getByText(/2,394 条/).waitFor();
    await main.locator("summary").filter({hasText:"季度表现"}).click();
    await main.getByText("信号季度",{exact:false}).or(main.getByText("入选成交")).first().waitFor();
    await capture("funds");
    const rejected = main.getByRole("table",{name:"各项排除条件下的实际表现"});
    assert.equal(await rejected.locator("tbody tr").count(),5);
    await rejected.scrollIntoViewIfNeeded();
    await capture("exclusions");
    await visit("收盘信号");
    const table = main.locator("table[aria-label=择时排名]");
    await table.waitFor({timeout:120000});
    const entries = table.locator("tbody tr");
    const total = await entries.count();
    assert.ok(total >= 96);
    await button("5 日（1 周）").click();
    await main.getByText(/5 日原始看涨/).waitFor();
    const probs = (await entries.locator("td:first-of-type > span:nth-child(2)").allTextContents()).map(parseFloat);
    assert.equal(probs.length,total);
    assert.ok(probs.every((v,i)=>Number.isFinite(v) && (!i || v<=probs[i-1])));
    console.log(view,total,(await main.locator("[aria-label=收盘市场条件]").innerText()).slice(0,210));
    await capture("live");
    const controls = main.getByRole("region",{name:"择时排名筛选"});
    await controls.getByRole("combobox").first().selectOption({label:"科创板"});
    assert.ok(await entries.count()>0 && (await entries.allInnerTexts()).every(s=>s.includes("科创板")));
    await controls.getByRole("searchbox").fill("688");
    await table.scrollIntoViewIfNeeded();
    await capture("star");
    await button("清除筛选").click();
    const filter = controls.getByRole("combobox").last();
    for (const label of ["量价入选","资金确认","被排除","原始看涨"]) {
      await filter.selectOption({label});
      if(label === "资金确认") assert.ok((await entries.allInnerTexts()).every(s=>s.includes("资金确认")));
    }
    await visit("留存复盘");
    const journal = main.getByLabel("检索择时股票");
    const empty = main.getByText(/尚无择时留存/);
    const shared = main.getByText(/仅在本机部署中可用/);
    await journal.or(empty).or(shared).waitFor({timeout:120000});
    if(process.argv.includes("--local")) assert.equal(await shared.isVisible(),false);
    if (await journal.isVisible()) {
      await journal.fill("600519");
      await main.locator("summary").filter({hasText:"贵州茅台"}).first().click();
      await main.getByText(/首次归档 .*WF2-TIME/).first().waitFor();
    }
    await capture("journal");
    await visit("查看正式排名 →");
    await visit("市场择时与资金确认 →");
    await table.waitFor({timeout:120000});
    assert.deepEqual(errors,[]);
    console.log(view,"verified");
    await page.close();
  }
} finally { await browser.close(); }
