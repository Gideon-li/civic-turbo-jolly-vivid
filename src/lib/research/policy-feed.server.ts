import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hasLocalArchive } from "./forecast-archive.server.ts";

export type PolicyItem = { title: string; url: string; date: string; source: string; firstSeen: string };
export type PolicyFeed = { items: PolicyItem[]; sources: string[]; unavailable: string[] };

const channel = "a1a078ee0bc54721ab6b148884c784a8"; // 证监会要闻
const endpoints = {
  中国政府网: "https://www.gov.cn/zhengce/zuixin/ZUIXINZHENGCE.json",
  中国证监会: "https://www.csrc.gov.cn/searchList/" + channel +
    "?_isAgg=true&_isJson=true&_pageSize=18&_template=index&_rangeTimeGte=&_channelName=&page=1",
  中国人民银行: "https://www.pbc.gov.cn/goutongjiaoliu/113456/113469/index.html",
};
type Source = keyof typeof endpoints;
const sources = Object.keys(endpoints) as Source[];
const articlePaths: Record<Source, RegExp> = {
  中国政府网: /^\/zhengce\/(?:(?:content|zhengceku)\/)?(?:\d{6}|\d{4}-\d\d\/\d\d)\/content_\d+\.htm$/,
  中国证监会: /^\/csrc\/(?:c100028|c106311)\/c\d+\/content\.shtml$/,
  中国人民银行: /^\/goutongjiaoliu\/113456\/113469\/\d+\/index\.html$/,
};

function articleUrl(source: Source, raw: unknown) {
  if (typeof raw !== "string" || raw.length > 300 || /[\s\\?#]/.test(raw)) return null;
  try {
    const base = new URL(endpoints[source]);
    const url = new URL(raw, base);
    if (url.origin !== base.origin || url.username || url.password || !articlePaths[source].test(url.pathname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

const beijingDay = (time: number) => new Date(time + 8 * 3_600_000).toISOString().slice(0, 10);
function validDay(date: unknown, now: number): date is string {
  if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) || date > beijingDay(now)) return false;
  const ms = Date.parse(date);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

// No opinion or direction is inferred from these headlines. The listed date
// never substitutes for the first time a title was actually observed.
export function parsePolicyFeed(source: Source, body: string, now = new Date()): PolicyItem[] {
  const firstSeen = now.toISOString();
  const records = new Map<string, PolicyItem>();
  function add(text: unknown, href: unknown, date: unknown) {
    if (typeof text !== "string" || !validDay(date, now.getTime())) return;
    const url = articleUrl(source, href);
    const title = text.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim();
    if (!url || !title || title.length > 300 || /[<>�]/.test(title) || records.has(url)) return;
    records.set(url, { title, url, date, source, firstSeen });
  }
  if (source === "中国人民银行") {
    // Require the date in the same table cell as the article, never a page timestamp.
    for (const cell of body.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)) {
      const match = /<a\s+href="([^"]+)"[^>]*>([^<>]+)<\/a>\s*<\/font>\s*<span class="hui12">(\d{4}-\d\d-\d\d)<\/span>/i.exec(cell[1]);
      if (match) add(match[2], match[1], match[3]);
    }
  } else if (source === "中国证监会") {
    const { data } = JSON.parse(body) ?? {};
    if (data?.channelId !== channel || !Array.isArray(data.results)) return [];
    for (const row of data.results) {
      if (row?.channelId !== channel || typeof row.publishedTimeStr !== "string") continue;
      const stamp = row.publishedTimeStr;
      if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp)) continue;
      const published = Date.parse(stamp.replace(" ", "T") + "+08:00");
      if (Number.isFinite(published) && published <= now.getTime()) add(row.title, row.url, stamp.slice(0, 10));
    }
  } else {
    const rows = JSON.parse(body);
    if (Array.isArray(rows)) {
      for (const row of rows) add(row?.TITLE, row?.URL, row?.DOCRELPUBTIME);
    }
  }
  return [...records.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 24);
}

// Different revisions of one URL must each keep their own first observation.
const key = (item: PolicyItem) => JSON.stringify([item.source, item.url, item.date, item.title]);
function recordFirstSeen(items: PolicyItem[]) {
  const dir = join(process.cwd(), ".local");
  const file = join(dir, "policy-feed.json");
  const history: PolicyItem[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  if (!Array.isArray(history) || history.some(item => {
    const source = sources.find(name => name === item?.source);
    const seen = Date.parse(item?.firstSeen);
    return !source || !item.title || typeof item.title !== "string" || typeof item.url !== "string" ||
      articleUrl(source, item.url) !== item.url || !Number.isFinite(seen) || new Date(seen).toISOString() !== item.firstSeen ||
      !validDay(item.date, seen);
  })) throw new Error("本机政策存档异常，保留原文件。");
  const saved = new Map(history.map(item => [key(item), item]));
  if (saved.size !== history.length) throw new Error("本机政策存档重复，保留原文件。");
  for (const item of items) {
    const prior = saved.get(key(item));
    if (prior && prior.firstSeen > item.firstSeen) throw new Error("本机政策存档时间异常，保留原文件。");
    if (prior) item.firstSeen = prior.firstSeen;
    else history.push(item);
  }
  if (history.length === saved.size) return;
  mkdirSync(dir, { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  writeFileSync(temp, JSON.stringify(history), { flag: "wx", mode: 0o600 });
  renameSync(temp, file);
}

async function fetchSource(source: Source) {
  const response = await fetch(endpoints[source], {
    signal: AbortSignal.timeout(5500),
    redirect: "error",
    headers: { "User-Agent": "Mozilla/5.0 HengyanResearch" },
  });
  if (!response.ok) return [];
  return parsePolicyFeed(source, await response.text());
}

async function collect(local: boolean) {
  const result: PolicyFeed = { items: [], sources: [], unavailable: [] };
  const responses = await Promise.allSettled(sources.map(fetchSource));
  responses.forEach((res, index) => {
    if (res.status === "fulfilled" && res.value.length) {
      result.items.push(...res.value);
      result.sources.push(sources[index]);
    } else result.unavailable.push(sources[index]);
  });
  if (local && result.items.length) {
    try {
      recordFirstSeen(result.items);
    } catch {
      result.unavailable.push("本机政策存档");
    }
  }
  result.items.sort((a, b) => b.date.localeCompare(a.date));
  return result;
}

let cache: { local: boolean; expires: number; request: Promise<PolicyFeed> } | undefined;
export function loadPolicyFeed(): Promise<PolicyFeed> {
  const local = hasLocalArchive();
  if (cache && cache.local === local && cache.expires > Date.now()) return cache.request;
  const request = collect(local);
  const entry = { local, request, expires: Date.now() + 15 * 60_000 };
  cache = entry;
  void request.then(result => {
    if (result.unavailable.length) entry.expires = Date.now() + 2 * 60_000;
  }, () => { entry.expires = 0; });
  return request;
}
