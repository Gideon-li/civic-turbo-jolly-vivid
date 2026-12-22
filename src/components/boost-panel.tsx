import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { boostNames, type Race } from "@/lib/research/boost";
import { intelNames } from "@/lib/research/intel-features";
import type { fetchContest, fetchIndividual } from "@/lib/research/contest-api";

type Local = Awaited<ReturnType<typeof fetchContest>>;
type Stock = Awaited<ReturnType<typeof fetchIndividual>>["boost" | "intel"][number];
const modes = ["全部历史", "近 60 期", "真实留存"];
const panel = "grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5";
const row = "flex flex-wrap items-center justify-between gap-2";
const note = "text-xs leading-relaxed text-steel";
const table = "w-full tabular text-right text-xs sm:text-sm [&_th]:font-normal [&_th]:pb-2 [&_th]:text-steel [&_td]:py-3 [&_tr]:border-b [&_tr]:border-border [&_tr>*:first-child]:text-left [&_tr>*:not(:first-child)]:pl-1 sm:[&_tr>*:not(:first-child)]:pl-3";
const pct = (p?: number | null) => p == null ? "—" : (p * 100).toFixed(2) + "%";
const points = (v: number) => (v > 0 ? "+" : "") + (100 * v).toFixed(2);
const hitRate = (v: { n: number; hits: number[] } | null, i: number) => v?.n ? v.hits[i] / v.n : null;

function Weight({ weight }: { weight?: number }) {
  if (weight == null) return <span className="text-steel">—</span>;
  return <div className="ml-auto max-w-24">
    {weight ? pct(weight) : "暂停"}
    <div className="mt-1 h-1 rounded-full bg-border">
      <div className="h-full rounded-full bg-steel" style={{ width: pct(weight) }} />
    </div>
  </div>;
}

