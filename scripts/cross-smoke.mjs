import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const origin = checkedUrl(process.argv.slice(2).find(arg => arg !== "--local") || "http://127.0.0.1:8080");
const local = process.argv.includes("--local");
const periods = ["1 日", "3 日", "5 日"];
const button = (scope, name, pressed) => scope.getByRole("button", { name, exact: true, pressed });
const table = (scope, name) => scope.getByRole("table", { name, exact: true });
const pct = /(\d+(?:\.\d+)?)%/;
const invalid = /NaN|Infinity|undefined/;

async function switchTo(scope, name) {
  await button(scope, name).click();
  await button(scope, name, true).waitFor();
}

async function checkTable(el, count) {
  const rows = el.locator("tbody tr");
  await rows.nth(count - 1).waitFor();
  assert.equal(await rows.count(), count);
  const names = await rows.locator(":scope > :first-child").allInnerTexts();
  assert.equal(new Set(names).size, count);
  const text = await el.innerText();
  assert.doesNotMatch(text, invalid);
  assert.match(text, /\d/);
  return text;
}

async function checkRanking(el, count) {
  const rows = el.locator("tbody tr");
  await rows.nth((count ?? 1) - 1).waitFor();
  const entries = await rows.evaluateAll(nodes => nodes.map(tr => ({
    stock: tr.cells[0].innerText, href: tr.cells[0].querySelector("a")?.href, value: tr.cells[1].innerText,
  })));
  if (count !== undefined) assert.equal(entries.length, count);
  assert.ok(entries.length > 0);
  const codes = [];
  let prior = 100;
  for (const { stock, href, value } of entries) {
    const code = stock.match(/\d{6}/)?.[0];
    assert.ok(code && href, "Missing stock code or individual link in " + stock);
    const url = new URL(href);
    assert.equal(url.origin, new URL(origin).origin);
    assert.equal(url.pathname, "/stock/" + code);
    assert.equal(url.hash, "#individual");
    const probability = Number(value.match(pct)?.[1]);
    assert.ok(probability >= 0 && probability <= prior, "Invalid probability order at " + code + " " + value);
    prior = probability;
    codes.push(code);
  }
  assert.equal(new Set(codes).size, entries.length);
  return codes;
}

const browser = await chromium.launch({ channel: process.env.QA_BROWSER_CHANNEL || undefined });
mkdirSync("screenshots", { recursive: true });
try {
  for (const [device, width, height] of [["desktop", 1360, 990], ["mobile", 390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    page.on("console", msg => {
      if (msg.type() === "error") errors.push(msg.text() + " " + msg.location().url);
    });
    const shot = async (part, el) => {
      await el.waitFor();
      assert.doesNotMatch(await el.innerText(), invalid);
      const fits = await el.evaluate(root => {
        root.scrollIntoView({ block: "start", behavior: "instant" });
        window.scrollBy({ top: -72, behavior: "instant" });
        const inBounds = node => {
          const r = node.getBoundingClientRect();
          return r.left >= -1 && r.right <= innerWidth + 1 && node.scrollWidth <= node.clientWidth + 1;
        };
        return document.documentElement.scrollWidth <= innerWidth + 1 &&
          inBounds(root) && [...root.querySelectorAll("table")].every(inBounds);
      });
      assert.ok(fits, device + " " + part + " clipped content");
      await page.screenshot({ path: "screenshots/cross-" + part + "-" + device + ".png", animations: "disabled" });
    };
    await page.goto(new URL("/contest?view=cross", origin).href, { waitUntil: "domcontentloaded", timeout: 90000 });
    const main = page.locator("main");
    const overview = main.locator('section[aria-label="横截面选股"]');
    const ranking = table(main, "跑赢概率排名");
    const contest = table(main, "独立模型竞赛");
    const ablation = table(main, "逐组剔除");
    const risk = table(main, "前十扣费模拟");
    await overview.waitFor();
    await main.getByText(local ? /本机训练/ : /固定回测/).first().waitFor();
    await shot("overview", overview);
    for (const h of periods) {
      await switchTo(main, h);
      await overview.waitFor();
      await checkRanking(ranking, 10);
      await checkTable(contest, 9);
      await checkTable(ablation, 6);
      await checkTable(risk, 9);
    }
    await shot("ranking", ranking);
    await shot("contest", contest);
    await shot("ablation", ablation);
    const base = await risk.innerText();
    await button(main, "成本 0.15%").click();
    await button(main, "成本 0.30%").waitFor();
    assert.notEqual(await checkTable(risk, 9), base);
    await shot("risk", risk);
    await button(main, "成本 0.30%").click();
    await button(main, "成本 0.15%").waitFor();
    assert.equal(await checkTable(risk, 9), base);

    const board = main.locator('select[aria-label="选股板块"]');
    assert.equal(await board.inputValue(), "全部");
    await board.selectOption("科创板");
    const codes = await checkRanking(ranking);
    assert.ok(codes.every(code => /^688\d{3}$/.test(code)));
    await shot("star", ranking);
    await board.selectOption("全部");
    await main.locator('input[aria-label="查找选股股票"]').fill("600519");
    const link = ranking.locator('tbody a[href*="/stock/600519"]');
    await link.waitFor();
    assert.deepEqual(await checkRanking(ranking, 1), ["600519"]);
    await link.click();
    await page.waitForURL(url => url.pathname === "/stock/600519" && url.hash === "#individual");
    const individual = main.locator("#individual");
    const stock = individual.locator('section[aria-label="个股超额预测"]');
    for (const h of periods) {
      await switchTo(individual, h);
      await stock.waitFor();
      const text = await stock.innerText();
      assert.match(text, pct);
      assert.match(text, /跑赢|超额/);
      assert.doesNotMatch(text, invalid);
    }
    await shot("stock", stock);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(device, "passed");
  }
} finally {
  await browser.close();
}
