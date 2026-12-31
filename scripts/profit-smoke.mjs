import assert from "node:assert/strict";
import {chromium} from "playwright";
import {checkedUrl} from "./browser-guard.mjs";

const origin=checkedUrl(process.argv.slice(2).find(s=>s!=="--local")||"http://127.0.0.1:8080");
const local=process.argv.includes("--local");
const browser=await chromium.launch({channel:process.env.QA_BROWSER_CHANNEL||undefined});
async function click(scope,name){
  await scope.getByRole("button",{name,exact:true}).click();
  await scope.getByRole("button",{name,exact:true,pressed:true}).waitFor();
}
async function bounds(main){
  assert.doesNotMatch(await main.innerText(),/NaN|undefined|Infinity/);
  assert.ok(await main.evaluate(m=>document.documentElement.scrollWidth<=innerWidth+1&&
    [...m.querySelectorAll("table,select,svg[role=img]")].every(n=>{
      const b=n.getBoundingClientRect();
      return b.left>=-1&&b.right<=innerWidth+1&&n.scrollWidth<=n.clientWidth+1;
    })));
}
try{
  for(const width of [1360,390]){
    const page=await browser.newPage({viewport:{width,height:920}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{if(m.type()==="error")errors.push(m.text());});
    await page.goto(new URL("/contest?view=profit",origin).href,{waitUntil:"domcontentloaded",timeout:90000});
    const main=page.locator("main");
    const table=name=>main.getByRole("table",{name,exact:true});
    const plan=table("盈利预测与仓位"),rank=table("模型盈利排名"),results=table("盈利组合对照");
    const section=main.locator('section[aria-label="模拟交易计划"]');
    await section.waitFor();
    await main.getByText(local?/本机训练/:/固定回测/).first().waitFor();
    for(const h of [1,3,5]){
      await click(main,h+" 日");
      await main.getByRole("heading",{name:"盈利竞赛 · "+h+" 日持有期"}).waitFor();
      await bounds(main);
      assert.equal(await rank.locator("tbody tr").count(),7);
      assert.equal(await results.locator("tbody tr").count(),4);
      const holdings=plan.locator("tbody tr");
      assert.ok(await holdings.count()<=5);
      const candidates=main.getByLabel("查看候选组合");
      for(const i of [0,5,6]){
        await candidates.selectOption(String(i));
        const values=await holdings.evaluateAll(rows=>rows.map(r=>parseFloat(r.cells[1].innerText)));
        assert.ok(values.length<=5&&values.every((p,k)=>p<=(values[k-1]??Infinity)));
      }
      await candidates.selectOption("-1");
      const initial=await results.innerText();
      await click(main,"往返 0.30%");
      assert.notEqual(await results.innerText(),initial);
      await click(main,"往返 0.15%");
      assert.equal(await results.innerText(),initial);
      await click(main,"近 60 日");
      assert.notEqual(await results.innerText(),initial);
      await click(main,"全部验证期");
      await main.getByLabel("成交组合").selectOption("1");
      await main.getByLabel("竞赛排序").selectOption("2");
      const dd=await rank.locator("tbody tr").evaluateAll(rows=>rows.map(r=>parseFloat(r.cells[3].innerText)));
      assert.ok(dd.every((p,i)=>p>=(dd[i-1]??0)));
      await bounds(main);
    }
    await main.getByLabel("查看候选组合").selectOption("6");
    await plan.locator("tbody a").first().click();
    await page.waitForURL(u=>u.hash==="#individual");
    const stock=main.locator("#individual");
    const detail=stock.locator('section[aria-label="个股盈利竞赛"]');
    await detail.waitFor();
    await click(stock,"5 日");
    await detail.getByRole("link").click();
    await main.getByRole("heading",{name:"盈利竞赛 · 5 日持有期"}).waitFor();
    assert.deepEqual(errors,[]);
    console.log(width,"passed");
    await page.close();
  }
}finally{await browser.close();}
