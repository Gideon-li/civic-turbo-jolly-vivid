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
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(`${base}/forecast`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /1 个交易日.*收盘收益估计/ }).waitFor({ timeout: 45_000 });
    assert.equal(await page.getByRole("button", { name: /不重叠验证样本/ }).count(), 3);
    await page.getByRole("button", { name: /3 个交易日.*收盘收益估计/ }).click();
    await page.getByRole("heading", { name: "3 个交易日 · 验证明细" }).waitFor();
    const defaultText = await page.locator("main").innerText();
    assert.match(defaultText, /腾讯财经|东方财富/);
    assert.match(defaultText, /概率误差/);
    assert.match(defaultText, /个不重叠验证样本/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: `screenshots/${mode}-wf2-forecast-${name}.png`, fullPage: true });
    await page.getByLabel("选择研究标的").selectOption("hk00700");
    await page.getByRole("button", { name: /1 个交易日.*收盘收益估计/ }).waitFor({ timeout: 45_000 });
    assert.match(await page.locator("main").innerText(), /腾讯控股/);
    await page.goto(`${base}/stock/600519`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /1 个交易日.*收盘收益估计/ }).waitFor({ timeout: 45_000 });
    assert.match(await page.locator("main").innerText(), /贵州茅台/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    results.push({ viewport: name, errors, passed: errors.length === 0, excerpt: defaultText });
    await page.close();
  }
  writeFileSync(`screenshots/${mode}-wf2-forecast-verdict.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results.map(({ excerpt, ...result }) => result), null, 2));
  assert.ok(results.every((r) => r.passed), "Browser errors found");
} finally {
  await browser.close();
}
