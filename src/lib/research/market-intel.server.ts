import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hasLocalArchive } from "./forecast-archive.server.ts";
import { loadFunding } from "./funding.server.ts";
import { loadHistory } from "./history.server.ts";
import { closeWindow } from "./history-data.ts";
import { loadLimitStats, savedLimits, type LimitStats } from "./limit-stats.server.ts";
import { loadPolicyFeed } from "./policy-feed.server.ts";

function rememberLimits(stats: LimitStats) {
  // Keep the first observation, including any missing fields. Later snapshots
  // can still be displayed without being attributed to the earlier time.
  const dir = join(process.cwd(), ".local", "limits");
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, stats.date + ".json"),
      JSON.stringify({ ...stats, firstSeen: new Date().toISOString() }), { flag: "wx", mode: 0o600 });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return true;
    console.warn("[market-intel] 涨跌停数据存档失败。");
    return false;
  }
}

async function collect(local: boolean) {
  const policyJob = loadPolicyFeed().catch(() => null);
  const index = await loadHistory("sh000300").catch(() => null);
  const date = index && !index.stale ? index.asOf : null;
  const [limits, funding, policy] = await Promise.all([
    date ? loadLimitStats(date).catch(() => null) : null,
    date ? loadFunding(date).catch(() => null) : null,
    policyJob,
  ]);
  const archiveError = local && limits !== null && !rememberLimits(limits);
  let saved = null;
  if (local && date && !limits) {
    try {
      const raw = JSON.parse(readFileSync(join(process.cwd(), ".local", "limits", date+".json"), "utf8"));
      saved = savedLimits(raw, date);
    } catch { /* An absent or unreadable snapshot is never replaced with another date. */ }
  }
  return { date, limits: limits ?? saved, limitSavedAt: saved?.firstSeen ?? null, funding, policy, local, archiveError };
}

type Snapshot = Awaited<ReturnType<typeof collect>>;
// The server plugin and server functions are separate bundles in production.
const scope = globalThis as typeof globalThis & {
  stockIntelCache?: { window: number; expires: number; local: boolean; job: Promise<Snapshot> };
};

export async function loadMarketIntel(): Promise<Snapshot> {
  const local = hasLocalArchive();
  const cached = scope.stockIntelCache;
  if (cached && cached.window === closeWindow() && cached.local === local && cached.expires > Date.now()) return cached.job;
  const entry = { window:closeWindow(), local, expires: Date.now() + 60_000, job: collect(local) };
  scope.stockIntelCache = entry;
  try {
    return await entry.job;
  } catch (error) {
    entry.expires = 0;
    throw error;
  }
}
