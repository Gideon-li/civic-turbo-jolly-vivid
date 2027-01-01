import assert from "node:assert/strict";
import {chromium} from "playwright";
import {mkdirSync} from "node:fs";
import {checkedUrl} from "./browser-guard.mjs";

const origin=checkedUrl(process.argv[2] || "http://127.0.0.1:8080");
const local=process.argv.includes("--local");
const browser=await chromium.launch({channel:process.env.QA_BROWSER_CHANNEL||undefined});
mkdirSync("screenshots",{recursive:true});
try {
  for(const [device,width,height] of [["desktop",1360,990],["mobile",390,844]]){
    const page=await browser.newPage({viewport:{width,height}});
    const errors=[];
    page.on("console",m=>{if(m.type()==="error")errors.push(m.text());});
    page.on("pageerror",e=>errors.push(e.message));
    const panel=page.locator("#individual");
    const click=label=>panel.getByRole("button",{name:label,exact:true}).click();
    const shot=async name=>{
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+" overflow");
      await page.screenshot({path:"screenshots/individual-"+name+"-"+device+".png"});
    };
    await page.goto(origin+"/stock/600519#individual",{waitUntil:"domcontentloaded"});
    const layered=panel.getByRole("region",{name:"内外趋势合成"});
    await layered.waitFor();
    assert.equal(await panel.locator("[data-forecaster]").count(),7);
    const labels=["紫微参照","八字参照","八字紫微＋奇门"];
    for(const h of ["1 日","3 日","5 日","自然月","自然年"]){
      await click(h);
      await layered.getByText(h+" · 排盘参考日",{exact:false}).waitFor();
      assert.equal(await layered.locator("dd").count(),4);
      const summary=await layered.innerText();
      for(const label of ["个股内部","市场外部","合成分","预测涨跌幅","平均绝对误差"])assert.ok(summary.includes(label),summary);
      assert.doesNotMatch(summary,/NaN|undefined|Infinity/);
      assert.match(await layered.locator("dd").last().innerText(),/%/);
      for(const [i,label] of labels.entries()){
        const data=await panel.locator('[data-forecaster="'+(i+3)+'"]').innerText();
        assert.ok(data.includes(label)&&data.includes("%")&&data.includes("/"),data);
        assert.equal(data.includes("仅参照"),i<2);
      }
    }
    await click("1 日");
    if(local){
      await panel.getByText(/最近训练/).waitFor();
      await panel.getByText("查看本期排盘信号与训练系数").click();
      const fit=panel.locator('[aria-label="合成模型系数"]');
      assert.equal(await fit.getByText("中性截距",{exact:true}).count(),1);
      assert.match(await fit.innerText(),/贡献/);
      assert.match(await panel.locator('[aria-label="个股内部信号"]').innerText(),/流年/);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"coefficient overflow");
      await panel.getByText("查看本期排盘信号与训练系数").click();
    }
    await panel.evaluate(e=>e.scrollIntoView({block:"start",behavior:"instant"}));
    await shot("stock");
    await click("真实留存");
    await panel.getByText(local?/尚无到期的首次预测|命中率只统计首次/:/真实记录仅保存在本机部署版/).first().waitFor();
    await click("分时");
    await panel.locator('[data-slot="未时"]').waitFor();
    assert.equal(await panel.locator("[data-slot]").count(),3);
    for(const slot of await panel.locator("[data-slot]").allInnerTexts()){
      assert.match(slot,/个股合成分 [+-]?\d/);
      assert.match(slot,/市场奇门分 [+-]?\d/);
    }
    await panel.evaluate(e=>e.scrollIntoView({block:"start",behavior:"instant"}));
    await shot("hours");
    await page.goto(origin+"/contest?view=ranking",{waitUntil:"domcontentloaded"});
    const selector=page.getByLabel("排名模型");
    await page.waitForFunction(()=>document.querySelector('option[value="10"]:not(:disabled)'));
    for (let i=7;i<=10;i++){
      await selector.selectOption(String(i));
      const p=(await page.locator("main tbody td:nth-child(2)>span").allTextContents()).map(parseFloat);
      assert.ok(p.length===20&&p.every((x,j)=>!j||x<=p[j-1]));
    }
    await page.getByLabel("搜索股票").fill("600009");
    await page.locator('main a[href*="/stock/600009"]').click();
    await panel.locator("[data-forecaster]").getByText("八字紫微＋奇门",{exact:true}).waitFor();
    await layered.waitFor();
    assert.equal(await panel.locator("[data-forecaster]").count(),7);
    await shot("expanded");
    assert.deepEqual(errors,[]);
    await page.close();
    console.log(device,"ok");
  }
}finally{await browser.close()}
