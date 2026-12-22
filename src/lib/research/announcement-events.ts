import { UNIVERSE } from "./universe.ts";

export type AnnouncementEvent = {
  /** Earliest calendar date eligible at a subsequent stock close, in Beijing. */
  date: string;
  kind: "risk" | "support" | "other";
  title: string;
  /** Conservative upper bound from the source's disclosure timestamps. */
  publishedAt: string;
};

type Snapshot = { events: AnnouncementEvent[]; since: string | null; fetchedAt: string };
type Row = {
  art_code?: unknown;
  title_ch?: unknown;
  title?: unknown;
  codes?: unknown;
  notice_date?: unknown;
  display_time?: unknown;
  eiTime?: unknown;
};

const allowed = new Set(UNIVERSE.map((s) => s.symbol).filter((s) => /^(sh|sz)\d{6}$/.test(s)));
const limit = 100;
const offset = 8 * 60 * 60_000;
const day = 24 * 60 * 60_000;
const localISO = (ms: number) => new Date(ms + offset).toISOString();

// Eastmoney uses Beijing wall time, sometimes with a colon before milliseconds.
// The notice date alone is not evidence of an actual publication time.
function parseTime(raw: unknown, allowDate = false) {
  if (typeof raw !== "string") return NaN;
  const value = allowDate && /^\d{4}-\d\d-\d\d$/.test(raw) ? raw + " 00:00:00" : raw;
  const match = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:[.:](\d{3}))?$/.exec(value);
  if (!match) return NaN;
  const wallTime = match[1] + "T" + match[2] + "." + (match[3] ?? "000");
  const ms = Date.parse(wallTime + "+08:00");
  return Number.isFinite(ms) && localISO(ms).slice(0, -1) === wallTime ? ms : NaN;
}

// Title categories only. Neither "公告" nor a generic report is directional.
function classify(title: string): AnnouncementEvent["kind"] {
  if (/澄清|更正|修订|补充|终止|不再|未实施|未减持|未增持|未回购|取消|中止|解除|撤销|不予|否认|非自愿|风险提示|问询|进展|延期|股权激励|限制性股票|尚未|未收到|未被|不存在|不涉及|业绩预告修正|预增修正|预减修正/.test(title)) return "other";
  const negative = /减持|预亏|预减|首亏|续亏|亏损|立案|处罚|风险警示|退市/.test(title);
  const positive = /增持|回购|预增|扭亏/.test(title);
  if (negative && positive) return "other";
  if (/业绩预减|业绩预亏|业绩首亏|业绩续亏|收到.{0,20}立案告知书|被.{0,12}立案调查|收到.{0,20}行政处罚决定书|被实施(?:退市|其他)风险警示|股东.{0,12}减持股份预披露/.test(title)) return "risk";
  if (/业绩预增|业绩扭亏为盈|首次回购(?:公司)?(?:A股)?股份|(?:股份|股票)回购实施完成|增持(?:公司)?股份计划实施完成|首次增持公司股份/.test(title)) return "support";
  return "other";
}

/** Parse one verified A-share disclosure. Callers constrain the stock universe
 * and apply the observation-time rules of their respective experiments. */
export function parseAnnouncementDisclosure(symbol: string, row: Row, now: Date) {
  if (!/^(sh|sz)\d{6}$/.test(symbol)) return null;
  const market = symbol.startsWith("sh") ? "1" : "0";
  const id = row?.art_code;
  if (typeof id !== "string" || !/^AN\d+$/.test(id)) return null;
  if (!Array.isArray(row.codes) || !row.codes.some((code) =>
    code?.stock_code === symbol.slice(2) && code.market_code === market &&
    typeof code.ann_type === "string" && code.ann_type.split(",").includes("A"))) return null;
  const title = typeof row.title_ch === "string" && row.title_ch.trim() ? row.title_ch : row.title;
  if (typeof title !== "string" || !title.trim()) return null;
  const times = [row.eiTime, row.display_time].filter((v) => v != null && v !== "");
  if (!times.length) return null;
  const time = Math.max(parseTime(row.notice_date, true), ...times.map((v) => parseTime(v)));
  if (!Number.isFinite(time) || !(time <= now.getTime())) return null;
  return { id, title: title.trim(), time };
}

export function parseAnnouncementEvents(symbol: string, rows: unknown, now = new Date()): AnnouncementEvent[] {
  if (!allowed.has(symbol) || !Array.isArray(rows)) return [];
  const byId = new Map<string, AnnouncementEvent | null>();
  for (const row of rows.slice(0, limit) as Row[]) {
    const disclosure = parseAnnouncementDisclosure(symbol, row, now);
    if (!disclosure) continue;
    const { id, title, time } = disclosure;
    const date = localISO(time + day).slice(0, 10);
    if (date > localISO(now.getTime()).slice(0, 10)) continue;
    const publishedAt = localISO(time).slice(0, -1) + "+08:00";
    const previous = byId.get(id);
    // A revised title cannot be attributed to an earlier publication.
    if (previous === null || (previous && previous.title !== title.trim())) {
      byId.set(id, null);
    } else if (!previous || previous.publishedAt < publishedAt) {
      byId.set(id, { date, kind: classify(title), title: title.trim(), publishedAt });
    }
  }
  return [...byId.values()].filter((event): event is AnnouncementEvent => event !== null)
    .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
}

const cache = new Map<string, { expires: number; value: Snapshot }>();
const pending = new Map<string, Promise<Snapshot>>();

/** Server-side only, optional. Empty coverage means unknown, never neutral sentiment. */
export async function loadAnnouncementEvents(symbol: string): Promise<Snapshot> {
  if (!allowed.has(symbol)) return { events: [], since: null, fetchedAt: new Date().toISOString() };
  const cached = cache.get(symbol);
  if (cached && cached.expires > Date.now()) return cached.value;
  const active = pending.get(symbol);
  if (active) return active;
  const request = (async () => {
    let events: AnnouncementEvent[] = [];
    try {
      const url = "https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=" + limit
        + "&page_index=1&ann_type=A&stock_list=" + symbol.slice(2) + "&client_source=web&f_node=0";
      const response = await fetch(url, {
        headers: { Referer: "https://finance.eastmoney.com/", "User-Agent": "Mozilla/5.0 HengyanResearch" },
        signal: AbortSignal.timeout(4000),
      });
      if (response.ok) {
        const payload = await response.json() as { success?: number; data?: { list?: unknown } };
        if (payload.success === 1) events = parseAnnouncementEvents(symbol, payload.data?.list);
      }
    } catch {
      // This input is optional. A stale sample or synthetic event would bias the model.
    }
    const now = Date.now();
    const value = { events, since: events[0]?.date ?? null, fetchedAt: new Date(now).toISOString() };
    const midnight = Math.ceil((now + offset) / day) * day - offset;
    cache.set(symbol, { value, expires: Math.min(midnight, now + (events.length ? 15 : 1) * 60_000) });
    return value;
  })();
  pending.set(symbol, request);
  try { return await request; } finally { pending.delete(symbol); }
}
