import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const origin = checkedUrl(process.argv.slice(2).find(arg => arg !== "--local") || "http://127.0.0.1:8080");
const local = process.argv.includes("--local");
const periods = ["1 日", "3 日", "5 日"];
const button = (scope, name, pressed) => scope.getByRole("button", { name, exact: true, pressed });
const table = (scope, name) => scope.getByRole("table", { name, exact: true });
const label = (scope, name) => scope.getByLabel(name, { exact: true });
const pct = /\d+(?:\.\d+)?%/;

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
  for (const text of await rows.allInnerTexts()) {
    assert.match(text, pct);
    assert.doesNotMatch(text, /NaN|Infinity|undefined/);
  }
  return names;
}

async function checkRanking(rows) {
  const cells = await rows.locator("td:nth-child(2)").allInnerTexts();
  const probs = cells.map(parseFloat);
  assert.ok(probs.length > 0 && probs.every((p, i) =>
    pct.test(cells[i]) && p >= 0 && p <= 100 && (!i || p <= probs[i - 1])), "invalid probability order");
}

async function checkPair(scope) {
  const comparator = label(scope, "对照模型"), challenger = label(scope, "比较模型");
  const names = await checkTable(table(scope, "同样本命中率"), 2);
  const ids = await Promise.all([comparator.inputValue(), challenger.inputValue()]);
  assert.notEqual(ids[0], ids[1]);
  for (const [i, select] of [comparator, challenger].entries()) {
    assert.equal(await select.locator("option:checked").textContent(), names[i]);
    assert.equal(await select.locator('option[value="' + ids[1-i] + '"]').evaluate(o => o.matches(":disabled")), true);
  }
  const text = await scope.innerText();
  assert.match(text, /方向分歧率\s*\d+(?:\.\d+)?%/);
  assert.match(text, /平均概率绝对差\s*\d+(?:\.\d+)?\s*个百分点/);
  assert.match(text, /方向命中率变化\s*[+-]?\d+(?:\.\d+)?\s*个百分点/);
  const flipped = text.match(/有\s*([\d,]+)\s*次方向不同[\s\S]*?改对\s*([\d,]+)\s*次，改错\s*([\d,]+)\s*次/);
  if (flipped) {
    const [count, fixes, breaks] = flipped.slice(1).map(v => Number(v.replaceAll(",", "")));
    assert.equal(count, fixes + breaks);
  } else assert.match(text, /方向全部一致/);
  return ids;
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
    const visit = view => page.goto(new URL("/contest?view=" + view, origin).href,
      { waitUntil: "domcontentloaded", timeout: 90000 });
    const shot = async (part, el) => {
      await el.waitFor();
      assert.doesNotMatch(await el.innerText(), /NaN|Infinity|undefined/);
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
      await page.screenshot({ path: "screenshots/capital-" + part + "-" + device + ".png", animations: "disabled" });
    };

    await visit("capital");
    const race = main.locator('section[aria-label="资金行为竞赛"]');
    const risk = main.locator('section[aria-label="资金模拟"]');
    const contest = table(main, "资金模型竞争");
    await race.waitFor();
    await main.getByText(local ? /本机训练/ : /固定回测/).first().waitFor();
    await shot("overview", race);
    for (const h of periods) {
      await switchTo(main, h);
      await checkTable(contest, 7);
      await risk.waitFor();
      assert.match(await risk.innerText(), /回撤/);
    }
    await shot("models", contest);
    const cost = "成本 0.15%", stress = "成本 0.30%";
    await button(main, cost).click();
    await button(main, stress).waitFor();
    await shot("risk", risk);
    await button(main, stress).click();
    await button(main, cost).waitFor();

    await main.getByRole("link", { name: "资金组合排名", exact: true }).click();
    await page.waitForURL(({ pathname, searchParams: s }) =>
      pathname === "/contest" && s.get("view") === "ranking" && s.get("ml") === "capital");
    const select = label(main, "排名模型");
    await select.locator('option[value="22"]:not(:disabled)').waitFor({ state: "attached" });
    assert.equal(await select.inputValue(), "22");
    const toggle = "仅看校准入选";
    const ranking = table(main, "概率排名"), rows = ranking.locator("tbody tr");
    await rows.nth(19).waitFor();
    await checkRanking(rows);
    const original = await rows.locator("td:first-child a span").allTextContents();
    assert.equal(original.length, 20);
    await button(main, toggle, false).click();
    await button(main, toggle, true).waitFor();
    const panel = select.locator("xpath=ancestor::section[1]");
    if (await rows.count()) await checkRanking(rows);
    else assert.match(await panel.innerText(), /0 只|暂无|没有|未入选|未达到|无符合|未达标/);
    await shot("selected", panel);
    await button(main, toggle, true).click();
    await button(main, toggle, false).waitFor();
    await rows.nth(19).waitFor();
    assert.deepEqual(await rows.locator("td:first-child a span").allTextContents(), original);
    await checkRanking(rows);
    const board = label(main, "上市板块");
    await board.selectOption("科创板");
    const codes = await rows.locator("td:first-child a span").allTextContents();
    assert.ok(codes.length && codes.every(code => /^688\d{3}$/.test(code.trim())));
    await shot("ranking", ranking);
    await board.selectOption("全部");
    await label(main, "搜索股票").fill("600519");
    const link = rows.locator('a[href*="/stock/600519"]');
    await link.waitFor();
    assert.equal(await rows.count(), 1);
    await link.click();
    await page.waitForURL(url => url.pathname === "/stock/600519" && url.hash === "#individual");
    const individual = main.locator("#individual");
    const stock = individual.locator('section[aria-label="个股资金行为"]');
    for (const h of periods) {
      await switchTo(individual, h);
      await stock.waitFor();
      const content = await stock.innerText();
      assert.match(content, pct);
      assert.match(content, /资金|入选/);
    }
    await shot("stock", stock);

    await visit("difference");
    const diff = main.locator('section[aria-label="模型差异"]');
    await diff.waitFor();
    for (const [i, name] of ["动态修正", "分层排盘", "机器学习", "资金行为"].entries()) {
      await switchTo(diff, name);
      const ids = await checkPair(diff);
      await shot("difference-" + i, diff);
      await button(diff, "交换模型").click();
      assert.deepEqual(await checkPair(diff), [ids[1], ids[0]]);
      const selectA = label(diff, "对照模型"), selectB = label(diff, "比较模型");
      const other = await selectA.locator("option:enabled:not(:checked)").first().getAttribute("value");
      assert.ok(other !== null);
      await selectA.selectOption(other);
      await selectB.selectOption(ids[1]);
      assert.deepEqual(await checkPair(diff), [other, ids[1]]);
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(device, "passed");
  }
} finally {
  await browser.close();
}
