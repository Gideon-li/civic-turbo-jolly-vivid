import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const base = checkedUrl(process.argv[2] || "http://127.0.0.1:8081");
const mode = new URL(base).port === "8080" ? "dev" : "production";
mkdirSync("screenshots", { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.QA_BROWSER_CHANNEL || undefined });
const results = [];
try {
  for (const [name, width, height] of [["desktop", 1360, 1000], ["mobile", 390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const go = async (path) => {
      await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded" });
      // SSR controls render before hydration; wait for the market effect before interacting.
      await page.waitForFunction(() => /行情同步中|行情快照已获取|行情同步提示/.test(document.body.innerText));
    };
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    await go("/forecast-ranking");
    await page.getByRole("button", { name: /^科创板/ }).click();
    await page.getByRole("combobox", { name: "行业", exact: true }).selectOption("电子");
    await page.getByLabel("搜索证券").fill("寒武");
    await page.getByRole("button", { name: "计算当前范围（1）", exact: true }).waitFor();
    await page.getByLabel("搜索证券").fill("");
    await page.getByRole("button", { name: "计算当前范围（3）", exact: true }).click();
    await page.getByText(/计算完成 3 \/ 3/).waitFor({ timeout: 60_000 });
    const rows = width >= 768 ? page.locator('table[aria-label="准确率排名"] tbody tr') : page.locator('[aria-label="准确率排名移动版"] article');
    assert.ok(await rows.count() > 0 && await rows.count() <= 3);
    if (await rows.count() < 3) assert.ok(await page.locator("details li").count() > 0);
    await page.getByRole("button", { name: "1 周（5 日）", exact: true }).click();
    await page.getByLabel("排名依据").selectOption("lift");
    assert.ok(await rows.count() > 0 && await rows.count() <= 3);
    assert.match(await rows.first().innerText(), /60 个不重叠样本/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: `screenshots/${mode}-wf2-ranking-${name}.png`, fullPage: true });
    if (width >= 768) {
      // Changing the scope cancels acceptance of any outstanding old-scope batches.
      await page.getByRole("button", { name: "清除筛选", exact: true }).click();
      await page.getByRole("button", { name: "计算当前范围（48）", exact: true }).click();
      await page.getByRole("button", { name: /^港股/ }).click();
      await page.getByRole("button", { name: "计算当前范围（7）", exact: true }).waitFor();
      assert.equal(await rows.count(), 0);
      await page.getByRole("button", { name: "计算当前范围（7）", exact: true }).click();
      await page.getByText(/计算完成 7 \/ 7/).waitFor({ timeout: 90_000 });
      assert.ok(await rows.count() > 0);
      await page.getByRole("button", { name: "清除筛选", exact: true }).click();
      await page.getByRole("button", { name: "计算当前范围（48）", exact: true }).click();
      await page.getByText(/计算完成 48 \/ 48/).waitFor({ timeout: 180_000 });
      assert.ok(await rows.count() > 0);
    }
    const summary = await page.locator("main").innerText();
    await go("/quotes");
    await page.getByRole("button", { name: /^沪深/ }).click();
    await page.getByLabel("搜索证券").fill("688");
    assert.equal(await page.locator("main tbody tr").count(), 3);
    await page.getByRole("combobox", { name: "行业", exact: true }).selectOption("银行");
    await page.getByText("当前筛选没有匹配证券。可切换市场、行业或清除筛选。").waitFor();
    await go("/forecast");
    await page.getByRole("button", { name: /^科创板/ }).click();
    assert.equal(await page.getByLabel("选择研究标的").locator("option").count(), 3);
    await page.getByLabel("搜索证券").fill("不存在的证券");
    await page.getByText("没有符合条件的研究标的，请调整筛选。").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    results.push({ viewport: name, passed: errors.length === 0, errors, summary });
    await page.close();
  }
  writeFileSync(`screenshots/${mode}-wf2-ranking-verdict.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results.map(({ summary, ...result }) => result), null, 2));
  assert.ok(results.every((result) => result.passed));
} finally { await browser.close(); }
