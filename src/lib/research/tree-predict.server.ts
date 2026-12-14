import weights from "./market-weights-20261211.json" with { type: "json" };

/** Preorder numeric trees. Inputs and XGBoost thresholds use the training float32 representation. */
function score(trees: number[][], x: number[], bias: number, boost: boolean) {
  let margin = bias;
  for (const tree of trees) {
    let i = 0;
    while (tree[i] !== -1) {
      const feature = x[tree[i]];
      const threshold = tree[i + 1];
      const left = boost ? feature < Math.fround(threshold) : feature <= threshold;
      i += left ? 3 : tree[i + 2];
    }
    const value = tree[i + 1];
    margin = boost ? Math.fround(margin + Math.fround(value)) : margin + value;
  }
  return 1 / (1 + Math.exp(-margin));
}

export const TREE_AS_OF = weights.asOf;

/** Frozen models use labels through TREE_AS_OF inclusive. Only issue at or after that close. */
export function treePredict(h: 1 | 3 | 5, date: string, x: number[]): { light: number; boost: number } | null {
  if (![1, 3, 5].includes(h) || typeof date !== "string" || date < TREE_AS_OF ||
      !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      !Array.isArray(x) || x.length !== weights.width) return null;
  const values: number[] = [];
  for (const v of x) {
    if (!Number.isFinite(v) || !Number.isFinite(Math.fround(v))) return null;
    values.push(Math.fround(v));
  }
  const model = weights.models[h];
  return {
    light: score(model.light, values, 0, false),
    boost: score(model.boost, values, model.bias, true),
  };
}
