import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { dailyPanel } from "../src/lib/research/contest-panel.ts";
import { race, boostNames } from "../src/lib/research/boost.ts";
import { recordBoost, loadBoostCalls } from "./boost-journal.mjs";
import { fitTrees } from "./boost-fit.mjs";
import { fitIntel } from "./intel-fit.mjs";
import { intelNames } from "../src/lib/research/intel-features.ts";

const root = resolve(".local/contest");
const capture = process.argv.includes("--capture");
const publish = process.argv.includes("--export");
const intelligence = process.argv.includes("--intel");
const version = intelligence ? "B2" : "B1";
if (capture && publish) throw Error("本机首发与公开回测必须分开运行");
const read = async name => JSON.parse(await readFile(join(root, name), "utf8"));
// Fixed B2 must match the dates in the public A1, R1 and B1 snapshots.
const fixed = publish && intelligence ? JSON.parse(await readFile("src/lib/research/boost-snapshot.json", "utf8")).asOf : null;
const filename = (await readdir(root)).filter(f => /^days-\d{4}-\d\d-\d\d\.json$/.test(f) &&
  (!fixed || f === "days-" + fixed + ".json")).sort().at(-1);
if (!filename) throw Error("请先准备完整日线");
const days = await read(filename);
const asOf = days.sh000300.asOf;
if (filename !== "days-" + asOf + ".json" || days.sh000300.stale) throw Error("行情日期无效");
const closed = await read("closed.json").catch(e => { if (e.code === "ENOENT") return []; throw e; });
if (!Array.isArray(closed) || closed.some(d => !/^\d{4}-\d\d-\d\d$/.test(d))) throw Error("休市日格式无效");
const bars = new Map(Object.entries(days).map(([s, v]) => [s, v.bars]));
const data = dailyPanel(bars, closed);
const force = process.argv.includes("--force");
const cache = fixed ? join(root, "fixed") : root;
if (fixed) await mkdir(cache, { recursive: true });
const trained = await fitTrees(cache, data, bars, force);
if (trained.version !== "B1" || trained.periods.length !== 3) throw Error("训练结果不完整");
const intel = intelligence ? await fitIntel(root, data, bars, force, cache) : null;

// Fixed reports are always computed without reading or updating private records.
if (capture) recordBoost(root, [], days, new Date(), version);
const calls = publish ? null : loadBoostCalls(root, version);
const previous = intel && !publish ? loadBoostCalls(root) : null;
const periods = [1, 3, 5].map(h => {
  const tree = trained.periods.find(p => p.h === h);
  if (!tree) throw Error("缺少训练周期 " + h);
  const baseline = new Map();
  if (intel) race(data.get(h), tree, bars, previous?.get(h), undefined, baseline);
  const result = race(data.get(h), tree, bars, calls?.get(h), intel ? {
    baseline, variants: intel.variants.map(v => v.find(p => p.h === h)),
  } : undefined);
  if (result.date !== asOf || result.signals.length < 96) throw Error("当期样本不足或时间错位");
  console.log(h, result.date, result.ref, result.all.dates, result.all.n, result.all.directionInterval);
  console.table((intel ? intelNames : boostNames).map((model, i) => ({
    model, weight: result.weights[i]?.toFixed(4), accuracy: result.all.models[i].accuracy.toFixed(5),
    recent: result.recent.models[i].accuracy.toFixed(5), brier: result.all.models[i].brier.toFixed(5),
    top10: result.all.models[i].top10.rate?.toFixed(5),
  })));
  return result;
});
const summary = { version, asOf, periods };
if (intel) {
  summary.coverage = intel.coverage;
  summary.warnings = intel.warnings;
}
if (capture) summary.actual = recordBoost(root, periods, days, new Date(), version);
const name = intelligence ? "intel" : "boost";
const file = publish ? "src/lib/research/" + name + "-snapshot.json" : join(root, name + (capture ? ".json" : "-report.json"));
const tmp = file + "." + process.pid + ".tmp";
await writeFile(tmp, JSON.stringify(summary, (_, v) => typeof v === "number" ? +v.toFixed(10) : v) + "\n", { flag: "wx" });
await rename(tmp, file);
