import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hasLocalArchive } from "./forecast-archive.server.ts";
import { marketClock } from "./history-data.ts";

export type Funding = {
  date: string;
  source: string;
  items: { label: string; value: number; unit: string }[];
  note: string;
};

type Row = {
  DIM_DATE: string; SCDM: string; XOB_MARKET_0001: string;
  RZYE: number; RQYE: number; RZMRE: number; RZCHE: number; RZJME: number; RZRQYE: number;
};

const markets = new Map([["007", "融资融券_沪证"], ["001", "融资融券_深证"]]);
const weekBefore = (date: string) => new Date(Date.parse(date) - 7 * 86400000).toISOString().slice(0, 10);
function validDate(date: string) {
  return typeof date === "string" && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0, 10) === date;
}

// Check both market identity and both accounting identities, in the source's yuan.
function validRow(r: Row) {
  return markets.get(r.SCDM) === r.XOB_MARKET_0001 &&
    [r.RZYE, r.RQYE, r.RZMRE, r.RZCHE, r.RZRQYE].every(n => Number.isSafeInteger(n) && n >= 0) &&
    r.RZYE > 0 && Number.isSafeInteger(r.RZJME) && r.RZYE + r.RQYE === r.RZRQYE &&
    r.RZMRE - r.RZCHE === r.RZJME;
}

export function parseFunding(payload: unknown, date: string): Funding | null {
  const data = payload as { success?: boolean; result?: { data?: Row[]; count?: number } } | null;
  const rows = data?.result?.data;
  if (!validDate(date) || data?.success !== true || !Array.isArray(rows) ||
      data.result?.count !== rows.length || rows.length > 30) return null;
  const from = weekBefore(date);
  const byDay = new Map<string, Row[]>();
  for (const row of rows) {
    if (!markets.has(row?.SCDM) || typeof row.DIM_DATE !== "string") continue;
    const d = row.DIM_DATE.slice(0, 10);
    if (!validDate(d) || row.DIM_DATE !== d + " 00:00:00" || d > date || d < from ||
        [0, 6].includes(new Date(d).getUTCDay())) continue;
    byDay.set(d, [...(byDay.get(d) ?? []), row]);
  }

  // Publication times differ. Never fill one market with a value from a different session.
  for (const d of [...byDay.keys()].sort().reverse()) {
    const pair = byDay.get(d)!;
    if (pair.length !== 2 || pair[0].SCDM === pair[1].SCDM || !pair.every(validRow)) continue;
    const item = (label: string, field: "RZYE" | "RZMRE" | "RZJME" | "RQYE") => ({
      label, value: Number(((pair[0][field] + pair[1][field]) / 1e8).toFixed(2)), unit: "亿元",
    });
    return {
      date: d, source: "东方财富 · 沪深融资融券汇总",
      items: [item("融资余额", "RZYE"), item("融资买入额", "RZMRE"),
        item("融资净买入", "RZJME"), item("融券余额", "RQYE")],
      note: (d === date ? "" : "截至所选行情日，采用最近两市数据齐全的交易日。") +
        "沪深两市合计，不含北交所。融资净买入为融资买入额减偿还额。数据可能延迟披露，仅供观察。",
    };
  }
  return null;
}

function remember(snapshot: Funding) {
  if (!hasLocalArchive()) return;
  // A later download of older balances must not backdate when they became known.
  const folder = join(process.cwd(), ".local", "funding");
  try {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, snapshot.date + ".json"),
      JSON.stringify({ ...snapshot, firstSeen: new Date().toISOString() }), { flag: "wx", mode: 0o600 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") console.warn("[funding] 本机资金观察存档失败。");
  }
}

async function fetchFunding(date: string): Promise<Funding | null> {
  const url = new URL("https://datacenter-web.eastmoney.com/api/data/v1/get");
  url.search = new URLSearchParams({
    reportName: "RPTA_WEB_RZRQ_LSSH", columns: "DIM_DATE,SCDM,XOB_MARKET_0001,RZYE,RQYE,RZMRE,RZCHE,RZJME,RZRQYE",
    sortColumns: "DIM_DATE", sortTypes: "-1", pageNumber: "1", pageSize: "30", source: "WEB", client: "WEB",
    filter: "(DIM_DATE<='" + date + "')(DIM_DATE>='" + weekBefore(date) + "')",
  }).toString();
  const response = await fetch(url, {
    headers: { Referer: "https://data.eastmoney.com/rzrq/", "User-Agent": "Mozilla/5.0 HengyanResearch" },
    signal: AbortSignal.timeout(4500), redirect: "error",
  });
  if (!response.ok) return null;
  const snapshot = parseFunding(await response.json(), date);
  if (snapshot) remember(snapshot);
  return snapshot;
}

const cache = new Map<string, { expires: number; job: Promise<Funding | null> }>();
let nextRequest = 0;
export async function loadFunding(date: string): Promise<Funding | null> {
  if (!validDate(date) || date > marketClock().date) return null;
  const now = Date.now();
  const saved = cache.get(date);
  if (saved && saved.expires > now) return saved.job;
  if (now < nextRequest) return null;
  nextRequest = now + 1000;
  if (cache.size >= 16) cache.delete(cache.keys().next().value!);
  const entry = { expires: now + 60_000, job: fetchFunding(date).catch(() => null) };
  cache.set(date, entry);
  const result = await entry.job;
  if (result) entry.expires = now + (result.date === date ? 15 : 5) * 60_000;
  return result;
}
