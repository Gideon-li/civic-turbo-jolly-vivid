import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { boostRows } from "../src/lib/research/boost-features.ts";

const run = promisify(execFile);
const python = process.env.BOOST_PYTHON || resolve(".local/boost-env", process.platform === "win32"
  ? "Scripts/python.exe" : "bin/python");

// The worker has no access to the outcome journal, company charts or dashboard.
// Cache only the latest run, keyed by the full ordered matrix and training code.
export async function fitTrees(root, data, bars, force = false, intel = null) {
  const worker = resolve("scripts/boost_train.py");
  const matrix = JSON.stringify({
    version: "B1", periods: [1, 3, 5].map(h => {
      const batches = data.get(h);
      const rows = boostRows(batches, bars);
      if (intel) {
        let i = 0;
        for (const group of batches) for (const p of group) {
          const factors = intel.factors.get(p.date + "/" + p.symbol);
          if (!factors || factors.length !== 4) throw Error("情报行错位");
          rows[i++].push(...(intel.variant === 4 ? factors.flat() : factors[intel.variant]));
        }
      }
      return { h, rows };
    }),
  });
  const digest = createHash("sha256").update(await readFile(worker))
    .update(await readFile("scripts/boost-requirements.txt")).update(matrix).digest("hex");
  const cache = join(root, intel ? (intel.capital ? "capital" : "intel") + "-cache-" + intel.variant + ".json" : "boost-cache.json");
  if (!force) {
    const prior = await readFile(cache, "utf8").catch(e => {
      if (e.code !== "ENOENT") throw e;
    });
    if (prior) {
      const saved = JSON.parse(prior);
      if (saved.digest === digest) return saved.result;
    }
  }
  const prefix = join(root, "boost-" + randomUUID());
  const input = prefix + ".in", output = prefix + ".out";
  try {
    await writeFile(input, matrix, { flag: "wx", mode: 0o600 });
    await run(python, ["-B", worker, input, output], { windowsHide: true, timeout: 480_000 });
    const result = JSON.parse(await readFile(output, "utf8"));
    if (result.version !== "B1" || result.periods?.length !== 3) throw Error("训练输出无效");
    await writeFile(prefix + ".tmp", JSON.stringify({ digest, result }), { flag: "wx", mode: 0o600 });
    await rename(prefix + ".tmp", cache);
    return result;
  } finally {
    for (const file of [input, output]) await unlink(file).catch(e => {
      if (e.code !== "ENOENT") throw e;
    });
  }
}
