import { marketClock, parseHistory } from "./history-data.ts";

const DAYS = 640;
const isIndex = (symbol: string) => /^(sh000|sz399)/.test(symbol);
const marketId = (symbol: string) => symbol.startsWith("hk") ? 116 : symbol.startsWith("sh") ? 1 : 0;

async function fetchDaily(url: string, referer: string, request: typeof fetch) {
  const response = await request(url, {
    headers: { Referer: referer, "User-Agent": "Mozilla/5.0 HengyanResearch" },
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function tencent(symbol: string, now: Date, request: typeof fetch) {
  const index = isIndex(symbol);
  const path = symbol.startsWith("hk") ? "hkfqkline" : "fqkline";
  const payload = await fetchDaily(
    `https://web.ifzq.gtimg.cn/appstock/app/${path}/get?param=${symbol},day,,,${DAYS},${index ? "" : "qfq"}`,
    "https://finance.qq.com/", request,
  );
  if (payload?.code !== 0) throw new Error("行情接口返回错误");
  const node = payload.data?.[symbol];
  // Even a qfq request can return only "day". That is not evidence of an adjusted series.
  const rows = index ? node?.day : node?.qfqday;
  if (!rows) throw new Error(index ? "缺少指数数据" : "缺少前复权历史");
  return { ...parseHistory(rows, now), source: index ? "腾讯财经 · 日 K" : "腾讯财经 · 前复权日 K" };
}

async function eastmoney(symbol: string, now: Date, request: typeof fetch) {
  const index = isIndex(symbol);
  const market = marketId(symbol);
  const code = symbol.slice(2);
  const date = marketClock(now).date;
  const begin = `${Number(date.slice(0, 4)) - 3}0101`;
  // klt=101 daily, fqt=1 forward-adjusted. Request a full series, never splice providers.
  const payload = await fetchDaily(
    "https://push2his.eastmoney.com/api/qt/stock/kline/get?fields1=f1,f2,f3,f4,f5,f6" +
      `&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=101&fqt=${index ? 0 : 1}` +
      `&secid=${market}.${code}&beg=${begin}&end=${date.replaceAll("-", "")}`,
    "https://quote.eastmoney.com/", request,
  );
  const data = payload?.data;
  if (payload?.rc !== 0 || data?.code !== code || data.market !== market || !Array.isArray(data.klines)) {
    throw new Error("行情标的或市场不匹配");
  }
  // An unfinished session must not evict the oldest completed close.
  const rows = data.klines.slice(-DAYS - 1).map((line: unknown) => {
    if (typeof line !== "string") throw new Error("日 K 格式不完整");
    const row = line.split(",").slice(0, 6);
    // Tencent reports STAR in shares. Eastmoney reports those volumes in 100-share lots.
    // Main-board / ChiNext use lots on both feeds, and HK uses shares on both.
    if (symbol.startsWith("sh688") && row[5]?.trim()) row[5] = String(Number(row[5]) * 100);
    return row;
  });
  const history = parseHistory(rows, now);
  history.bars = history.bars.slice(-DAYS);
  if (history.stale) throw new Error("备用日 K 已过期");
  history.warnings.push("腾讯财经数据不可用，本次完整日线来自东方财富。不同来源的复权价格和成交量精度可能略有差异。");
  return { ...history, source: index ? "东方财富 · 日 K" : "东方财富 · 前复权日 K" };
}

function explain(error: unknown) {
  if (error instanceof SyntaxError) return "行情格式错误";
  if (error instanceof TypeError) return "网络请求失败";
  if (error instanceof Error && error.name === "TimeoutError") return "请求超时";
  return error instanceof Error ? error.message : "行情不可用";
}

/** Callers validate against the research universe before reaching either provider. */
export async function fetchDailyHistory(symbol: string, now = new Date(), request: typeof fetch = fetch) {
  if (!/^(?:(?:sh|sz)\d{6}|hk\d{5})$/.test(symbol)) throw new Error("股票代码格式不正确。");
  try {
    return await tencent(symbol, now, request);
  } catch (primary) {
    try {
      return await eastmoney(symbol, now, request);
    } catch (secondary) {
      throw new Error(`腾讯财经（${explain(primary)}）、东方财富（${explain(secondary)}）均未取得有效日线，请稍后重试。`);
    }
  }
}
