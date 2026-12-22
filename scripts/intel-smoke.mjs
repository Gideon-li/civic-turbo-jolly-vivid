import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const origin = checkedUrl(process.argv.slice(2).find(arg => arg !== "--local") || "http://127.0.0.1:8080");
const local = process.argv.includes("--local");
const models = ["情报组合", "政策增强", "新闻增强", "行业热度", "公告增强", "全部情报"];
const competitors = [...models, "原竞赛组合"];
const periods = ["1 日", "3 日", "5 日"];
const click = (scope, name) => scope.getByRole("button", { name, exact: true }).click();
async function changePeriod(scope, name) {
  await click(scope, name);
  await scope.getByRole("button", { name, exact: true, pressed: true }).waitFor();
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
    const contest = main.getByRole("table", { name: "情报竞赛", exact: true });
    const ranking = main.getByRole("table", { name: "概率排名", exact: true });
    const stock = main.locator('[aria-label="个股情报"]');
    const checkContest = async () => {
      const rows = contest.locator("tbody tr");
      await rows.nth(6).waitFor();
      assert.equal(await rows.count(), 7);
      for (const label of competitors) assert.equal(await rows.filter({ hasText: label }).count(), 1, label);
    };
    const shot = async (part, section) => {
      await section.waitFor();
      const fits = await section.evaluate(el => {
        const inBounds = elem => {
          const box = elem.getBoundingClientRect();
          return box.left >= -1 && box.right <= innerWidth + 1 && elem.scrollWidth <= elem.clientWidth + 1;
        };
        return document.documentElement.scrollWidth <= innerWidth + 1 &&
          inBounds(el) && [...el.querySelectorAll("table")].every(inBounds);
      });
      assert.ok(fits, device + " " + part + " clipped content");
      await page.screenshot({ path: "screenshots/intel-" + part + "-" + device + ".png" });
    };

    await page.goto(origin + "/contest?view=intel", { waitUntil: "domcontentloaded", timeout: 90000 });
    await checkContest();
    await shot("history", contest);
    for (const h of periods) {
      await changePeriod(main, h);
      await checkContest();
      assert.match(await contest.innerText(), /\d+(\.\d+)?%/);
    }
    await click(main, "近 60 期");
    await checkContest();
    await shot("recent", contest);
    await click(main, "真实留存");
    await main.getByText(local ? /已留存/ : /仅在本机/).first().waitFor();
    await checkContest();
    await shot("actual", contest);
    await click(main, "全部历史");
    await checkContest();
    await main.getByRole("link", { name: "概率排名", exact: true }).click();

    const select = main.getByLabel("排名模型", { exact: true });
    const board = main.getByLabel("上市板块", { exact: true });
    const ranked = ranking.locator("tbody tr");
    for (const [index, label] of models.entries()) {
      const value = String(15 + index);
      await select.locator('option[value="' + value + '"]:not(:disabled)').waitFor({ state: "attached" });
      await select.selectOption(value);
      assert.ok((await select.locator("option:checked").textContent()).includes(label));
      await ranked.nth(19).waitFor();
      const p = (await ranked.locator("td:nth-child(2)").allTextContents()).map(parseFloat);
      assert.equal(p.length, 20, label);
      assert.ok(p.every((v, i) => v >= 0 && v <= 100 && (!i || v <= p[i - 1])), label);
    }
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
    for (const h of periods) {
      await changePeriod(individual, h);
      await stock.waitFor();
      const text = await stock.innerText();
      for (const term of ["政策", "新闻", "公告", "行业", "%"]) assert.ok(text.includes(term), h + " " + term);
    }
    await stock.evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
    await shot("stock", stock);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(device, "passed");
  }
} finally {
  await browser.close();
}
