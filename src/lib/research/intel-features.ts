import { CALIBRATION_UNIVERSE as stocks } from "./calibration-universe.ts";
import type { Point } from "./contest.ts";

export type EventKind = "policy" | "news" | "ann";
export type IntelEvent = {
  id: string; source: string; title: string; publishedAt: string; firstSeen: string;
  mode: "observed" | "history"; symbol?: string;
};
export type EventFeeds = Record<EventKind, IntelEvent[]>;
export const intelNames = ["政策增强", "新闻增强", "行业热度", "公告增强", "全部情报", "情报组合", "原竞赛组合"];
const categories: Record<string, RegExp> = {
  食品饮料: /食品|白酒|啤酒|饮料|乳业|乳制品|调味品/,
  银行: /银行业|商业银行|银行股|银行板块|存款|贷款|降准|净息差|LPR/,
  非银金融: /券商|证券业|证券公司|证券市场|保险|期货|基金业|非银/,
  家用电器: /家电|电器|空调|冰箱|洗衣机|以旧换新/,
  电力设备: /光伏|锂电|动力电池|新能源|储能|电网|充电桩|风电|电力设备/,
  汽车: /汽车|乘用车|整车|车企|智驾|自动驾驶|商用车/,
  医药生物: /药品|医药|医保|生物科技|创新药|医疗|疫苗|集采|中药/,
  电子: /半导体|芯片|集成电路|消费电子|电子元件|存储器|面板|PCB/,
  通信: /通信|通讯|5G|6G|光模块|运营商|卫星互联网/,
  计算机: /软件|数字经济|计算机|算力|人工智能|大模型|数据中心|网络安全|云计算|\bAI\b/,
  机械设备: /机械|机器人|机床|设备更新|工程装备|工业母机|自动化/,
  公用事业: /电力市场|火电|水电|核电|发电|电价|公用事业|燃气/,
  有色金属: /有色金属|铜价|铝价|黄金|稀土|贵金属|锂价|金价|碳酸锂/,
  煤炭: /煤炭|焦煤|动力煤|煤价|煤矿/,
  交通运输: /交通运输|铁路|航运|航空|机场|高速公路|快递|港口|物流/,
  农林牧渔: /农业|农产品|畜牧|生猪|养殖|粮食|种业|种植|猪肉/,
  房地产: /房地产|楼市|商品房|住房|房贷|地产股|房企|购房/,
  钢铁: /钢铁|钢材|钢价|钢企|铁矿石/,
  石油石化: /原油|油价|石油|石化|油气|天然气/,
  基础化工: /化工|化肥|农药|氟化工|纯碱|化纤|塑料/,
  建筑材料: /建材|水泥|玻璃|建筑材料|防水材料/,
  传媒: /传媒|影视|电影|游戏|出版|广告业|票房|广电/,
};
const macro = /货币政策|财政政策|经济工作|利率|降准|降息|加息|准备金|流动性|公开市场|逆回购|LPR|再贷款|信贷|资本市场|股市|上市公司|证券市场|股票|税收|印花税|消费|内需|外贸|关税|国债|融资融券|投资者|并购重组/;
const names = new Map(stocks.map(s => [s.symbol, s]));
const day = 86_400_000;
const iso = (s: string) => typeof s === "string" && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
const bj = (ms: number) => new Date(ms + day / 3).toISOString().slice(0, 10);
const compact = (s: string) => s.normalize("NFKC").replace(/\s+/g, "").toUpperCase();

