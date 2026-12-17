import { CALIBRATION_UNIVERSE } from "./calibration-universe.ts";
import { marketClock } from "./history-data.ts";

type Flow = { date: string; share: number };
const symbols = new Set(CALIBRATION_UNIVERSE.map(s => s.symbol));
const marketId = (symbol: string) => symbol.startsWith("sh") ? 1 : 0;
const validDate = (s:string) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s)
  && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
const required = (value: string) => /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;

// Eastmoney historical capital flow, f57 is the net share in percentage
// points. Large + super-large orders provide an independent field check.
export function parseFlow(payload: unknown, symbol: string, asOf: string): Flow[] {
  const response = payload as { rc: number; data?: {code:string;market:number;klines:string[]} };
  const data = response?.data;
  if (!validDate(asOf) || !symbols.has(symbol) || response?.rc !== 0 || !data || data.code !== symbol.slice(2)
    || data.market !== marketId(symbol) || !Array.isArray(data.klines) || data.klines.length > 640) {
    throw Error("资金流向证券或行情不匹配");
  }
  const rows: Flow[] = [];
  let previous = "";
  for (const line of data.klines) {
    if (typeof line !== "string") throw Error("缺少资金流向明细");
    const fields = line.split(",");
    const date = fields[0];
    if (!validDate(date) || date <= previous) throw Error("资金流向日期异常");
    previous = date;
    if (date > asOf || fields.length < 13) continue;
    const [share,large,big,close] = [6,9,10,11].map(i => required(fields[i]));
    if (!(close > 0) || !Number.isFinite(close) || ![share,large,big].every(n => Number.isFinite(n) && Math.abs(n) <= 100)
      || Math.abs(share-large-big) > 0.021) continue;
    rows.push({date,share:share/100});
  }
  return rows;
}

export async function fetchFlow(symbol: string, asOf: string, request = fetch, now = new Date()) {
  const clock = marketClock(now);
  if (!symbols.has(symbol) || !validDate(asOf) || asOf > clock.date ||
    (asOf === clock.date && clock.minutes < 17 * 60 + 15)) throw Error("资金流向标的或截止日期无效");
  const url = "https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?lmt=0&klt=101&secid="
    + marketId(symbol) + "." + symbol.slice(2)
    + "&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65";
  const response = await request(url, {signal:AbortSignal.timeout(5000),
    headers:{Referer:"https://data.eastmoney.com/", "User-Agent":"Mozilla/5.0 HengyanResearch"}});
  if (!response.ok) throw Error("资金流向请求失败");
  return parseFlow(await response.json(),symbol,asOf);
}

export async function flowPanel(asOf: string) {
  const panel = new Map<string,Flow[]>();
  const queue = CALIBRATION_UNIVERSE.values();
  const deadline = Date.now() + 20_000;
  async function worker() {
    for (const {symbol} of queue) {
      if (Date.now() >= deadline) break;
      const data = await fetchFlow(symbol,asOf).catch(() => []);
      if (data.length) panel.set(symbol,data);
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  return panel;
}
