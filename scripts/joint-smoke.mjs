import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const origin = checkedUrl(process.argv.slice(2).find(s => s !== "--local") || "http://127.0.0.1:8080");
const local = process.argv.includes("--local");
const browser = await chromium.launch({ channel: process.env.QA_BROWSER_CHANNEL || undefined });

async function bounds(scope) {
  assert.doesNotMatch(await scope.innerText(), /NaN|undefined|Infinity/);
  const overflow = await scope.evaluate(root => {
    const issues = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) issues.push("document");
    for (const el of [root, ...root.querySelectorAll("table,input,select,svg[role=img]")]) {
      const box = el.getBoundingClientRect();
      if (box.width && (box.left < -1 || box.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1)) {
        issues.push(el.getAttribute("aria-label") || el.tagName);
      }
    }
    return issues;
  });
  assert.deepEqual(overflow, []);
}

try {
  for (const width of [1360, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 920 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    const visit = path => page.goto(new URL(path, origin).href, { waitUntil: "domcontentloaded", timeout: 90000 });
    const main = page.locator("main");
    const table = name => main.getByRole("table", { name, exact: true });
    const ranking = table("联合盈利概率排名");
    const rows = ranking.locator("tbody tr");
    const search = main.getByLabel("查找联合预测股票", { exact: true });
    const nav = main.getByRole("navigation", { name: "模型实验" });
    const link = nav.getByRole("link", { name: "市场联合", exact: true });
    await visit("/contest?view=joint");
    await ranking.waitFor();
    assert.equal(await link.getAttribute("aria-current"), "page");
    await main.getByText(local ? /本机训练/ : /固定回测/).first().waitFor();
    for (const h of [1, 3, 5]) {
      const name = h + " 日";
      await main.getByRole("button", { name, exact: true }).click();
      await main.getByRole("button", { name, exact: true, pressed: true }).waitFor();
      await main.getByRole("heading", { name: "市场联合 · " + name + "持有期", exact: true }).waitFor();
      for (const [label, count] of [["联合策略排名", 6], ["策略差距分解", 4], ["预测验证", 4], ["联合盈利概率排名", 10]]) {
        await table(label).waitFor();
        assert.equal(await table(label).locator("tbody tr").count(), count, label);
      }
      const values = await rows.evaluateAll(trs => trs.map(r => r.cells[2].innerText.trim()));
      for (const [i, value] of values.entries()) {
        assert.match(value, /^\d+(?:\.\d+)?%/);
        assert.ok(parseFloat(value) <= (i ? parseFloat(values[i - 1]) : 100), "盈利概率顺序 " + values);
      }
      await bounds(main);
      await search.fill("600519");
      const stock = rows.locator('a[href*="/stock/600519"]');
      await stock.waitFor();
      assert.equal(await rows.count(), 1);
      await bounds(main);
      if (h !== 5) {
        await search.fill("");
        await rows.nth(9).waitFor();
      } else {
        await stock.click();
      }
    }
    await page.waitForURL(url => url.pathname === "/stock/600519" && url.hash === "#individual");
    const individual = main.locator("#individual");
    await individual.getByText(/联合盈利概率/).first().waitFor();
    await bounds(individual);
    await visit("/forecast-ranking");
    await main.getByRole("link", { name: "市场联合 · 大盘方向与个股强弱 →", exact: true }).click();
    await page.waitForURL(url => url.pathname === "/contest" && url.searchParams.get("view") === "joint");
    await ranking.waitFor();
    await bounds(main);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, "passed");
  }
} finally {
  await browser.close();
}