export function BoostPanel({ race, live, aligned, coverage }: {
  race: Race; live: Local["boostLive"]; aligned: boolean; coverage?: Local["coverage"];
}) {
  const labels = coverage ? intelNames : boostNames;
  const heading = coverage ? "情报竞赛" : "机器学习竞赛";
  const [mode, setMode] = useState(0);
  const [sort, setSort] = useState("brier");
  const actual = mode === 2;
  const g = mode === 1 ? race.recent : race.all;
  const ci = g.directionInterval;
  const rate = (i: number) => actual ? hitRate(live, i) : g.models[i].accuracy;
  const value = (i: number) => actual || sort === "direction" ? rate(i) ?? -1
    : sort === "top" ? g.models[i].top10.rate ?? -1 : -(g.models[i].brier ?? 1);
  const order = [0, 1, 2, 3, 4].sort((a, b) => value(b) - value(a));
  const mix = rate(5), old = rate(6);
  const training = race.folds.at(-1)!;
  const n = actual ? live?.n ?? 0 : g.n;
  return <>
    <section className={panel}>
      <div className={row}>
        <h2 className="text-lg font-medium">{heading}</h2>
        <div role="group" aria-label="竞赛验证区间" className="flex gap-1">
          {modes.map((name, i) => <Button key={name} className="h-11 px-2 sm:px-3" variant={mode === i ? "default" : "ghost"}
            aria-pressed={mode === i} onClick={() => setMode(i)}>{name}</Button>)}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[[labels[5] + "命中", pct(mix)], [labels[6] + "命中", pct(old)],
          ["命中差（百分点）", mix == null || old == null ? "—" : points(mix - old)],
          ["已核对样本", n.toLocaleString("zh-CN")]].map(([label, result]) =>
          <div key={label}><p className={note}>{label}</p><p className="mt-1 text-xl font-medium tabular">{result}</p></div>)}
      </div>
      <div className={cn(note, "grid gap-1 border-t border-border pt-3")}>
        {actual ? <p>{live ? "已留存 " + live.issued + " 条个股预测，已核对 " + live.dates + " 个预测日。" +
          (n ? "逐条核对首次发布的方向。" : "等待到期，暂不计算命中率。") : "真实首发记录仅在本机保存。固定回测不计入真实留存。"}</p>
          : <>
            <p>预测日 {g.from} 至 {g.to} · {g.dates} 期 · 同期上涨占 {pct(g.baseRate)}，全部预测为非涨可命中 {pct(1 - (g.baseRate ?? 0))}。</p>
            {ci && <p>组合命中差的 95% 区间为 {points(ci.low)} 至 {points(ci.high)} 个百分点。{ci.low <= 0 && ci.high >= 0 && "区间包含零，尚未验证稳定提升。"}</p>}
          </>}
      </div>
    </section>
    <section className={panel}>
      <div className={row}>
        <h2 className="font-medium">{coverage ? "五组新增因子" : "五个候选模型"}</h2>
        {!actual && <select aria-label="竞赛排序" value={sort} onChange={e => setSort(e.target.value)}
          className="min-h-11 rounded-md border border-border-strong bg-surface-2 px-3 text-sm">
          <option value="brier">概率误差从低到高</option>
          <option value="direction">方向命中从高到低</option>
          <option value="top">前十上涨率从高到低</option>
        </select>}
      </div>
      <table className={table} aria-label={heading}>
        <thead><tr><th>模型</th><th>{actual ? "留存命中" : "方向命中"}</th>
          {actual ? <th>命中数</th> : <><th>概率误差</th><th className="hidden sm:table-cell">看涨命中</th>
            <th className="hidden sm:table-cell">前十上涨</th><th className="hidden lg:table-cell">每笔净收益</th></>}
          <th>当前权重</th></tr></thead>
        <tbody>{[...order, 5, 6].map(i => {
          const m = g.models[i];
          return <tr key={i} className={i === 5 ? "bg-surface-2 font-medium" : ""}>
            <td>{labels[i]}{!actual && <div className="mt-1 text-steel sm:hidden">前十 {pct(m.top10.rate)}</div>}</td>
            <td>{pct(rate(i))}</td>
            {actual ? <td>{n ? live?.hits[i] : "—"}</td> : <><td>{m.brier?.toFixed(5) ?? "—"}</td>
              <td className="hidden sm:table-cell">{pct(m.precision)}</td>
              <td className="hidden sm:table-cell">{pct(m.top10.rate)}</td>
              <td className="hidden lg:table-cell">{pct(m.top10.net)}</td></>}
            <td><Weight weight={race.weights[i]} /></td>
          </tr>;
        })}</tbody>
      </table>
      <div className={cn(row, note)}>
        <p>权重用于 {race.date} 至 {race.ref} 的预测。切换统计区间不会改变权重。</p>
        {aligned && <Link to="/contest" search={{ view: "ranking", h: race.h, ml: coverage ? "intel" : true }}
          className="inline-flex min-h-11 items-center text-sm font-medium text-fg hover:underline">查看{labels[5]}排名 →</Link>}
      </div>
      {!actual && <p className={note}>方向命中看全部涨跌判断，前十上涨率只看每期上涨概率最高的 10 只。每笔净收益按前十模拟，扣除 0.15% 往返成本。概率误差使用 Brier 分数，越低越好。</p>}
    </section>
    {coverage && !actual && g.matched && <section className={panel} aria-label="因子增益">
      <h2 className="font-medium">加入情报后，方向命中率变了多少</h2>
      <p className={note}>对照组使用相同的三种提升树和训练日期，仅输入原有 30 项特征，命中率为 {pct(g.matched.accuracy)}。下表每次更换一组输入，差值单位为百分点。</p>
      <table className={table}>
        <thead><tr><th>新增输入</th><th>命中差</th><th>95% 配对区间</th></tr></thead>
        <tbody>{g.matched.intervals.map((v,i) => <tr key={i}>
          <td>{labels[i]}</td><td>{points(g.models[i].accuracy! - g.matched!.accuracy)}</td>
          <td>{v ? points(v.low) + " 至 " + points(v.high) : "样本不足"}</td>
        </tr>)}</tbody>
      </table>
      <p className={note}>区间包含零时，尚无法确认该组输入带来稳定变化。多组比较未校正。</p>
    </section>}
    {coverage && <section className={panel} aria-label="情报数据覆盖">
      <h2 className="font-medium">本轮情报覆盖</h2>
      <div className="grid gap-3 sm:grid-cols-3">{coverage.byKind.map(c =>
        <div key={c.kind} className="border-l-2 border-border-strong pl-3">
          <p className={note}>{{policy:"政策发布",news:"财经新闻",ann:"公司公告"}[c.kind]}</p>
          <p className="my-1 text-lg tabular">{c.n.toLocaleString("zh-CN")} 条</p>
          <p className={note}>最近发布 {c.latest} · {c.dates} 个发布日</p>
          <p className={note}>历史补采 {c.n-c.observed} · 实时采集 {c.observed}</p>
        </div>)}</div>
      <p className={note}>近 7 个自然日匹配宏观政策 {coverage.market.count} 条、财经新闻 {coverage.news.count} 条。政策来自中国政府网、央行与证监会，新闻来自东方财富板块聚焦、晨会纪要，公告按证券代码匹配。</p>
      <p className={note}>标题按关键词标记情绪，影响随时间衰减。只用发布次日起可用的信息，增量采集还须在当日北京时间 17:15 前首次看到。历史补采无法验证当时实际可见性，归档可能缺漏。</p>
      {coverage.warnings.map((w,i)=><p key={i} className="text-xs text-warn">{w}</p>)}
    </section>}
    <details className={panel}>
      <summary className="cursor-pointer text-sm">训练记录与权重规则 · {race.folds.length} 轮</summary>
      <div className={cn(note, "mt-3 grid gap-2")}>
        <p>最新训练使用 {training.dates} 个已到期预测日的 {training.n.toLocaleString("zh-CN")} 条样本，结果截至 {training.through}。权重回放包含 {race.feedback} 条首发核对结果。</p>
        <p>{coverage ? "各组均在原有特征上增加情报。分别训练 XGBoost、LightGBM、CatBoost，等权平均后参与组间竞争。原竞赛组合作为对照。" : "三种提升树使用 30 项行情、成交量、行业和市场特征。原动态组合作为对照。"}预热 120 个已结算预测日，历史每 20 期重新训练，最新一期单独重训。</p>
        <p>从等权起步，按最近最多 60 期每天的平均概率误差分配权重。满 40 期后，落后最优值超过 0.003 的模型暂停投票。全部模型持续训练和核对，达标后恢复。</p>
        <p>上涨概率达到 50% 记为预测上涨，平盘计入非涨。对同日配对结果按连续 20 期区块重采样 2,000 次。股票池固定，存在幸存者偏差，重叠周期和多次比较会影响历史结论。</p>
        <div className="grid grid-cols-2 gap-2 border-t border-border pt-3 tabular sm:grid-cols-3">
          {race.folds.map(f => <div key={f.from}><p className="text-fg">{f.from}</p>训练 {f.n.toLocaleString("zh-CN")} 条</div>)}
        </div>
      </div>
    </details>
  </>;
}

