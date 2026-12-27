// Private, append-only observation history. Do not use post-event price fields
// from the disclosure provider, or treat the absence of a report as zero flow.
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { CALIBRATION_UNIVERSE } from "../src/lib/research/calibration-universe.ts";
import { fetchFlow } from "../src/lib/research/timing-flow.server.ts";
import { marketClock } from "../src/lib/research/history-data.ts";

const start = "2024-10-01";
const pool = new Map(CALIBRATION_UNIVERSE.map(({ code, symbol }) => [code, symbol]));
const markets = new Map([["007", "融资融券_沪证"], ["001", "融资融券_深证"]]);
const sources = {
  flow: "东方财富 · 个股主力净流入占比",
  margin: "东方财富 · 沪深融资净买入 / 沪深融资余额",
  billboard: "东方财富 · 单日龙虎榜机构净买入额（元）",
};
const shift = (s, n) => new Date(Date.parse(s) + 86400000*n).toISOString().slice(0, 10);
const dateOK = s => typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && shift(s,0) === s;
const session = s => dateOK(s) && ![0,6].includes(new Date(s).getUTCDay());
const id = r => [r.kind,r.symbol,r.date].join("/");
const group = (map, key, v) => {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(v);
};
const dateOf = d => {
  const date = typeof d === "string" ? d.slice(0,10) : "";
  if (!session(date) || d !== date+" 00:00:00") throw Error("资金日期无效");
  return date;
};

export function marginRows(raw) {
  const grouped = new Map();
  for (const row of raw) {
    const d = dateOf(row.DIM_DATE);
    group(grouped, d, row);
  }
  const rows = [];
  for (const [date, pair] of grouped) {
    if (pair.length !== 2 || pair[0].SCDM === pair[1].SCDM) continue;
    if (pair.some(r => !markets.has(r.SCDM) || markets.get(r.SCDM) !== r.XOB_MARKET_0001 ||
      ![r.RZYE,r.RQYE,r.RZMRE,r.RZCHE,r.RZRQYE].every(v => Number.isSafeInteger(v) && v >= 0) ||
      r.RZYE <= 0 || !Number.isSafeInteger(r.RZJME) || r.RZMRE-r.RZCHE !== r.RZJME ||
      r.RZYE+r.RQYE !== r.RZRQYE)) continue;
    const [a,b] = pair;
    rows.push({kind:"margin",symbol:"market",date,value:(a.RZJME+b.RZJME)/(a.RZYE+b.RZYE)});
  }
  return rows;
}

export function institutionRows(raw) {
  const grouped = new Map();
  for (const r of raw) {
    const symbol = pool.get(r.SECURITY_CODE);
    if (!symbol || r.SECUCODE !== r.SECURITY_CODE + "." + symbol.slice(0,2).toUpperCase() ||
        r.MARKET !== (symbol.startsWith("sh") ? "沪市" : "深市")) throw Error("龙虎榜证券不符");
    // Several listing reasons may describe identical trades. Never add up
    // overlapping windows, or mix the one-day measure with a multi-day total.
    if (typeof r.EXPLANATION !== "string" || !/^(日|有价格涨跌幅限制的日)/.test(r.EXPLANATION) ||
        /累计|连续/.test(r.EXPLANATION)) continue;
    const date = dateOf(r.TRADE_DATE);
    const ok = [r.BUY_AMT,r.SELL_AMT,r.NET_BUY_AMT].every(Number.isFinite) &&
      r.BUY_AMT>=0 && r.SELL_AMT>=0 && Math.abs(r.BUY_AMT-r.SELL_AMT-r.NET_BUY_AMT)<.021;
    const entry = {kind:"billboard",symbol,date,value:ok?r.NET_BUY_AMT:null};
    group(grouped, id(entry), entry);
  }
  return [...grouped.values()].flatMap(g =>
    g[0].value !== null && g.every(r => r.value === g[0].value) ? [g[0]] : []);
}

