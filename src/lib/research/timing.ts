import { marketSessions, type Regime } from "./market-study.ts";
import type { Bar } from "./types.ts";
import type { TimingIntel } from "./timing-intel.ts";

export const TIMING_VERSION = "WF2-TIME-20261216-1";
export type StockBars = {symbol:string;industry:string;bars:Bar[]};
export type FlowPanel = Map<string, {date:string;share:number}[]>;
export type PeerSignal = {
  symbol:string; industry:string; peers:number; relative:number|null; change:number|null; sector:boolean;
  flowPeers:number; share:number|null; flowChange:number|null; flow:boolean|null;
};
export type TimingSession = {
  date:string; regime:Regime; month:number; breadth:number; expanding:number;
  count:number; nearUp:number; nearDown:number; market:boolean; reasons:string[]; signals:PeerSignal[];
};
const avg = (xs: number[]) => xs.reduce((a,b)=>a+b,0) / xs.length;
const threshold = (symbol:string) => /^(sh688|sz30)/.test(symbol) ? 0.199 : 0.099;

export function limitAlert(intel: TimingIntel) {
  if (intel.up === null || intel.down === null || intel.breakRate === null) return null;
  return intel.down > intel.up || intel.breakRate >= 0.5;
}

export const MARKET_REASONS = ["沪深 300 趋势偏弱","上涨和放量上涨的股票都偏少","样本中接近跌停的股票偏多"] as const;

export function marketFilter(regime: Regime, breadth: number, expanding: number,
  nearUp: number, nearDown: number, count: number) {
  const reasons = [];
  if (regime === "偏弱") reasons.push(MARKET_REASONS[0]);
  if (breadth < 0.4 && expanding < 0.15) reasons.push(MARKET_REASONS[1]);
  if (nearDown > nearUp && nearDown / count >= 0.03) reasons.push(MARKET_REASONS[2]);
  return reasons;
}

// At any close use exactly the last six index sessions, never the next
// available row. This avoids quietly shifting suspended stocks' flow windows.
export function timingSessions(index:Bar[], stocks:StockBars[], expected:number, panel:FlowPanel, latestOnly=false) {
  const positions = new Map(index.map((b,i)=>[b.date,i]));
  const bySymbol = new Map([...panel].map(([s,rows]) => [s,new Map(rows.map(v=>[v.date,v.share]))]));
  const output = new Map<string, TimingSession>();
  if (expected <= 0 || stocks.length > expected || new Set(stocks.map(s => s.symbol)).size !== stocks.length) {
    throw Error("择时样本数或证券代码异常");
  }
  for (const s of marketSessions(latestOnly ? index.slice(-60) : index,stocks,expected).values()) {
    const count = s.members.length;
    const nearUp = s.members.filter(m=>m.day >= threshold(m.symbol)-1e-12).length;
    const nearDown = s.members.filter(m=>m.day <= -threshold(m.symbol)+1e-12).length;
    const reasons = marketFilter(s.regime,s.breadth,s.expanding,nearUp,nearDown,count);
    const t = positions.get(s.date)!;
    const dates = index.slice(t-5,t+1).map(b=>b.date);
    const flows = new Map<string,{recent:number;prev:number}>();
    for (const m of s.members) {
      const stock = bySymbol.get(m.symbol);
      if (!stock) continue;
      const values = dates.map(d=>stock.get(d)!);
      if (values.every(x => Number.isFinite(x) && Math.abs(x) <= 1)) {
        flows.set(m.symbol,{recent:avg(values.slice(3)),prev:avg(values.slice(0,3))});
      }
    }
    const signals = s.members.map(own => {
      const peers = s.members.filter(m=>m.industry === own.industry && m.symbol !== own.symbol);
      const relative = peers.length >= 2 ? avg(peers.map(m=>m.week))-s.week : null;
      const change = relative === null ? null : relative-(avg(peers.map(m=>m.prev))-s.prev);
      const sector = relative !== null && change !== null && (relative > 0 || change > 0);
      const observed = peers.flatMap(m=>flows.has(m.symbol) ? [flows.get(m.symbol)!] : []);
      const valid = observed.length >= 2 && observed.length >= peers.length*0.8;
      const share = valid ? avg(observed.map(v=>v.recent)) : null;
      const flowChange = share !== null ? share - avg(observed.map(v=>v.prev)) : null;
      const flow = share === null || flowChange === null ? null : share > 0 && flowChange > 0;
      return { symbol:own.symbol,industry:own.industry,peers:peers.length,relative,change,sector,
        flowPeers:observed.length,share,flowChange,flow };
    });
    output.set(s.date,{date:s.date,regime:s.regime,month:s.month,breadth:s.breadth,expanding:s.expanding,
      count,nearUp,nearDown,reasons,market:!reasons.length,signals});
  }
  return output;
}
