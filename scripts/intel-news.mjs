// Public Eastmoney sector focus and morning briefings. Keep only dated titles
// locally. showTime is the Beijing display time, not proof of first observation.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const columns = [[408, "板块聚焦", 85], [409, "晨会纪要", 6]];
const size = 200;
const earliest = Date.parse("2024-11-01T00:00:00+08:00");
const prefix = "东方财富 · ";
const visible = (s, max) => typeof s === "string" && s.trim().length > 0 && s.length <= max &&
  !/[<>�\p{Cc}]/u.test(s);
const canonical = v => typeof v === "string" && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
const localDay = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10).replaceAll("-", "");

function publication(showTime) {
  if (typeof showTime !== "string" || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(showTime)) return NaN;
  const wall = showTime.replace(" ", "T");
  const ms = Date.parse(wall + "+08:00");
  return Number.isFinite(ms) && new Date(ms + 8 * 3600000).toISOString().slice(0, 19) === wall ? ms : NaN;
}

function validEvent(e) {
  return /^em-\d{18}$/.test(e?.id) && visible(e.title, 260) && visible(e.source, 90) &&
    e.source.startsWith(prefix) && canonical(e.publishedAt) && canonical(e.firstSeen) &&
    e.firstSeen >= e.publishedAt && Date.parse(e.publishedAt) >= earliest &&
    e.id.slice(3, 11) <= localDay(Date.parse(e.publishedAt)) &&
    ["history", "observed"].includes(e.mode) &&
    /^https:\/\/[a-z0-9-]+\.eastmoney\.com\/a\/\d{18}\.html$/.test(e.url) &&
    e.url.endsWith("/" + e.id.slice(3) + ".html");
}

export function newsPage(raw, page, seen, history) {
  const data = raw?.data;
  if (String(raw?.code) !== "1" || Number(data?.page_index) !== page ||
      !Array.isArray(data?.list) || !data.list.length || data.list.length > size)
    throw Error("新闻分页数据异常");
  const events = [];
  let before = 0;
  for (const row of data.list) {
    const time = publication(row?.showTime);
    if (!Number.isFinite(time) || time > seen.getTime()) continue;
    if (time < earliest) { before++; continue; }
    if (typeof row.code !== "string" || !/^\d{18}$/.test(row.code) ||
        !visible(row.title, 260) || !visible(row.mediaName, 80) || typeof row.uniqueUrl !== "string") continue;
    const event = {
      id: "em-" + row.code,
      source: prefix + row.mediaName.trim(),
      title: row.title.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim(),
      publishedAt: new Date(time).toISOString(), firstSeen: seen.toISOString(),
      mode: history ? "history" : "observed",
      url: row.uniqueUrl.replace(/^http:\/\//, "https://"),
    };
    if (validEvent(event)) events.push(event);
  }
  if (!events.length && !before) throw Error("缺少可验证的新闻发布时间");
  return { events, done: before === data.list.length || data.list.length < size };
}

async function fetchPage(column, page) {
  const url = "https://np-listapi.eastmoney.com/comm/web/getNewsByColumns?client=web&biz=web_news_col&column=" +
    column + "&order=1&page_index=" + page + "&page_size=" + size + "&req_trace=1";
  const response = await fetch(url, {
    headers: { Referer: "https://finance.eastmoney.com/", "User-Agent": "Mozilla/5.0 HengyanResearch" },
    signal: AbortSignal.timeout(6500), redirect: "error",
  });
  if (!response.ok) throw Error("新闻源不可用");
  return response.json();
}

export async function collectNews(root, { backfill = false, request = fetchPage } = {}) {
  const file = join(root, "intel-news.json");
  const previous = await readFile(file, "utf8").then(JSON.parse).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (previous !== undefined && (!canonical(previous?.fetchedAt) || Date.parse(previous.fetchedAt) > Date.now() ||
      !Array.isArray(previous?.events) ||
      previous.events.some(e => !validEvent(e) || e.firstSeen > previous.fetchedAt)))
    throw Error("本地新闻记录异常，保留原文件");
  const saved = new Map(previous?.events.map(e => [e.id, e]));
  if (saved.size !== (previous?.events.length ?? 0)) throw Error("本地新闻编号重复，保留原文件");
  const history = backfill && !previous;
  const incoming = new Map(), status = [];
  // A single initial backfill may use the provider's historical time proxy.
  // Later discoveries, even with --backfill, must keep the observed timestamp.
  for (const [column, label, limit] of columns) {
    // On a restart after missed close jobs, walk back to the last observation
    // instead of silently losing headlines between runs. Keep this bounded.
    const pages = history ? limit : saved.size ? 4 : 1;
    for (let p = 1; p <= pages; p++) {
      try {
        const raw = await request(column, p);
        const { events, done } = newsPage(raw, p, new Date(), history);
        for (const event of events) {
          if (saved.has(event.id)) continue;
          const prior = incoming.get(event.id);
          if (prior === null) continue;
          if (prior && prior.title !== event.title) incoming.set(event.id, null);
          else if (!prior || prior.publishedAt < event.publishedAt) incoming.set(event.id, event);
        }
        if (done || (!history && events.some(e => saved.has(e.id)))) break;
        if (p === pages && pages > 1) status.push(label + "本轮仅覆盖最近 " + pages + " 页");
      } catch {
        status.push(label + "第 " + p + " 页未获取，沿用已有记录");
        break;
      }
    }
  }
  for (const [id, event] of incoming) if (event) saved.set(id, event);
  const events = [...saved.values()].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt) || a.id.localeCompare(b.id));
  const result = { fetchedAt: new Date().toISOString(), events, status };
  if (status.length && saved.size === (previous?.events.length ?? 0))
    return { ...result, fetchedAt: previous?.fetchedAt ?? result.fetchedAt };
  if (!events.length) throw Error("无可用新闻，保留原文件");
  await mkdir(root, { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  await writeFile(temp, JSON.stringify(result), { flag: "wx", mode: 0o600 });
  await rename(temp, file);
  return result;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { events, status } = await collectNews(resolve(".local/contest"), { backfill: process.argv.includes("--backfill") });
  console.log("财经新闻", events.length, events[0]?.publishedAt, events.at(-1)?.publishedAt, status);
  if (!events.length) process.exitCode = 1;
}
