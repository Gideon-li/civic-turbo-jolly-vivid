// Only a deliberate, initial --backfill may use published dates as proxies.
// Live refreshes keep the first local observation, even for a late article.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parsePolicyFeed } from "../src/lib/research/policy-feed.server.ts";

const start = "2024-11-01";
const channel = "a1a078ee0bc54721ab6b148884c784a8";
const bank = "https://www.pbc.gov.cn/goutongjiaoliu/113456/113469/";
const sources = {
  中国政府网: () => "https://www.gov.cn/zhengce/zuixin/ZUIXINZHENGCE.json",
  中国证监会: page => "https://www.csrc.gov.cn/searchList/" + channel +
    "?_isAgg=true&_isJson=true&_pageSize=20&_template=index&_rangeTimeGte=&_channelName=&page=" + page,
  中国人民银行: page => bank + (page === 1 ? "index.html" : "11040-" + page + ".html"),
};
const official = {
  中国政府网: /^https:\/\/www\.gov\.cn\/zhengce\/(?:(?:content|zhengceku)\/)?(?:\d{6}|\d{4}-\d\d\/\d\d)\/content_\d+\.htm$/,
  中国证监会: /^https:\/\/www\.csrc\.gov\.cn\/csrc\/(?:c100028|c106311)\/c\d+\/content\.shtml$/,
  中国人民银行: /^https:\/\/www\.pbc\.gov\.cn\/goutongjiaoliu\/113456\/113469\/\d+\/index\.html$/,
};
const validISO = t => typeof t === "string" && Number.isFinite(Date.parse(t)) && new Date(t).toISOString() === t;
const beijing = value => new Date(new Date(value).getTime() + 8 * 3600000).toISOString();
const idOf = url => "policy:" + createHash("sha256").update(url).digest("hex");
const validTitle = s => typeof s === "string" && !!s.trim() && s.length <= 300 && !/[<>�]|\.\.\.$|…$/.test(s);
const validURL = (source, url) => Object.hasOwn(official, source) && typeof url === "string" && official[source].test(url);

function event(item, backfill, stamp) {
  const { source, url, title, date, firstSeen } = item;
  if (!validURL(source, url) || !validTitle(title) || !validISO(firstSeen) ||
      typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) || date < start ||
      date > beijing(firstSeen).slice(0, 10)) return null;
  // The CSRC list supplies Beijing wall time. PBC and gov.cn supply only
  // dates, so use end of day or an earlier documented observation that day.
  const clock = stamp ?? date + " 23:59:59";
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(clock)) return null;
  const ms = Date.parse(clock.replace(" ", "T") + (stamp ? "" : ".999") + "+08:00");
  if (!Number.isFinite(ms) || beijing(ms).slice(0, 19) !== clock.replace(" ", "T") ||
      (stamp && ms > Date.parse(firstSeen))) return null;
  const publishedAt = new Date(Math.min(ms, Date.parse(firstSeen))).toISOString();
  const mode = backfill && date < beijing(firstSeen).slice(0, 10) ? "history" : "observed";
  return { id: idOf(url), source, url, title, firstSeen, publishedAt, mode };
}

export function parsePolicyPage(source, body, page, backfill, now = new Date()) {
  let items = [];
  if (source === "中国证监会") {
    const data = JSON.parse(body)?.data;
    if (data?.channelId !== channel || Number(data.page) !== page || !Array.isArray(data.results)) return [];
    for (const row of data.results) {
      const { channelId, title, url, publishedTimeStr } = row ?? {};
      const doc = JSON.stringify({ data: { channelId, results: [{ channelId, title, url, publishedTimeStr }] } });
      const [item] = parsePolicyFeed(source, doc, now);
      if (item) items.push(event(item, backfill, publishedTimeStr));
    }
  } else if (source === "中国政府网") {
    const rows = JSON.parse(body);
    if (!Array.isArray(rows)) return [];
    // The shared parser limits each result to 24 items for the live feed.
    for (const row of rows.slice(0, backfill ? 3000 : 24)) {
      if (row?.DOCRELPUBTIME < start) continue;
      const [item] = parsePolicyFeed(source, JSON.stringify([row]), now);
      if (item) items.push(event(item, backfill));
    }
  } else if (source === "中国人民银行") {
    // Long headlines are abbreviated in the visible text. Use the title
    // attribute only when the full text starts with that same prefix.
    const html = body.replace(/(<a [^>]*\btitle="([^"<>]+)"[^>]*>)([^<>]+?)\.\.\.<\/a>/gi,
      (raw, tag, title, prefix) => title.startsWith(prefix) ? tag + title + "</a>" : raw);
    items = parsePolicyFeed(source, html, now).map(item => event(item, backfill));
  }
  return items.filter(Boolean);
}

