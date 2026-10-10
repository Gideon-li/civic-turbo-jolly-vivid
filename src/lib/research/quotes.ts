import { createServerFn } from "@tanstack/react-start";
import { INDICES, UNIVERSE } from "./universe";
import type { Bar, Quote } from "./types";
import { z } from "zod";
import { loadHistory } from "./history.server";

function num(v: string | undefined) {
  if (v == null || v.trim() === "") return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function parseQuotes(raw: string): Record<string, Quote> {
  const out: Record<string, Quote> = {};
  for (const line of raw.split(";")) {
    const m = line.match(/v_([a-z]{2}\d+)="(.*)"/);
    if (!m) continue;
    const symbol = m[1];
    const f = m[2].split("~");
    const q: Quote = {
      symbol,
      code: f[2] ?? "",
      price: num(f[3]),
      prev: num(f[4]),
      open: num(f[5]),
      high: num(f[33]),
      low: num(f[34]),
      change: num(f[31]),
      pct: num(f[32]),
      volume: num(f[6]),
      amountWan: num(f[37]),
      turnover: num(f[38]),
      pe: num(f[39]),
      pb: num(f[46]),
      capYi: num(f[45]),
      circYi: num(f[44]),
      time: f[30] ?? "",
    };
    if (Number.isFinite(q.price) && q.price > 0 && Number.isFinite(q.pct)) out[symbol] = q;
  }
  return out;
}

async function fetchTencent(symbols: string[]) {
  const url = `https://qt.gtimg.cn/q=${symbols.join(",")}`;
  const res = await fetch(url, {
    headers: { Referer: "https://finance.qq.com/", "User-Agent": "Mozilla/5.0 HengyanResearch" },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`quote http ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  return new TextDecoder("latin1").decode(buf);
}

export const fetchQuotes = createServerFn({ method: "GET" }).handler(async () => {
  const symbols = [...INDICES.map((i) => i.symbol), ...UNIVERSE.map((s) => s.symbol)];
  try {
    const raw = await fetchTencent(symbols);
    const quotes = parseQuotes(raw);
    if (Object.keys(quotes).length === 0) throw new Error("行情接口未返回有效报价");
    return { ok: true as const, quotes, source: "tencent", asOf: new Date().toISOString() };
  } catch (e) {
    return {
      ok: false as const,
      quotes: {} as Record<string, Quote>,
      source: "none",
      asOf: new Date().toISOString(),
      error: e instanceof Error ? e.message : "quote fail",
    };
  }
});

export const fetchKlines = createServerFn({ method: "POST" })
  .validator((input: unknown) => z.object({ symbol: z.string().refine((symbol) => [...INDICES, ...UNIVERSE].some((s) => s.symbol === symbol), "未知股票代码") }).parse(input))
  .handler(async ({ data }) => {
    try {
      const history = await loadHistory(data.symbol);
      return { ok: true as const, bars: history.bars.slice(-120) };
    } catch (e) {
      return { ok: false as const, bars: [] as Bar[], error: e instanceof Error ? e.message : "kline fail" };
    }
  });
