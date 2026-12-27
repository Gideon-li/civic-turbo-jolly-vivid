import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fitTrees } from "./boost-fit.mjs";
import { intelFeatures } from "../src/lib/research/intel-features.ts";

export async function fitIntel(root, data, bars, force = false, cache = root) {
  const feeds = {}, warnings = [];
  for (const k of ["policy", "news", "ann"]) {
    const stored = JSON.parse(await readFile(join(root, "intel-" + k + ".json"), "utf8"));
    feeds[k] = stored.events;
    if (k !== "ann") warnings.push(...stored.status);
  }
  const { factors, coverage } = intelFeatures(data.get(1), feeds);
  const variants = await fitVariants(cache, data, bars, force, factors);
  return { coverage, variants, warnings, factors };
}

export async function fitVariants(cache, data, bars, force, factors, capital = false) {
  const variants = [];
  for (let variant = 0; variant < 5; variant++) {
    const result = await fitTrees(cache, data, bars, force, { factors, variant, capital });
    // Hold algorithm, labels and fit dates fixed between feature groups. Only
    // the added columns change. Combine three native probabilities per group.
    variants.push(result.periods.map(({ h, scores, folds }) => ({
      h, folds, scores: scores.map(row => {
        if (row === null) return null;
        if (row.length !== 3 || !row.every(p => Number.isFinite(p) && p >= 0 && p <= 1)) throw Error("情报训练概率无效");
        return (row[0] + row[1] + row[2]) / 3;
      }),
    })));
    console.log(capital ? "资金模型组" : "情报模型组", variant + 1, "/ 5");
  }
  return variants;
}
