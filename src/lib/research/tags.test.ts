import { test } from "node:test";
import assert from "node:assert/strict";
import { displayTags, matchesFilter, matchesStockFilters, stockIndustries } from "./tags.ts";
import { UNIVERSE } from "./universe.ts";

test("沪深 includes STAR and ChiNext while explicit main boards remain distinct", () => {
  for (const stock of UNIVERSE) {
    assert.equal(matchesFilter(stock, "沪深"), stock.board !== "港股", stock.code);
    assert.equal(matchesFilter(stock, "沪市主板"), stock.board === "沪市", stock.code);
    assert.equal(matchesFilter(stock, "深市主板"), stock.board === "深市主板", stock.code);
    assert.equal(matchesFilter(stock, "科创板"), stock.board === "科创板", stock.code);
    assert.equal(matchesFilter(stock, "创业板"), stock.board === "创业板", stock.code);
  }
  assert.ok(UNIVERSE.some((s) => s.board === "科创板"));
  assert.ok(UNIVERSE.some((s) => s.board === "创业板"));
});

test("board, industry and keyword filters compose without overriding each other", () => {
  const stock = UNIVERSE.find((s) => s.board === "科创板")!;
  assert.equal(matchesStockFilters(stock, "科创板", stock.industry, ` ${stock.code} `), true);
  assert.equal(matchesStockFilters(stock, "沪深", stock.industry, stock.name), true);
  assert.equal(matchesStockFilters(stock, "港股", stock.industry, stock.code), false);
  assert.equal(matchesStockFilters(stock, "科创板", "不存在的行业", stock.code), false);
  assert.equal(matchesStockFilters(stock, "科创板", stock.industry, "不存在的名称"), false);
  assert.equal(matchesStockFilters(stock, "全部", "", "   "), true);
});

test("新能源 preserves the curated cross-market theme and does not classify every growth stock", () => {
  const energy = UNIVERSE.find((s) => s.code === "300750")!;
  const hkEnergy = UNIVERSE.find((s) => s.code === "01211")!;
  const nonEnergy = UNIVERSE.find((s) => s.code === "600519")!;
  assert.equal(matchesFilter(energy, "新能源"), true);
  assert.equal(matchesFilter(hkEnergy, "新能源"), true);
  assert.equal(matchesFilter(nonEnergy, "新能源"), false);
});

test("industry choices come from the supplied pool and static tags do not claim Connect eligibility", () => {
  const stocks = UNIVERSE.slice(0, 4);
  assert.deepEqual(new Set(stockIndustries(stocks)), new Set(stocks.map((s) => s.industry)));
  assert.deepEqual(stockIndustries([]), []);
  assert.deepEqual(stockIndustries([...stocks, ...stocks]), stockIndustries(stocks));
  for (const stock of UNIVERSE) assert.equal(displayTags(stock).includes("港股通"), false);
});
