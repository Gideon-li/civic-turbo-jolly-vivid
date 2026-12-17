import type { Bar } from "./types";

/** Provider dates are exchange-local (Shanghai / Hong Kong, both UTC+8). */
export function marketClock(now = new Date()) {
  const local = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return { date: local.toISOString().slice(0, 10), minutes: local.getUTCHours() * 60 + local.getUTCMinutes() };
}

/** Invalidate close-dependent caches at 17:15 Shanghai time, including
 * requests that started just before the cutoff and finished afterwards. */
export function closeWindow(now = new Date()) {
  return Math.floor((now.getTime() - (9 * 60 + 15) * 60_000) / 86_400_000);
}

export function parseHistory(rows: unknown, now = new Date()) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("数据源未返回日 K 线，请稍后重试。");
  const clock = marketClock(now);
  const bars: Bar[] = [];
  let excluded = 0;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) throw new Error("日 K 数据格式不完整。");
    const [date, ...values] = row;
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
      throw new Error("日 K 日期无效。");
    }
    const [open, close, high, low, volume] = values.slice(0, 5).map((v) => v === "" || v == null ? NaN : Number(v));
    if (![open, close, high, low, volume].every(Number.isFinite) || Math.min(open, close, high, low) <= 0 ||
      volume < 0 || high < Math.max(open, close) || low > Math.min(open, close) || low > high) {
      throw new Error(`日 K 数据异常（${date}），暂停预测。`);
    }
    // Conservatively allow today's daily candle only after both markets have closed.
    if (date > clock.date || (date === clock.date && clock.minutes < 17 * 60 + 15) || volume === 0) {
      excluded += 1;
      continue;
    }
    bars.push({ date, open, close, high, low, volume });
  }
  bars.sort((a, b) => a.date.localeCompare(b.date));
  if (bars.some((b, i) => i > 0 && b.date === bars[i - 1].date)) throw new Error("日 K 存在重复日期，暂停预测。");
  if (!bars.length) throw new Error("没有已收盘且有效的日 K 数据。");
  const asOf = bars[bars.length - 1].date;
  const stale = Date.parse(clock.date) - Date.parse(asOf) > 7 * 24 * 60 * 60 * 1000;
  const warnings: string[] = [];
  if (excluded) warnings.push(`已排除 ${excluded} 根未收盘、未来或零成交 K 线。周期按该股票有效交易记录计，停牌可能延长实际持有时间。`);
  if (stale) warnings.push(`最新完整日 K 为 ${asOf}，已超过 7 个自然日；节假日、停牌或数据延迟均可能导致，请勿视作当前行情预测。`);
  return { bars, asOf, stale, warnings };
}
