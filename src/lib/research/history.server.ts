import { parseHistory } from "./history-data";

type History = ReturnType<typeof parseHistory> & { source: string; fetchedAt: string };
const cache = new Map<string, { expires: number; value: History }>();
const pending = new Map<string, Promise<History>>();

/** Only callers with an allow-listed symbol may reach the provider. Cache is bounded. */
export async function loadHistory(symbol: string): Promise<History> {
  if (!/^(sh|sz)\d{6}$|^hk\d{5}$/.test(symbol)) throw new Error("股票代码格式不正确。");
  const cached = cache.get(symbol);
  if (cached && cached.expires > Date.now()) return cached.value;
  const active = pending.get(symbol);
  if (active) return active;
  const request = (async () => {
    const isIndex = /^(sh000|sz399)/.test(symbol);
    const path = symbol.startsWith("hk") ? "hkfqkline" : "fqkline";
    const response = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/${path}/get?param=${symbol},day,,,640,${isIndex ? "" : "qfq"}`, {
      headers: { Referer: "https://finance.qq.com/" }, signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error(`历史行情服务暂不可用（HTTP ${response.status}）。`);
    const payload = await response.json() as { code?: number; data?: Record<string, { qfqday?: unknown; day?: unknown }> };
    if (payload.code && payload.code !== 0) throw new Error("历史行情服务返回错误。");
    const node = payload.data?.[symbol];
    // Never silently mix unadjusted stock prices into adjusted-price research.
    const rows = isIndex ? node?.day : node?.qfqday;
    if (!rows) throw new Error("数据源缺少前复权历史，暂不生成预测。");
    const value = { ...parseHistory(rows), source: isIndex ? "腾讯财经 · 日 K" : "腾讯财经 · 前复权日 K", fetchedAt: new Date().toISOString() };
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    cache.set(symbol, { value, expires: Date.now() + 5 * 60_000 });
    return value;
  })();
  pending.set(symbol, request);
  try { return await request; } finally { pending.delete(symbol); }
}
