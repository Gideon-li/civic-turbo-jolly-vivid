import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const base = checkedUrl(process.argv[2] || "http://127.0.0.1:8080");
mkdirSync("screenshots",{recursive:true});
const browser = await chromium.launch({channel:process.env.QA_BROWSER_CHANNEL || undefined});
try {
  for (const [view,width,height] of [["desktop",1360,990],["mobile",390,844]]) {
    const page = await browser.newPage({viewport:{width,height}});
    const errors = [];
    page.on("pageerror",e => errors.push(e.message));
    page.on("console",m => { if (m.type()==="error") errors.push(m.text()); });
    const main = page.locator("main");
    const button = name => main.getByRole("button",{name,exact:typeof name==="string"});
    const visit = name => main.getByRole("link",{name,exact:true}).click();
    async function capture(name) {
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:"screenshots/cal-"+name+"-"+view+".png"});
    }
    await page.goto(base+"/calibration?view=history",{waitUntil:"networkidle"});
    await main.getByText(/53,711 条/).waitFor();
    await button("3 日").click();
    await button("新增 79").click();
    await button("后半段").click();
    await main.getByText(/2026-02-03 至/).waitFor();
    await main.locator("summary").filter({hasText:"季度表现"}).click();
    await main.getByText("信号季度").waitFor();
    await capture("breakdown");
    await button("全部 120").click();
    await visit("校准排名");
    const table = main.locator("table[aria-label=校准排名]");
    await table.waitFor({timeout:125000});
    const rows = table.locator("tbody tr");
    async function descending(column) {
      const values = await rows.locator("td:nth-child("+column+") > span:nth-child(2)").allTextContents();
      const p = values.map(v => v==="—" ? -1 : parseFloat(v));
      assert.ok(p.length >= 2 && p.every((v,i)=>!i || p[i-1]>=v));
    }
    const total = await rows.count();
    await descending(3);
    await button("5 日（1 周）").click();
    await main.getByRole("combobox",{name:/排名依据/}).selectOption("accuracy");
    await descending(5);
    await button(/科创板/).click();
    assert.ok(await rows.count()>0 && (await rows.allInnerTexts()).every(x=>x.includes("科创板")));
    await main.getByRole("searchbox",{name:"搜索证券"}).fill("688");
    await capture("star");
    await button("清除筛选").click();
    await main.getByRole("checkbox",{name:"仅看入选"}).check();
    assert.equal((await rows.allInnerTexts()).some(x=>x.includes("未入选")),false);
    await button("清除筛选").click();
    assert.equal(await rows.count(),total);
    await visit("留存复盘");
    const search = main.getByLabel("检索校准归档股票");
    await search.or(main.getByText(/仅在本机部署中可用/)).waitFor({timeout:125000});
    const local = await search.isVisible();
    if (process.argv.includes("--local")) assert.ok(local);
    if (local) {
      await button("下一页").click();
      await search.fill("600519");
      await main.locator("summary").filter({hasText:"贵州茅台"}).first().click();
      await main.getByText("原始上涨概率",{exact:true}).first().waitFor();
    }
    await capture("journal");
    await visit("查看正式排名 →");
    await main.getByRole("link",{name:/沪深股 · 校准排名/}).click();
    await table.waitFor({timeout:125000});
    assert.deepEqual(errors,[]);
    console.log({view,total,local,errors});
    await page.close();
  }
} finally { await browser.close(); }
