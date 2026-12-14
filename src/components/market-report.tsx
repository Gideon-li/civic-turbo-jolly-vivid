import { useState } from "react";
import { Button } from "@/components/ui/button";
import audit from "@/lib/research/market-study-20261211.json";

const names = ["现用模型", "仅校准", "分市场环境", "加量价情绪", "加行业轮动"];
const card = "grid min-w-0 content-start gap-3 rounded-lg border border-border bg-surface p-4 sm:p-5";
const note = "text-xs leading-relaxed text-muted";
const count = (n: number) => n.toLocaleString("zh-CN");
const pct = (n: number | null, digits = 2) => n == null ? "—" : (100 * n).toFixed(digits) + "%";
const ratio = (n: number, total: number) => total ? pct(n / total) : "—";
type Window = "all" | "recent";
type Sample = (typeof audit.horizons)[number]["all"];

function ModelTable({ sample }: { sample: Sample }) {
  const [current, , , , candidate] = sample.models;
  const difference = (candidate.accuracy - current.accuracy) * 100;
  const exceeds = [current, candidate].map(model => model.accuracy > sample.nonUp);
  const comparison = exceeds.every(Boolean) ? "现用模型与完整候选都超过了这一基准。"
    : !exceeds.some(Boolean) ? "现用模型与完整候选均未超过这一基准。"
    : exceeds[0] ? "现用模型超过了这一基准，完整候选未超过。" : "完整候选超过了这一基准，现用模型未超过。";
  return (
    <article className={card}>
      <h3 className="font-medium">逐步加入市场因素</h3>
      <p className="text-sm leading-relaxed">
        完整候选的方向准确率比现用模型{difference >= 0 ? "高" : "低"} {Math.abs(difference).toFixed(2)} 个百分点。
        始终预测非上涨的准确率为 <strong className="font-medium tabular">{pct(sample.nonUp)}</strong>。{comparison}
      </p>
      <table className="w-full text-right text-xs tabular sm:text-sm" aria-label="市场因素模型对照">
        <thead className="text-muted">
          <tr>
            {["模型", "方向准确率", "看涨命中率", "Brier"].map(label =>
              <th key={label} scope="col" className="pb-2 font-normal first:text-left">{label}</th>)}
          </tr>
        </thead>
        <tbody>
          {sample.models.map((m, i) => (
            <tr className="border-t border-border" key={names[i]}>
              <th scope="row" className="text-left font-normal">
                {names[i]}{i === 4 && <span className="block text-xs text-steel">完整候选</span>}
              </th>
              <td>{pct(m.accuracy)}</td>
              <td className="py-2">
                {pct(m.precision)}<span className="block text-xs text-muted">看涨 {count(m.bullish)} 次</span>
              </td>
              <td>{m.brier.toFixed(5)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={note}>
        同一批样本按时间顺序验证。预测概率达到 50% 计为看涨，持平计入非上涨。Brier 衡量概率误差，越低越好。
      </p>
    </article>
  );
}

function Screening({ sample }: { sample: Sample }) {
  const filters = [
    { name: "现用模型 ≥ 55%", hits: sample.nearHits, n: sample.near, days: sample.nearDates },
    { name: "再要求完整候选 ≥ 50%", hits: sample.hits, n: sample.count, days: sample.signalDates },
  ];
  return (
    <article className={card}>
      <h3 className="font-medium">看涨信号筛选</h3>
      <p className="text-sm">加入第二个条件后，少选 {count(sample.near - sample.count)} 条信号。</p>
      {filters.map(({ name, hits, n, days }) => (
        <div key={name} className="grid gap-2 border-t border-border pt-3">
          <h4 className="text-sm font-medium">{name}</h4>
          <dl className="grid grid-cols-2 gap-3 tabular">
            <div>
              <dt className={note}>看涨命中率</dt>
              <dd className="text-xl font-medium">{ratio(hits, n)}</dd>
              <dd className={note}>{count(hits)} / {count(n)} 次收涨</dd>
            </div>
            <div>
              <dt className={note}>样本覆盖率</dt>
              <dd className="text-xl font-medium">{ratio(n, sample.n)}</dd>
              <dd className={note}>{days} 个信号起始日</dd>
            </div>
          </dl>
        </div>
      ))}
      <p className={note}>
        命中率按预测日收盘到目标日收盘的涨跌计算。覆盖率为入选条数占全部样本的比例。同一天的多只股票可能一起涨跌。
      </p>
    </article>
  );
}

function Trades({ sample, h }: { sample: Sample; h: number }) {
  const { all, selected, costBps } = sample.trades;
  return (
    <article className={card}>
      <h3 className="font-medium">模拟交易 · 每笔独立计算</h3>
      <div className="grid gap-4 md:grid-cols-2">
        {([["全部样本逐笔买入", all], ["通过两个条件后买入", selected]] as const).map(([name, s]) => (
          <div className="grid gap-3 rounded-md border border-border bg-bg-elevated p-3 sm:p-4" key={name}>
            <h4 className="text-sm">{name}</h4>
            <dl className="grid grid-cols-3 gap-1 tabular">
              {([["平均毛收益", pct(s.gross, 3)], ["平均净收益", pct(s.net, 3)], ["扣费后胜率", pct(s.winRate)]] as const).map(([label, value]) => (
                <div key={label}>
                  <dt className={note}>{label}</dt>
                  <dd className="mt-1 text-sm font-medium sm:text-lg">{value}</dd>
                </div>
              ))}
            </dl>
            <p className={note}>
              已完成 {count(s.trades)} 笔，盈利 {count(s.wins)} 笔，延期退出 {s.delayed} 笔。
              另有 {s.skipped} 笔未买入，{s.pending - s.blocked} 笔历史不足，{s.blocked} 笔因疑似跌停尚未退出。
            </p>
          </div>
        ))}
      </div>
      <p className={note}>
        预测后下一个交易日开盘买入，买入后的第 {h} 个交易日收盘卖出。往返费用与滑点合计按买入金额的 {costBps} 个基点（{pct(costBps / 10000)}）扣除。
        前复权价格近似判断涨跌停，疑似开盘涨停跳过买入，疑似收盘跌停顺延卖出。均值仅统计已完成交易，允许持有期重叠，未模拟仓位与资金占用。
      </p>
    </article>
  );
}

export function MarketReport({ h }: { h: 1 | 3 | 5 }) {
  const [window, setWindow] = useState<Window>("all");
  const period = audit.horizons.find(p => p.h === h);
  if (!period) return null;
  const sample: Sample = period[window];
  const from = window === "all" ? period.from : period.cutoff;

  return (
    <section className="grid min-w-0 gap-4" aria-label="市场模型历史实验">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-1">
          <h2 className="text-lg font-medium">{h} 日预测 · 历史实验</h2>
          <p className="text-sm text-muted">候选模型仅作对照，正式预测和排名仍使用现用模型。</p>
        </div>
        <div role="group" aria-label="历史实验窗口" className="flex gap-1 rounded-md bg-surface p-1">
          {(["all", "recent"] as const).map(key => (
            <Button key={key} type="button" variant={key === window ? "default" : "ghost"}
              aria-pressed={key === window} onClick={() => setWindow(key)}>
              {key === "all" ? "全部样本" : "后半段"}
            </Button>
          ))}
        </div>
      </div>
      <p className={note} aria-live="polite">
        {audit.stocks} 只沪深股票 · {count(sample.n)} 条样本 · {sample.dates} 个预测起始日
        （{from} 至 {sample.lastOrigin}） · 行情截至 {audit.asOf}。
        各周期将不同的预测起始日按时间排序，后半段从 {period.cutoff} 开始。在线模型逐日更新，只学习当时已到期的结果，后半段延续之前的训练。
        同日个股和同行业样本可能高度相关，样本条数不能当作独立验证次数。固定研究名单也可能带来选股偏差。
      </p>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <ModelTable sample={sample} />
        <Screening sample={sample} />
      </div>
      <Trades sample={sample} h={h} />
    </section>
  );
}