async function collectSource(source, backfill, status, startPage = 1) {
  const events = [];
  const maxPages = !backfill || source === "中国政府网" ? 1 : source === "中国证监会" ? 24 : 55;
  const seen = new Set();
  for (let page = startPage; page <= maxPages; page++) {
    if (page > startPage) await pause(120);
    try {
      const request = async () => {
        const response = await fetch(sources[source](page), {
          headers: { "User-Agent": "Mozilla/5.0 HengyanResearch" },
          signal: AbortSignal.timeout(backfill ? 12000 : 6500), redirect: "error",
        });
        if (!response.ok) throw Error("http");
        return response.text();
      };
      const body = await request().catch(async error => {
        if (!backfill || error.message === "http") throw error;
        await pause(500);
        return request();
      });
      const rows = parsePolicyPage(source, body, page, backfill);
      if (rows.length === 0) {
        if (page > 1 && events.some(e => beijing(e.publishedAt).slice(0, 7) === start.slice(0, 7))) break;
        throw Error("empty");
      }
      if (seen.has(rows[0].id)) throw Error("repeated page");
      seen.add(rows[0].id);
      events.push(...rows);
    } catch {
      status.push(source + "第 " + page + " 页未更新");
      break;
    }
  }
  return events;
}

async function read(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (err) { if (err.code === "ENOENT") return fallback; throw err; }
}

export async function collectPolicy(root, { backfill = false } = {}) {
  const file = join(root, "intel-policy.json");
  const prior = await read(file, { events: [] });
  const status = [], saved = new Map();
  if (!Array.isArray(prior?.events)) throw Error("政策存档异常，保留原文件");
  for (const e of prior.events) {
    if (!validURL(e?.source, e?.url) || !validTitle(e.title) || e.id !== idOf(e.url) ||
        !["observed", "history"].includes(e.mode) || !validISO(e.publishedAt) || !validISO(e.firstSeen) ||
        e.firstSeen < e.publishedAt || saved.has(e.id)) throw Error("政策存档异常，保留原文件");
    saved.set(e.id, e);
  }
  const initial = backfill && !saved.size;
  const known = [];
  try {
    const rows = await read(join(root, "..", "policy-feed.json"), []);
    for (const item of rows) {
      const entry = item && event(item, false);
      if (entry && entry.firstSeen <= new Date().toISOString()) known.push(entry);
    }
  } catch { status.push("本机政策观察记录不可用"); }
  const feeds = await Promise.all(Object.keys(sources).map(async s => {
    // A timeout during the initial import can be resumed only that Beijing day,
    // only via explicit --backfill and only before this source's oldest record.
    const interrupted = !initial && backfill && validISO(prior.fetchedAt) &&
      prior.events.some(e => e.source === s && e.mode === "history" &&
        beijing(e.firstSeen).slice(0, 10) === beijing(Date.now()).slice(0, 10)) &&
      prior.status?.find(t => t.startsWith(s + "第 "))?.match(/第 (\d+) 页未更新$/);
    if (!interrupted || +interrupted[1] < 2) return collectSource(s, initial, status);
    const oldest = prior.events.filter(e => e.source === s).map(e => e.publishedAt).sort()[0];
    const rows = await collectSource(s, true, status, +interrupted[1]);
    return rows.filter(e => !oldest || e.publishedAt < oldest);
  }));
  // Prefer a prior local observation over retrospectively inferred times.
  // An edited title must never inherit the timestamp of another revision.
  const candidates = new Map();
  for (const e of [...known, ...feeds.flat()].sort((a, b) => a.firstSeen.localeCompare(b.firstSeen))) {
    if (saved.has(e.id)) continue;
    const earlier = candidates.get(e.id);
    if (!candidates.has(e.id)) candidates.set(e.id, e);
    else if (earlier && (earlier.title !== e.title ||
        beijing(earlier.publishedAt).slice(0, 10) !== beijing(e.publishedAt).slice(0, 10))) candidates.set(e.id, null);
  }
  for (const e of candidates.values()) if (e) saved.set(e.id, e);
  const result = { fetchedAt: new Date().toISOString(), events: [...saved.values()], status };
  if (saved.size && (feeds.some(f => f.length) || saved.size > prior.events.length)) {
    await mkdir(root, { recursive: true });
    const tmp = file + "." + randomUUID() + ".tmp";
    await writeFile(tmp, JSON.stringify(result), { flag: "wx", mode: 0o600 });
    await rename(tmp, file);
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const report = await collectPolicy(resolve(".local/contest"), { backfill: process.argv.includes("--backfill") });
  console.log("政策", report.events.length, report.status);
}