export function availableOn(kind,date,firstSeen,history) {
  const delayed = shift(date, kind === "margin" ? 2 : 1);
  const clock = marketClock(new Date(firstSeen));
  const observed = shift(clock.date, Number(clock.minutes >= 17*60+15));
  return history || delayed > observed ? delayed : observed;
}

function validEntry(r,asOf) {
  return r && Object.hasOwn(sources,r.kind) && session(r.date) && r.date >= start && r.date <= asOf &&
    (r.kind==="margin" ? r.symbol==="market" : typeof r.symbol==="string" && pool.get(r.symbol.slice(2))===r.symbol) &&
    Number.isFinite(r.value) && (r.kind!=="flow" || Math.abs(r.value)<=1);
}

export function mergeCapital(prior, incoming, {asOf,now,backfill=false,warnings=[]}) {
  if (!dateOK(asOf) || asOf > marketClock(now).date || (prior &&
      (prior.version !== 1 || !Array.isArray(prior.rows) || !dateOK(prior.asOf) || prior.asOf>asOf)))
    throw Error("资金存档或截止日期无效");
  const seen = new Map();
  const firstSeen = now.toISOString();
  for (const r of prior?.rows ?? []) {
    if (!validEntry(r,prior.asOf) || typeof r.history !== "boolean" || seen.has(id(r)) ||
      typeof r.firstSeen !== "string" || !Number.isFinite(Date.parse(r.firstSeen)) ||
      new Date(r.firstSeen).toISOString()!==r.firstSeen || r.firstSeen>firstSeen ||
      r.available!==availableOn(r.kind,r.date,r.firstSeen,r.history)) throw Error("资金原始记录异常，保留原件");
    seen.set(id(r),r);
  }
  const history = !prior && backfill;
  for (const row of incoming) {
    if (!validEntry(row,asOf)) throw Error("资金记录异常");
    if (!seen.has(id(row))) {
      const {kind,symbol,date,value} = row;
      seen.set(id(row),{kind,symbol,date,value,available:availableOn(kind,date,firstSeen,history),firstSeen,history});
    }
  }
  return {version:1,asOf,updated:firstSeen,sources,warnings,rows:[...seen.values()].sort((a,b) =>
    a.date.localeCompare(b.date) || id(a).localeCompare(id(b)))};
}

async function download(kind,begin,end,request,deadline) {
  const margin = kind==="margin";
  const field = margin ? "DIM_DATE" : "TRADE_DATE";
  const filter = "("+field+">='"+begin+"')("+field+"<='"+end+"')"+
    (margin ? '(SCDM in ("001","007"))' : '(SECURITY_CODE in ("'+[...pool.keys()].join('","')+'"))');
  const rows = [];
  let count, pages;
  for (let page=1; page<=8; page++) {
    if (Date.now()>deadline) throw Error("采集超时");
    const url = new URL("https://datacenter-web.eastmoney.com/api/data/v1/get");
    url.search = new URLSearchParams({
      reportName:margin?"RPTA_WEB_RZRQ_LSSH":"RPT_ORGANIZATION_TRADE_DETAILS",
      columns:margin?"DIM_DATE,SCDM,XOB_MARKET_0001,RZYE,RQYE,RZMRE,RZCHE,RZJME,RZRQYE":
        "SECUCODE,SECURITY_CODE,TRADE_DATE,BUY_AMT,SELL_AMT,NET_BUY_AMT,EXPLANATION,MARKET",
      filter,sortColumns:field+","+(margin?"SCDM":"SECURITY_CODE"),sortTypes:"-1,1",
      pageNumber:String(page),pageSize:"500",source:"WEB",client:"WEB",
    }).toString();
    const response = await request(url,{signal:AbortSignal.timeout(7000),redirect:"error",
      headers:{Referer:"https://data.eastmoney.com/","User-Agent":"Mozilla/5.0 HengyanResearch"}});
    if (!response.ok) throw Error("接口失败");
    const {success,result,code} = await response.json();
    if (!margin && page===1 && !success && code===9201 && result===null) return [];
    if (success!==true || !Array.isArray(result?.data) || !Number.isSafeInteger(result.count) ||
        result.count<0 || result.pages!==Math.ceil(result.count/500) ||
        (page>1 && (count!==result.count || pages!==result.pages)) ||
        result.data.length!==Math.min(500,result.count-rows.length)) throw Error("资金分页不完整");
    ({count,pages} = result);
    if (result.data.some(r=>dateOf(r[field])<begin || dateOf(r[field])>end)) throw Error("资金日期越界");
    rows.push(...result.data);
    if (rows.length===count) return rows;
  }
  throw Error("资金分页超限");
}

