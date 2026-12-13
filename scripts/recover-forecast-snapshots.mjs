// One-off recovery of the Oct 10 local QA captures. Never re-run models here.
// ranking-smoke.mjs selected 1 周（5 日）before saving the board. Its plain
// text includes all three button labels, so only accept the exact known files.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { UNIVERSE } from "../src/lib/research/universe.ts";

const records = new Map();
const output = new URL("../.local/forecast-legacy.json", import.meta.url);
const asOf = "2026-10-09";
const version = "WF-20261009-1";

function snapshot(kind, digest) {
  const file = "production-" + kind + "-verdict.json";
  const url = new URL("../screenshots/" + file, import.meta.url);
  if (!existsSync(url)) return;
  const bytes = readFileSync(url);
  if (createHash("sha256").update(bytes).digest("hex") !== digest) {
    console.warn("Skipping changed capture: " + file);
    return;
  }
  const desktop = JSON.parse(bytes).find((r) => r.viewport === "desktop" && r.passed);
  assert.ok(desktop);
  return { file, desktop };
}

function save(stock, horizon, probability, estimate, recordedAt, source) {
  assert.ok(stock && stock.symbol.slice(2) === stock.code);
  const upProbability = Number(probability) / 100;
  const expectedReturn = estimate == null ? null : Number(estimate) / 100;
  assert.ok(upProbability >= 0 && upProbability <= 1);
  assert.ok(expectedReturn === null || Number.isFinite(expectedReturn));
  const key = stock.symbol + "/" + horizon;
  const previous = records.get(key);
  if (previous) assert.equal(previous.upProbability, upProbability);
  if (!previous || expectedReturn !== null) {
    records.set(key, { symbol: stock.symbol, asOf, horizon, upProbability, expectedReturn, recordedAt, version, source });
  }
}

const board = snapshot("ranking", "1faa61bb7c9ab485851de2dcaf0b7b2a3f16fba434d4f7b1a123f51ca75563f1");
if (board) {
  const { summary } = board.desktop;
  assert.ok(summary.includes("可排名 44 · 暂不排名 4 · 本榜行情截至 " + asOf));
  assert.ok(summary.includes("多数类基准差\t当前上涨概率\t验证日期 / 样本"));
  // Column after the baseline, followed by the start of the validation window.
  const rows = /\n\n\d+([^\n]+)\n(\d{5,6}) · (\S+) · [^\n]+\n\t[^\n]+\n基准 [\d.]+%\n\t(\d+\.\d)%\t\n\d{4}-/g;
  for (const [, name, code, boardName, probability] of summary.matchAll(rows)) {
    const stock = UNIVERSE.find((s) => s.code === code && s.board === boardName && s.name === name);
    // Original mtime (UTC) observed before any file copies or QA reruns.
    save(stock, 5, probability, null, "2026-10-10T04:28:32.291Z", board.file + " · 文件时间 · 概率精度 0.1 个百分点");
  }
  assert.equal(records.size, 44);
}

const detail = snapshot("forecast", "a81935d65b36aa461f363b30ce823b44fe747b4defca6cb8108645e1a249905a");
if (detail) {
  const { excerpt } = detail.desktop;
  assert.ok(excerpt.includes("模型 " + version) && excerpt.includes("数据截至 " + asOf));
  const name = excerpt.match(/查看 (\S+) 研究详情\n短期交易预测/)[1];
  const stock = UNIVERSE.filter((s) => s.name === name);
  assert.equal(stock.length, 1);
  const cards = /\n(?:1 周 · )?([135]) 个交易日\n样本外验证\n收盘收益估计\n([+-]?\d+\.\d\d)%\n上涨概率估计\n(\d+\.\d)%\n方向：/g;
  const horizons = new Set();
  for (const [, days, estimate, probability] of excerpt.matchAll(cards)) {
    horizons.add(days);
    // Original mtime. The 12:28:11 timestamp in the text is the underlying
    // market data fetch, not the capture of these forecasts.
    save(stock[0], Number(days), probability, estimate, "2026-10-10T04:30:54.170Z", detail.file + " · 文件时间 · 概率精度 0.1 个百分点，收益精度 0.01 个百分点");
  }
  assert.equal(horizons.size, 3);
}

if (records.size) {
  mkdirSync(new URL(".", output), { recursive: true });
  const payload = JSON.stringify([...records.values()], null, 2) + "\n";
  if (existsSync(output)) assert.equal(readFileSync(output, "utf8"), payload, "Preserved existing local archive");
  else writeFileSync(output, payload, { flag: "wx" });
}
console.log("Recovered " + records.size + " unique historical forecasts.");
