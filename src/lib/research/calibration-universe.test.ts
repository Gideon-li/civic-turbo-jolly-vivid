import assert from "node:assert/strict";
import { test } from "node:test";
import { CALIBRATION_UNIVERSE as stocks } from "./calibration-universe.ts";
import { UNIVERSE } from "./universe.ts";

test("calibration keeps the original mainland research universe and metadata intact", () => {
  const original = UNIVERSE.filter((s) => s.board !== "港股");
  assert.equal(original.length, 41);
  assert.deepEqual(
    stocks.filter((s) => !s.added),
    original.map(({ symbol, code, name, industry, board }) => ({
      symbol, code, name, industry, board, added: false,
    })),
  );
  assert.equal(stocks.filter((s) => s.added).length, 79);
  assert.equal(new Set(stocks.map((s) => s.code)).size, 120);
  assert.equal(new Set(stocks.map((s) => s.industry)).size, 22);
});

test("every calibration stock belongs to the correct mainland board, excluding index files", () => {
  const boards = {
    沪市: [/^sh60\d{4}$/, 51],
    深市主板: [/^sz00\d{4}$/, 33],
    创业板: [/^sz30[01]\d{3}$/, 20],
    科创板: [/^sh688\d{3}$/, 16],
  } as const;
  for (const [board, [pattern, count]] of Object.entries(boards)) {
    const group = stocks.filter((s) => s.board === board);
    assert.equal(group.length, count);
    for (const stock of group) {
      assert.match(stock.symbol, pattern);
      assert.equal(stock.symbol.slice(2), stock.code);
      assert.ok(stock.name.trim() && stock.industry.trim());
    }
  }
});
