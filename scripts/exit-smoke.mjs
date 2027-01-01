import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const origin = checkedUrl(process.argv.slice(2).find(s => s !== "--local") || "http://127.0.0.1:8080");
const local = process.argv.includes("--local");
const browser = await chromium.launch({ channel: process.env.QA_BROWSER_CHANNEL || undefined });

async function click(scope, name) {
  await scope.getByRole("button", { name, exact: true }).click();
  await scope.getByRole("button", { name, exact: true, pressed: true }).waitFor();
}

async function bounds(scope) {
  assert.doesNotMatch(await scope.innerText(), /NaN|undefined|Infinity/);
  const overflow = await scope.evaluate(root => {
    const issues = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) issues.push("document");
    for (const el of [root, ...root.querySelectorAll("table,select,svg[role=img]")]) {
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
    const ranking = main.getByRole("table", { name: "退出策略排名", exact: true });
    const comparison = main.getByRole("table", { name: "同期收益对照", exact: true });
    const select = main.getByLabel("核对策略", { exact: true });
    const calibration = main.locator('section[aria-label="盈利概率校准"]');
    const timing = main.locator('section[aria-label="卖出时机验证"]');

    await visit("/contest?view=exit");
    await ranking.waitFor();
    await main.getByText(local ? /本机训练/ : /固定回测/).first().waitFor();
    for (const h of [1, 3, 5]) {
      await click(main, h + " 日");
      await main.getByRole("heading", { name: "退出策略 · " + h + " 日持有期", exact: true }).waitFor();
      await comparison.waitFor();
      await calibration.waitFor();
      await timing.waitFor();
      assert.equal(await ranking.locator("tbody tr").count(), 10);
      assert.equal(await comparison.locator("tbody tr").count(), 11);
      await bounds(main);

      await click(main, "往返 0.15%");
      const initial = await comparison.innerText();
      await click(main, "往返 0.30%");
      assert.notEqual(await comparison.innerText(), initial);
      await bounds(main);
      await click(main, "往返 0.15%");
      assert.equal(await comparison.innerText(), initial);

      assert.equal(await select.locator("option").count(), 11);
      for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, -1]) {
        await select.selectOption(String(i));
        assert.equal(await select.inputValue(), String(i));
        await bounds(calibration);
      }
      await bounds(main);
    }

    await visit("/contest?view=factors&symbol=sz000858&h=1");
    const layers = main.locator('[aria-label="内外趋势合成"]');
    await layers.waitFor();
    const text = await layers.innerText();
    assert.match(text, /内部/);
    assert.match(text, /外部/);
    await bounds(layers);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, "passed");
  }
} finally {
  await browser.close();
}