export function StockBoost({ stock, actual }: { stock: Stock; actual: boolean }) {
  const detail = "detail" in stock ? stock.detail : null;
  const labels = detail ? intelNames : boostNames;
  return <section aria-label={detail ? "个股情报" : "个股机器学习"} className="grid gap-3 border-t border-border pt-4">
    <div className={row}>
      <h3 className="font-medium">{detail ? "个股情报" : "机器学习竞赛"} · {stock.h} 日</h3>
      <Link className="inline-flex min-h-11 items-center text-sm text-steel hover:underline" to="/contest"
        search={{ view: detail ? "intel" : "boost", h: stock.h }}>全市场对比 →</Link>
    </div>
    {detail && <div className="grid gap-2 rounded-md bg-surface-2 p-3">
      <div className={row}><p className="text-sm">{detail.industry} · 近 7 日</p>
        <span className={note}>行业热度 {detail.heat == null ? "暂无" : detail.heat > .1 ? "升温" : detail.heat < -.1 ? "降温" : "平稳"}</span></div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[detail.policy,detail.sector,detail.direct,detail.ann].map((item,i)=><div key={i}>
          <p className={note}>{["行业政策","行业新闻","个股新闻","公司公告"][i]}</p>
          <p className="mt-1 text-sm">{item.count} 条 · {item.tone == null ? "未匹配" : item.tone > .05 ? "偏正面" : item.tone < -.05 ? "偏负面" : "中性"}</p>
        </div>)}
      </div>
      <p className={note}>热度比较近 7 日与此前 21 日的日均报道量。情绪仅按标题归类，模型自行学习与涨跌的关系。</p>
    </div>}
    <table className={table}>
      <thead><tr><th>模型</th><th>上涨概率</th><th>{actual ? "留存命中" : "方向命中"}</th><th>竞赛占比</th></tr></thead>
      <tbody>{[5, 2, 3, 4, 0, 1, 6].map(i => <tr key={i} className={i === 5 ? "bg-surface-2 font-medium" : ""}>
        <td>{labels[i]}</td><td>{pct(stock.probs[i])}</td>
        <td>{pct(hitRate(actual ? stock.live : stock, i))}</td>
        <td><Weight weight={stock.weights[i]} /></td>
      </tr>)}</tbody>
    </table>
    <p className={note}>预测区间 {stock.date} 至 {stock.ref} · {actual ? "首发已核对 " + (stock.live?.n ?? 0) : "历史验证 " + stock.n} 期。{labels[5]}独立于上方个股组合。</p>
  </section>;
}