export async function collectCapital(root,{backfill=false,request=fetch,clock=()=>new Date()}={}) {
  const file = join(root,"capital-feed.json");
  const prior = await readFile(file,"utf8").then(JSON.parse).catch(e=>{
    if(e.code!=="ENOENT") throw e;
    return null;
  });
  const now = clock();
  const local = marketClock(now);
  const asOf = shift(local.date,local.minutes>=17*60+15 ? 0 : -1);
  // Recheck the recent window for late publications. Extend the query after a
  // prolonged shutdown without ever moving a new observation into the past.
  const recent = shift(asOf,-56);
  const resume = prior ? shift(prior.asOf,-10) : recent;
  const earliest = resume < recent ? resume : recent;
  const begin = (!prior && backfill) || earliest < start ? start : earliest;
  const warnings = [];
  const deadline = Date.now()+105000;
  const incoming = [];
  const queue = pool.values();
  let received=0;
  const missing = [];
  async function flows(symbol) {
    const data = await fetchFlow(symbol,asOf,request,now).catch(()=>[]);
    const eligible = data.filter(r=>session(r.date) && r.date>=start);
    if (!eligible.length) return false;
    received++;
    for (const {date,share} of eligible) incoming.push({kind:"flow",symbol,date,value:share});
    return true;
  }
  async function worker(iter,retry=false) {
    for (const symbol of iter) {
      if (Date.now()>deadline) break;
      if (!await flows(symbol) && !retry) missing.push(symbol);
    }
  }
  async function reports(kind) {
    try {
      const data = await download(kind,begin,asOf,request,deadline);
      const rows = kind==="margin" ? marginRows(data) : institutionRows(data);
      if (kind==="margin" && !rows.length) throw Error("无完整两市数据");
      incoming.push(...rows);
      if (kind==="margin" && new Set(data.map(r=>r.DIM_DATE)).size>rows.length)
        warnings.push("部分融资日期缺少沪深配对或金额核验失败，已跳过。");
    } catch {
      warnings.push(sources[kind]+"未完成更新，保留已有数据。");
    }
  }
  await Promise.all([reports("margin"),reports("billboard"),worker(queue),worker(queue),worker(queue),worker(queue)]);
  const retry = missing.values();
  await Promise.all([worker(retry,true),worker(retry,true)]);
  if (received<pool.size) warnings.push("主力净流入占比更新 "+received+"/"+pool.size+" 只，缺失部分保留已有数据。");
  if (!incoming.length) throw Error("无有效资金数据，保留上次存档");
  const archive = mergeCapital(prior,incoming,{asOf,now:clock(),backfill,warnings});
  await mkdir(root,{recursive:true});
  const tmp = file+"."+randomUUID()+".tmp";
  await writeFile(tmp,JSON.stringify(archive),{flag:"wx",mode:0o600});
  await rename(tmp,file);
  return archive;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const archive = await collectCapital(resolve(".local/contest"),{backfill:process.argv.includes("--backfill")});
  for (const kind of Object.keys(sources)) {
    const rows = archive.rows.filter(r=>r.kind===kind);
    console.log(sources[kind],rows.length,"条",new Set(rows.map(r=>r.symbol)).size,"个标的",
      rows[0]?.date,rows.at(-1)?.date);
  }
  for (const warning of archive.warnings) console.warn(warning);
}
