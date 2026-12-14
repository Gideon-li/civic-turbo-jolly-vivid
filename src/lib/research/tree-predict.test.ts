import assert from "node:assert/strict";
import test from "node:test";
import { TREE_AS_OF, treePredict } from "./tree-predict.server.ts";

const inputs = [
  [1, 0, 0.3, -0.7, 0.5, -0.2, 0.4, 0.6, 1, -0.7, 0.4, 0.5],
  [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [1, 1, -1, 1, -1, 0.1, 1, -1, 0, 0, 0, 0],
];

test("frozen tree probabilities agree with Python native predictions at every horizon", () => {
  // Native LightGBM and XGBoost trained to the same 2026-12-11 cutoff.
  const expected = {
    1: [[0.5160465100295443, 0.5201671719551086], [0.468919156451922, 0.4653409421443939], [0.46480008303660525, 0.45707419514656067]],
    3: [[0.47448032915004934, 0.47727248072624207], [0.4598432962417375, 0.45803266763687134], [0.4175972360407651, 0.40840068459510803]],
    5: [[0.5092841538469903, 0.5047849416732788], [0.4611783874203187, 0.46476230025291443], [0.7235920370944443, 0.7294042110443115]],
  };
  assert.equal(TREE_AS_OF, "2026-12-11");
  for (const h of [1, 3, 5] as const) {
    for (const [i, x] of inputs.entries()) {
      const p = treePredict(h, TREE_AS_OF, x);
      assert.ok(p);
      const [light, boost] = expected[h][i];
      assert.ok(Math.abs(p.light - light) < 1e-12);
      assert.ok(Math.abs(p.boost - boost) < 3e-7);
      assert.deepEqual(treePredict(h, "2026-12-14", x), p);
    }
  }
});

test("reject retrospective, malformed or incomplete model inputs", () => {
  for (const date of ["2026-12-10", "2027-02-29", "", "2026-12-11T18:00Z", "2026-99-02"]) {
    assert.equal(treePredict(1, date, inputs[0]), null);
  }
  for (const x of [[], inputs[0].slice(1), [...inputs[0], 0], Array<number>(12),
    ...[NaN, Infinity, Number.MAX_VALUE].map(value => [value, ...inputs[0].slice(1)])]) {
    assert.equal(treePredict(3, TREE_AS_OF, x), null);
  }
  assert.equal(treePredict(2 as 1, TREE_AS_OF, inputs[0]), null);
});
