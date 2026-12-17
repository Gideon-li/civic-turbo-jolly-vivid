import { fetchDailyHistory } from "./history-provider.ts";
import { closeWindow } from "./history-data.ts";

type History = Awaited<ReturnType<typeof fetchDailyHistory>> & { fetchedAt: string };
// Startup and server functions may run in different bundles in the same process.
type HistoryState = {
  cache: Map<string, { expires: number; value: History }>;
  pending: Map<string, Promise<History>>;
};
const host = globalThis as typeof globalThis & { stockHistoryCache?: HistoryState };
const { cache, pending }: HistoryState = host.stockHistoryCache ??= { cache: new Map(), pending: new Map() };

/** Only callers with an allow-listed symbol may reach the provider. Cache is bounded. */
export async function loadHistory(symbol: string): Promise<History> {
  const now = new Date();
  const key = symbol + "/" + closeWindow(now);
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const active = pending.get(key);
  if (active) return active;
  const request = (async () => {
    const value = { ...await fetchDailyHistory(symbol,now), fetchedAt: new Date().toISOString() };
    if (cache.size >= 160) cache.delete(cache.keys().next().value!);
    cache.set(key, { value, expires: Date.now() + 5 * 60_000 });
    return value;
  })();
  pending.set(key, request);
  try { return await request; } finally { pending.delete(key); }
}
