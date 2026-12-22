// Local training only. One shared paginated index for the entire A-share pool.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import { CALIBRATION_UNIVERSE } from "../src/lib/research/calibration-universe.ts";
import { parseAnnouncementDisclosure } from "../src/lib/research/announcement-events.ts";

const source = "东方财富 · 上市公司公告";
const codes = new Map(CALIBRATION_UNIVERSE.map(s => [s.code, s.symbol]));
const size = 100;
const start = "2024-11-01";
const day = 86_400_000;
const beijingDay = ms => new Date(ms + day / 3).toISOString().slice(0, 10);
const key = e => e.symbol + "/" + e.id;
const iso = t => typeof t === "string" && Number.isFinite(Date.parse(t)) && new Date(t).toISOString() === t;
const clean = title => typeof title === "string" && !!title.trim() && title.length <= 500 && !/[<>�]/.test(title);

// Latest disclosure time wins within the initial download. A changed title
// is ambiguous and must not be assigned the publication time of another version.
export function annEvents(rows, now, mode) {
  const byId = new Map();
  const firstSeen = now.toISOString();
  for (const row of rows) {
    if (!Array.isArray(row?.codes)) continue;
    for (const item of row.codes) {
      const symbol = codes.get(item?.stock_code);
      if (!symbol) continue;
      const parsed = parseAnnouncementDisclosure(symbol, row, now);
      if (!parsed || !clean(parsed.title) || beijingDay(parsed.time) < start) continue;
      const { id, time, title } = parsed;
      const event = { id, symbol, source, title, publishedAt: new Date(time).toISOString(), firstSeen, mode };
      const old = byId.get(key(event));
      if (old === null || (old && old.title !== title)) byId.set(key(event), null);
      else if (!old || old.publishedAt < event.publishedAt) byId.set(key(event), event);
    }
  }
  return [...byId.values()].filter(Boolean);
}

async function fetchPage(page, begin) {
  const url = new URL("https://np-anotice-stock.eastmoney.com/api/security/ann");
  url.search = new URLSearchParams({
    sr: "-1", ann_type: "A", client_source: "web", f_node: "0", begin_time: begin,
    stock_list: [...codes.keys()].join(","), page_size: String(size), page_index: String(page),
  }).toString();
  const response = await fetch(url, {
    signal: AbortSignal.timeout(6500), redirect: "error",
    headers: { Referer: "https://finance.eastmoney.com/", "User-Agent": "Mozilla/5.0 HengyanResearch" },
  });
  if (!response.ok) throw Error("HTTP " + response.status);
  const { success, data } = await response.json();
  if (success !== 1 || data?.page_index !== page || data?.page_size !== size ||
    !Number.isSafeInteger(data?.total_hits) || data.total_hits < 0 || !Array.isArray(data.list) ||
    data.list.length !== Math.min(size, data.total_hits - (page - 1) * size)) throw Error("公告分页异常");
  return data;
}

function validateArchive(saved, now) {
  if (!saved || !Array.isArray(saved.events) || !iso(saved.fetchedAt) || saved.fetchedAt > now.toISOString())
    throw Error("公告存档时间无效");
  const map = new Map();
  for (const e of saved.events) {
    if (!e || typeof e.symbol !== "string" || codes.get(e.symbol.slice(2)) !== e.symbol ||
      typeof e.id !== "string" || !/^AN\d+$/.test(e.id) ||
      !clean(e.title) || e.source !== source || !iso(e.publishedAt) || !iso(e.firstSeen) ||
      e.firstSeen < e.publishedAt || e.firstSeen > saved.fetchedAt || !["history", "observed"].includes(e.mode) ||
      map.has(key(e))) throw Error("公告存档记录无效");
    map.set(key(e), e);
  }
  return map;
}

export async function collectAnn(root, { backfill = false } = {}) {
  const file = join(root, "intel-ann.json");
  const previous = await readFile(file, "utf8").then(JSON.parse).catch(e => {
    if (e.code !== "ENOENT") throw e;
  });
  const prior = previous === undefined ? new Map() : validateArchive(previous, new Date());
  const initial = backfill && prior.size === 0;
  // Automatic updates overlap the previous fetch by three days. A delayed
  // disclosure always keeps its true observation time, even when dated earlier.
  const since = previous ? Date.parse(previous.fetchedAt) : Date.now() - 4 * day;
  const begin = backfill ? start : beijingDay(Math.max(since - 3 * day, Date.now() - 14 * day));
  const limit = backfill ? 450 : 20;
  const first = await fetchPage(1, begin);
  const pages = Math.max(1, Math.ceil(first.total_hits / size));
  if (pages > limit) throw Error("公告页数超过上限，保留上次结果");
  const rows = [first.list];
  let next = 2, failure;
  async function pageRows(page) {
    const result = await fetchPage(page, begin);
    if (result.total_hits !== first.total_hits) throw Error("公告列表在抓取期间变动，保留原始存档");
    return result.list;
  }
  async function readPages() {
    while (!failure && next <= pages) {
      const p = next++;
      await pause(125);
      try {
        rows[p - 1] = await pageRows(p);
      } catch (error) {
        if (!/HTTP 4/.test(String(error))) {
          await pause(800);
          try {
            rows[p - 1] = await pageRows(p);
            continue;
          } catch { /* Keep the original error. */ }
        }
        failure = error;
      }
    }
  }
  await Promise.all([readPages(), readPages()]);
  if (failure) throw failure;
  const now = new Date();
  const incoming = annEvents(rows.flat(), now, initial ? "history" : "observed");
  if (!incoming.length && (initial || first.total_hits)) throw Error("没有有效公告，保留原始存档");
  let added = 0;
  for (const event of incoming) {
    if (!prior.has(key(event))) {
      prior.set(key(event), event);
      added++;
    }
  }
  const events = [...prior.values()].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt) || key(a).localeCompare(key(b)));
  const symbols = new Set(events.map(e => e.symbol));
  const status = [source + " · " + symbols.size + "/" + codes.size + " 只 · 新增 " + added + " 条"];
  const snapshot = { fetchedAt: now.toISOString(), events, status };
  await mkdir(root, { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  await writeFile(tmp, JSON.stringify(snapshot), { flag: "wx", mode: 0o600 });
  await rename(tmp, file);
  return snapshot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await collectAnn(resolve(".local/contest"), { backfill: process.argv.includes("--backfill") });
  console.log(result.status, result.events.length, result.events[0]?.publishedAt, result.events.at(-1)?.publishedAt);
}