// These are title tags, never a preset price impact. Leave negations,
// conflicting words and procedural notices unsigned.
export function sentiment(text: string) {
  if (/不及预期.*超预期|不支持|未获批|未实施|未回购|未增持|未减持|尚未|不涉及|否认|澄清|修订|更正|修正|补充公告|解除|撤销|取消|辟谣|传闻|不存在|未收到|未被|并未|没有|不予|[?？]/.test(text)) return 0;
  const positive = /降准|降息|减税|降费|扶持|支持|提振|鼓励|促进|放宽|扩容|上调评级|预增|扭亏|净利.{0,10}(增长|上升)|中标|签订重大|回购实施完成|首次回购|首次增持|增持.{0,12}完成|获批|超预期|涨停|领涨|大涨|走强|反弹|创新高|突破新高|量价齐升/.test(text);
  const negative = /加息|收紧|限制出口|行政处罚|立案调查|减持|预亏|预减|亏损|净利.{0,10}(下降|下滑)|违约|退市|终止|风险警示|下调评级|不及预期|跌停|领跌|大跌|下挫|下滑|走弱|新低|跳水/.test(text);
  return Number(positive) - Number(negative);
}

type Tagged = { kind: EventKind; available: number; published: number; key: string; flag: number;
  industry: Set<string>; company: Set<string>; market: boolean; policyType: number; observed: boolean };
function tag(kind: EventKind, e: IntelEvent): Tagged {
  if (!e?.id || !e.source || !e.title?.trim() || !iso(e.firstSeen) || !iso(e.publishedAt) ||
      e.firstSeen < e.publishedAt || !["history", "observed"].includes(e.mode) ||
      (kind === "ann" && !names.has(e.symbol ?? ""))) throw Error("情报时间或标识异常");
  const text = compact(e.title), published = Date.parse(bj(Date.parse(e.publishedAt)));
  const observed = e.mode === "observed";
  // A historical date is a proxy, never an observation. Even timed releases
  // wait until the next Beijing day. Observed additions also wait for capture.
  const available = Math.max(published + day - day / 3, observed ? Date.parse(e.firstSeen) : 0);
  const company = new Set<string>(), industry = new Set<string>();
  if (kind === "ann") company.add(e.symbol!);
  else {
    for (const [name, rx] of Object.entries(categories)) if (rx.test(text)) industry.add(name);
    const codes = text.match(/(?<!\d)\d{6}(?!\d)/g);
    for (const s of stocks) if (text.includes(compact(s.name)) || codes?.includes(s.code)) {
      company.add(s.symbol);
      industry.add(s.industry);
    }
  }
  const market = macro.test(text);
  const policyType = /降息|降准|货币政策|再贷款|利率|准备金率|公开市场|LPR|逆回购|流动性/.test(text)
    ? 1 : /证券|资本市场|并购重组|股市|股票|上市公司|监管|处罚|融资融券/.test(text) ? 2 : 0;
  return { kind, available, published, key: kind + "/" + (e.symbol ?? "") + "/" + text, flag: sentiment(text),
    industry, company, market, policyType, observed };
}

function prepare(feeds: EventFeeds, end: string) {
  const cutoff = Date.parse(end + "T17:15:00+08:00");
  const seen = new Map<string, number>();
  const all = (["policy", "news", "ann"] as const).flatMap(kind => feeds[kind].map(e => tag(kind, e)))
    .filter(t => t.available <= cutoff).sort((a, b) => a.available - b.available || a.published - b.published);
  return all.filter(t => {
    const last = seen.get(t.key);
    if (last !== undefined && t.published <= last + 7 * day) return false;
    seen.set(t.key, t.published);
    return true;
  });
}
type Bucket = { count: number; tone: number; pos: number; neg: number; mass: number };
const empty = (): Bucket => ({ count: 0, tone: 0, pos: 0, neg: 0, mass: 0 });
function add(b: Bucket, e: Tagged, w: number) {
  b.count++;
  b.tone += e.flag * w;
  b.mass += w;
  if (e.flag > 0) b.pos += w;
  if (e.flag < 0) b.neg += w;
}
const vector = (b: Bucket) => [b.count, b.mass, b.tone / (1 + b.mass), b.pos, b.neg];
const bucket = (m: Map<string, Bucket>, key: string) => {
  if (!m.has(key)) m.set(key, empty());
  return m.get(key)!;
};
const summary = (b: Bucket) => ({ count: b.count, tone: b.count ? b.tone / (1 + b.mass) : null });

