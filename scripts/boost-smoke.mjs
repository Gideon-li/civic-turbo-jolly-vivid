import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const origin = checkedUrl(process.argv.slice(2).find(arg => arg !== "--local") || "http://127.0.0.1:8080");
const local = process.argv.includes("--local");
const models = ["竞赛组合", "XGBoost", "LightGBM", "CatBoost"];
const competitors = [...models, "逻辑回归", "浅树组合", "原动态组合"];
const periods = ["1 日", "3 日", "5 日"];
const button = (region, name) => region.getByRole("button", { name, exact: true });
const browser = await chromium.launch({ channel: process.env.QA_BROWSER_CHANNEL || undefined });
mkdirSync("screenshots", { recursive: true });
try {
  for (const [size, width, height] of [["desktop", 1360, 990], ["mobile", 390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    const main = page.locator("main");
    const table = main.getByRole("table", { name: "机器学习竞赛", exact: true });
    const rows = table.locator("tbody tr");
    const shot = async name => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        size + " " + name + " overflow");
      assert.ok(await main.locator("table[aria-label='机器学习竞赛'], [aria-label='个股机器学习'] table, table[aria-label='概率排名']").evaluateAll(
        tables => tables.length > 0 && tables.every(t => {
          const rect = t.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth + 1 && t.scrollWidth <= t.clientWidth + 1;
        })), size + " " + name + " clipped table");
      await page.screenshot({ path: "screenshots/boost-" + name + "-" + size + ".png" });
    };
    const checkTable = async () => {
      await rows.nth(6).waitFor();
      assert.equal(await rows.count(), 7);
      for (const model of competitors) {
        assert.equal(await rows.filter({ hasText: model }).count(), 1, model);
      }
    };
    await page.goto(origin + "/contest?view=boost", { waitUntil: "domcontentloaded", timeout: 90000 });
    await checkTable();
    await shot("history");
    for (const sort of ["direction", "top", "brier"]) {
      await main.getByLabel("竞赛排序").selectOption(sort);
      const column = { direction: 2, top: 5, brier: 3 }[sort];
      const values = (await rows.locator("td:nth-child(" + column + ")").allTextContents()).slice(0, 5).map(parseFloat);
      assert.ok(values.length === 5 && values.every((p, i) =>
        Number.isFinite(p) && (!i || (sort === "brier" ? p >= values[i - 1] : p <= values[i - 1]))), sort);
    }
    for (const h of periods) {
      await button(main, h).click();
      await main.getByRole("button", { name: h, exact: true, pressed: true }).waitFor();
      await checkTable();
    }
    await button(main, "近 60 期").click();
    await checkTable();
    await shot("recent");
    await button(main, "真实留存").click();
    await main.getByText(local ? /已留存/ : /仅在本机/).first().waitFor();
    await checkTable();
    await shot("actual");
    await button(main, "全部历史").click();
    await checkTable();
    await main.getByRole("link", { name: "概率排名", exact: true }).click();
    const model = main.getByLabel("排名模型", { exact: true });
    const board = main.getByLabel("上市板块", { exact: true });
    const ranked = main.getByRole("table", { name: "概率排名" }).locator("tbody tr");
    for (const [index, label] of models.entries()) {
      const value = String(11 + index);
      await model.locator('option[value="' + value + '"]:not(:disabled)').waitFor({ state: "attached" });
      await model.selectOption(value);
      assert.ok((await model.locator("option:checked").textContent()).includes(label));
      await ranked.nth(19).waitFor();
      const probabilities = (await ranked.locator("td:nth-child(2)").allTextContents()).map(parseFloat);
      assert.equal(probabilities.length, 20);
      assert.ok(probabilities.every((p, i) => p >= 0 && p <= 100 && (!i || p <= probabilities[i - 1])), label);
    }
    await board.selectOption("科创板");
    const codes = await ranked.locator("td:first-child a span").allTextContents();
    assert.ok(codes.length > 0 && codes.every(code => code.startsWith("688")));
    await shot("ranking");
    await board.selectOption("全部");
    await main.getByLabel("搜索股票", { exact: true }).fill("600519");
    const stockLink = ranked.locator('a[href*="/stock/600519"]');
    await stockLink.waitFor();
    assert.equal(await ranked.count(), 1);
    await stockLink.click();
    await page.waitForURL(url => url.pathname === "/stock/600519" && url.hash === "#individual");
    const individual = main.locator("#individual");
    const stock = main.locator('[aria-label="个股机器学习"]');
    for (const h of periods) {
      await button(individual, h).click();
      await individual.getByRole("button", { name: h, exact: true, pressed: true }).waitFor();
      await stock.waitFor();
      const text = await stock.innerText();
      for (const name of models) assert.ok(text.includes(name), h + " " + name);
      assert.ok(text.includes("%"), h);
    }
    await stock.evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
    await shot("stock");
    assert.deepEqual(errors, []);
    await page.close();
    console.log(size, "passed");
  }
} finally {
  await browser.close();
}
