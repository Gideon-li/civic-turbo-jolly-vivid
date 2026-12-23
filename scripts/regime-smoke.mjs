import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const origin = checkedUrl(process.argv.slice(2).find(arg => arg !== "--local") || "http://127.0.0.1:8080");
const local = process.argv.includes("--local");
const periods = ["1 日", "3 日", "5 日"];
const button = (scope, name, pressed) => scope.getByRole("button", { name, exact: true, pressed });
async function changePeriod(scope, name) {
  await button(scope, name).click();
  await button(scope, name, true).waitFor();
}

const browser = await chromium.launch({ channel: process.env.QA_BROWSER_CHANNEL || undefined });
mkdirSync("screenshots", { recursive: true });
try {
  for (const [device, width, height] of [["desktop", 1360, 990], ["mobile", 390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    const main = page.locator("main");
    const overview = main.locator('[aria-label="行情识别"]');
    const validation = main.locator('[aria-label="筛选验证"]');
    const contest = main.getByRole("table", { name: "分行情竞争", exact: true });
    const group = main.getByLabel("回测行情", { exact: true });
    const checkContest = async () => {
      const rows = contest.locator("tbody tr");
      await rows.nth(9).waitFor();
      assert.equal(await rows.count(), 10);
      assert.equal(new Set(await rows.locator(":scope > :first-child").allTextContents()).size, 10);
      await main.getByText(/首发|已留存|真实留存|留存记录/).first().waitFor();
      assert.doesNotMatch(await validation.innerText(), /NaN|Infinity|undefined/);
    };
    const shot = async (part, section) => {
      await section.waitFor();
      const fits = await section.evaluate(el => {
        el.scrollIntoView({ block: "start", behavior: "instant" });
        window.scrollBy({ top: -72, behavior: "instant" });
        const inBounds = node => {
          const rect = node.getBoundingClientRect();
          return rect.left >= -1 && rect.right <= innerWidth + 1 && node.scrollWidth <= node.clientWidth + 1;
        };
        return document.documentElement.scrollWidth <= innerWidth + 1 &&
          inBounds(el) && [...el.querySelectorAll("table")].every(inBounds);
      });
      assert.ok(fits, device + " " + part + " clipped content");
      await page.screenshot({ path: "screenshots/regime-" + part + "-" + device + ".png" });
    };

    await page.goto(new URL("/contest?view=regime", origin).href, { waitUntil: "domcontentloaded", timeout: 90000 });
    await checkContest();
    await main.getByText(local ? /本机训练/ : /固定回测/).first().waitFor();
    await shot("overview", overview);
    for (const h of periods) {
      await changePeriod(main, h);
      await checkContest();
      assert.match(await contest.innerText(), /\d+(\.\d+)?%/);
    }
    await shot("history", contest);
    for (const value of ["bull", "bear", "range", "policy", "rotation", "all"]) {
      await group.selectOption(value);
      assert.equal(await group.inputValue(), value);
      await checkContest();
    }
    const history = await validation.innerText();
    await button(validation, "近 60 期").click();
    await checkContest();
    assert.notEqual(await validation.innerText(), history);
    await shot("recent", validation);
    await button(validation, "全部历史").click();
    await checkContest();
    assert.equal(await validation.innerText(), history);

    await main.getByRole("link", { name: "高置信度排名", exact: true }).click();
    await page.waitForURL(({ pathname, searchParams: s }) => pathname === "/contest" &&
      s.get("view") === "ranking" && s.get("ml") === "regime" && s.get("high") === "true" && s.get("h") === "5");
    const select = main.getByLabel("排名模型", { exact: true });
    await select.locator('option[value="21"]:not(:disabled)').waitFor({ state: "attached" });
    assert.equal(await select.inputValue(), "21");
    const toggle = "仅看高置信度";
    await button(main, toggle, true).waitFor();
    const ranking = main.getByRole("table", { name: "概率排名", exact: true });
    const ranked = ranking.locator("tbody tr");
    const checkSort = async () => {
      const p = (await ranked.locator("td:nth-child(2)").allTextContents()).map(parseFloat);
      assert.ok(p.length > 0 && p.every((v, i) => v >= 0 && v <= 100 && (!i || v <= p[i - 1])));
    };
    // The filter may legitimately abstain on every stock.
    const panel = select.locator("xpath=ancestor::section[1]");
    if (await ranked.count()) await checkSort();
    else assert.match(await panel.innerText(), /0 只|暂无|没有|未入选|未达到|无符合|未达标/);
    await shot("high", panel);
    await button(main, toggle, true).click();
    await button(main, toggle, false).waitFor();
    await ranked.nth(19).waitFor();
    assert.equal(await ranked.count(), 20);
    assert.equal(await select.inputValue(), "21");
    await checkSort();
    const board = main.getByLabel("上市板块", { exact: true });
    await board.selectOption("科创板");
    const codes = await ranked.locator("td:first-child a span").allTextContents();
    assert.ok(codes.length > 0 && codes.every(code => /^688\d{3}$/.test(code.trim())));
    await shot("ranking", ranking);
    await board.selectOption("全部");
    await main.getByLabel("搜索股票", { exact: true }).fill("600519");
    const link = ranked.locator('a[href*="/stock/600519"]');
    await link.waitFor();
    assert.equal(await ranked.count(), 1);
    await link.click();
    await page.waitForURL(url => url.pathname === "/stock/600519" && url.hash === "#individual");
    const individual = main.locator("#individual");
    const stock = individual.locator('[aria-label="个股分行情"]');
    for (const h of periods) {
      await changePeriod(individual, h);
      await stock.waitFor();
      const text = await stock.innerText();
      for (const term of ["上涨概率", "高置信度", "%"]) assert.ok(text.includes(term), h + " " + term);
    }
    await shot("stock", stock);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(device, "passed");
  }
} finally {
  await browser.close();
}