function session(batch: Point[], active: Tagged[]) {
  const date = Date.parse(batch[0].date);
  const market = empty(), monetary = empty(), regulatory = empty(), news = empty();
  const policies = new Map<string, Bucket>(), industries = new Map<string, Bucket>(), mentions = new Map<string, Bucket>();
  const notices = new Map<string, Bucket>(), prior = new Map<string, number>();
  for (const e of active) {
    const age = (date - e.published) / day;
    if (age > 7) {
      if (e.kind === "news") for (const name of e.industry) prior.set(name, (prior.get(name) ?? 0) + 1);
      continue;
    }
    const w = 2 ** (-(age - 1) / 3);
    if (e.kind === "policy") {
      if (e.market) add(market, e, w);
      if (e.policyType) add(e.policyType === 1 ? monetary : regulatory, e, w);
      for (const name of e.industry) add(bucket(policies, name), e, w);
    } else if (e.kind === "news") {
      add(news, e, w);
      for (const name of e.industry) add(bucket(industries, name), e, w);
      for (const symbol of e.company) add(bucket(mentions, symbol), e, w);
    } else for (const symbol of e.company) add(bucket(notices, symbol), e, w);
  }
  const rows = batch.map(p => {
    const name = names.get(p.symbol)!.industry;
    const sector = bucket(industries, name), policy = bucket(policies, name);
    const direct = bucket(mentions, p.symbol), ann = bucket(notices, p.symbol);
    const previous = prior.get(name) ?? 0;
    const heat = Math.log((sector.count + 1) / (previous / 3 + 1));
    const factors = [
      [...vector(market), ...vector(policy), monetary.mass, regulatory.mass],
      [...vector(news), ...vector(sector), ...vector(direct)],
      [sector.count, sector.mass, previous, heat, heat * p.x[3], heat * p.x[4]],
      vector(ann),
    ];
    return { symbol: p.symbol, factors, detail: {
      industry: name, policy: summary(policy), sector: summary(sector), direct: summary(direct),
      ann: summary(ann), heat: previous || sector.count ? heat : null,
    } };
  });
  return { rows, market: summary(market), news: summary(news) };
}

export function intelFeatures(batches: Point[][], feeds: EventFeeds) {
  if (!batches.length || batches.some(b => !b.length || b.some(r => !names.has(r.symbol) || r.date !== b[0].date)
    || new Set(b.map(r => r.symbol)).size !== b.length)) throw Error("情报样本异常");
  const end = batches.at(-1)![0].date;
  const events = prepare(feeds, end);
  let i = 0, last = "";
  let active: Tagged[] = [];
  const factors = new Map<string, number[][]>();
  const byKind = (["policy", "news", "ann"] as const).map(kind => {
    const group = events.filter(t => t.kind === kind);
    if (!group.length) throw Error("缺少情报来源 " + kind);
    return { kind, n: group.length, observed: group.filter(e => e.observed).length,
      latest: bj(group.reduce((m, t) => Math.max(m, t.published), 0)), dates: new Set(group.map(t => t.published)).size };
  });
  let latest: ReturnType<typeof session> | undefined;
  for (const batch of batches) {
    const date = batch[0].date;
    if (date <= last) throw Error("情报交易日乱序");
    const cutoff = Date.parse(date + "T17:15:00+08:00");
    while (i < events.length && events[i].available <= cutoff) active.push(events[i++]);
    active = active.filter(e => e.published >= Date.parse(date) - 28 * day);
    latest = session(batch, active);
    for (const row of latest.rows) factors.set(date + "/" + row.symbol, row.factors);
    last = date;
  }
  return { factors, coverage: { byKind, market: latest!.market, news: latest!.news,
    detail: Object.fromEntries(latest!.rows.map(r => [r.symbol, r.detail])) } };
}

export type Coverage = ReturnType<typeof intelFeatures>["coverage"];
