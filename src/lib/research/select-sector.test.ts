import assert from "node:assert/strict";
import test from "node:test";
import { neutralize, selectDiversified } from "./select-sector.ts";

const sector = (industry: string, prefix: string, ps: number[]) =>
  ps.map((p, i) => ({ industry, symbol: prefix + i, p }));
const near = (x: number | null, y: number) => assert.ok(x !== null && Math.abs(x - y) < 1e-13);

test("C2 removes a common industry tilt before ranking and reports leave-one-out peer means", () => {
  const rows = [...sector("银行", "a", [.80, .75, .70]), ...sector("电子", "b", [.60, .45, .30])];
  const scores = neutralize(rows);
  assert.equal(scores.get("b0")!.neutralRank, 1);
  assert.equal(scores.get("a0")!.neutralRank, 2);
  assert.equal(scores.get("b2")!.neutralRank, 6);
  near(scores.get("a0")!.edge, .05);
  near(scores.get("a0")!.peerMean, .725);
  assert.equal(scores.get("a0")!.peers, 2);
  assert.equal(scores.get("a1")!.peerRank, 2);
  const shifted = neutralize(rows.map(r => ({ ...r, p: r.p + (r.industry === "银行" ? -.3 : .15) })));
  for (const industry of ["银行", "电子"]) {
    const members = rows.filter(r => r.industry === industry);
    near(members.reduce((sum, r) => sum + scores.get(r.symbol)!.edge, 0), 0);
    for (const { symbol } of members) {
      near(shifted.get(symbol)!.edge, scores.get(symbol)!.edge);
      assert.equal(shifted.get(symbol)!.neutralRank, scores.get(symbol)!.neutralRank);
    }
  }
});

test("C2 excludes tiny sectors and flat scores without manufacturing ranks from numeric noise", () => {
  const rows = [...sector("独股", "a", [1]), ...sector("双股", "b", [0, 1]),
    ...sector("同分", "c", [.3, .1 + .2, .3]), ...sector("有效", "d", [.6, .6 + 1e-12, .6 - 1e-12])];
  const scores = neutralize(rows);
  assert.deepEqual(scores.get("a0"), { edge: 0, peers: 0, peerMean: null, peerRank: 1, neutralRank: null });
  for (const { symbol } of rows.slice(0, 6)) assert.equal(scores.get(symbol)!.neutralRank, null);
  assert.equal(scores.get("b1")!.peerRank, 1);
  assert.equal(scores.get("b1")!.peerMean, 0);
  assert.equal(scores.get("c0")!.peerRank, 1);
  assert.equal(scores.get("c1")!.edge, 0);
  assert.equal(scores.get("d1")!.neutralRank, 1);
  assert.equal(scores.get("d2")!.neutralRank, 3);
  assert.deepEqual(neutralize([]), new Map());
});

test("C2 orders equal residuals by symbol independently of input order and preserves the source", () => {
  const rows = [...sector("甲", "b", [.8, .7, .6]), ...sector("乙", "a", [.4, .3, .2])];
  const saved = structuredClone(rows);
  const scores = neutralize(rows);
  assert.deepEqual(rows, saved);
  assert.deepEqual([...scores], [...neutralize(rows.slice().reverse())]);
  for (let i = 0; i < 3; i++) {
    assert.equal(scores.get("a" + i)!.neutralRank, 2 * i + 1);
    assert.equal(scores.get("b" + i)!.neutralRank, 2 * i + 2);
  }
});

test("C2 respects sector caps, original rank gaps and missing ranks without filling from an excluded sector", () => {
  const rows = [
    { symbol: "a", industry: "食品", neutralRank: 2 },
    { symbol: "b", industry: "食品", neutralRank: 3 },
    { symbol: "c", industry: "银行", neutralRank: 8 },
    { symbol: "d", industry: "运输", neutralRank: null },
    { symbol: "e", industry: "电子", neutralRank: 8 },
  ].reverse();
  const saved = structuredClone(rows);
  assert.deepEqual(selectDiversified(rows, 2, 1), ["a", "c"]);
  assert.deepEqual(selectDiversified(rows, 10, 1), ["a", "c", "e"]);
  assert.deepEqual(selectDiversified(rows, 3, 2), ["a", "b", "c"]);
  assert.deepEqual(selectDiversified(rows, 10, 0), []);
  assert.deepEqual(selectDiversified(rows, 0, 2), []);
  assert.deepEqual(rows, saved);
});

test("C2 rejects duplicate, nonfinite, malformed and out of bounds input", () => {
  const [r] = sector("银行", "a", [.4]);
  assert.throws(() => neutralize([r, { ...r, industry: "电子" }]));
  assert.throws(() => neutralize([{ ...r, symbol: "" }]));
  assert.throws(() => neutralize([{ ...r, industry: "  " }]));
  for (const p of [NaN, Infinity, 1.1, -.01]) assert.throws(() => neutralize([{ ...r, p }]));
  for (const value of [NaN, Infinity, .5, -1]) {
    assert.throws(() => selectDiversified([{ ...r, neutralRank: value }], 3, 1));
    assert.throws(() => selectDiversified([], value, 1));
    assert.throws(() => selectDiversified([], 2, value));
  }
  const pick = { ...r, neutralRank: 1 };
  assert.throws(() => selectDiversified([pick, pick], 1, 1));
});
