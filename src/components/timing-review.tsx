import type { TimingReport } from "@/lib/research/timing-report";

const panel = "grid min-w-0 content-start gap-3 rounded-lg border border-border bg-surface p-4 text-fg sm:p-5";
const note = "text-xs leading-relaxed text-muted";
const table = "w-full text-right text-xs tabular sm:text-sm";
const count = (value: number) => value.toLocaleString("zh-CN");
const pct = (value: number | null, digits = 2) => value == null ? "—" : (value * 100).toFixed(digits) + "%";

function change(before: number, after: number) {
  if (after === before) return "不变";
  const points = Math.abs(after - before) * 100;
  return (after > before ? "提高 " : "降低 ") + (points < 0.01 ? "不足 0.01" : points.toFixed(2)) + " 个百分点";
}

function stages({ baseline, market, sector, rejected }: TimingReport) {
  return [
    ["原始看涨", baseline],
    ["通过市场", market],
    ["最终入选", sector],
    ["被排除", rejected],
  ] as const;
}

function Columns({ labels }: { labels: string[] }) {
  return (
    <thead className="text-muted">
      <tr>{labels.map(label =>
        <th key={label} scope="col" className="pb-2 font-normal first:text-left">{label}</th>)}</tr>
    </thead>
  );
}

function HitRates({ report }: { report: TimingReport }) {
  const { sector, baseline, interval } = report;
  return (
    <article className={panel}>
      <h3 className="font-medium">看涨命中率与覆盖率</h3>
      <p className="text-sm leading-relaxed">
        {baseline.precision == null ? "当前样本没有原始看涨信号。"
          : sector.precision == null ? "没有信号同时通过市场和行业筛选。"
          : <>筛选后保留 {pct(sector.count / baseline.count)} 的原始看涨信号，命中率{change(baseline.precision, sector.precision)}。</>}
      </p>
      <table className={table} aria-label="各阶段看涨命中率与覆盖率">
        <Columns labels={["信号", "命中率", "覆盖率", "天数"]} />
        <tbody>
          {stages(report).map(([name, s]) =>
            <tr key={name} className="border-t border-border">
              <th scope="row" className="py-3 text-left font-normal">{name}</th>
              <td className="py-2">
                <span className="font-medium">{pct(s.precision)}</span>
                <span className="block text-xs text-muted">{count(s.hits)} / {count(s.count)}</span>
              </td>
              <td className="w-1/4 pl-3">
                {pct(s.coverage)}
                <div aria-hidden="true" className="mt-1.5 h-1 overflow-hidden rounded-full bg-border">
                  <div className="h-full rounded-full bg-steel" style={{ width: pct(s.coverage ?? 0) }} />
                </div>
              </td>
              <td>{count(s.days)}</td>
            </tr>)}
        </tbody>
      </table>
      <p className={note}>
        原始上涨概率 ≥ 50% 算看涨。先筛市场，再筛行业。被排除的信号包括任一步未通过的原始看涨信号。
        命中率下方为实际收涨次数 / 信号次数，覆盖率按全部到期预测计算。
      </p>
      <div className="grid gap-1 border-t border-border pt-3">
        <h4 className="text-sm font-medium">命中率变化的 95% 估计区间</h4>
        {interval ? <>
          <p className="text-sm tabular">
            {(100 * interval.low).toFixed(2)} 至 {(100 * interval.high).toFixed(2)} 个百分点
          </p>
          <p className={note}>
            {interval.low <= 0 && interval.high >= 0 && "区间包含零，无法确认筛选能稳定改善命中率。"}
            按最终入选减原始看涨计算。保留同日全部股票，按连续 20 个预测日循环分块，配对重采样 2,000 次。
          </p>
        </> : <p className={note}>可比较的预测日或看涨信号天数不足，暂不估计区间。</p>}
      </div>
    </article>
  );
}

function TradeCosts({ report }: { report: TimingReport }) {
  const { baseline, sector, breakdown } = report;
  return (
    <article className={panel}>
      <h3 className="font-medium">扣费后每笔平均净收益</h3>
      <p className="text-sm leading-relaxed">
        {sector.net15 == null || baseline.net15 == null ? "最终入选组暂无已完成交易，无法比较净收益。"
          : <>按 0.15% 的往返成本计算，筛选后每笔平均净收益{change(baseline.net15, sector.net15)}。
            {sector.net15 < 0 && "入选组平均净收益为负。"}</>}
      </p>
      <table className={table} aria-label="各阶段扣费后收益和胜率">
        <Columns labels={["信号", "成本 0.15%", "成本 0.30%", "胜率"]} />
        <tbody>
          {stages(report).map(([name, s]) =>
            <tr key={name} className="border-t border-border">
              <th scope="row" className="py-2 text-left font-normal">
                {name}<span className="block text-xs text-muted">{count(s.trades)} 笔</span>
              </th>
              <td className="font-medium">{pct(s.net15, 3)}</td>
              <td>{pct(s.net30, 3)}</td>
              <td>{pct(s.winRate)}</td>
            </tr>)}
        </tbody>
      </table>
      <p className={note}>
        仅统计已完成交易。胜率与季度数据按往返成本 0.15% 计算。各笔交易等权，持有期可能重叠，未模拟资金占用。
      </p>
      <details className="border-t border-border">
        <summary className="min-h-11 cursor-pointer py-3 text-sm text-steel">季度表现与交易口径</summary>
        <div className="grid gap-3">
          {!!breakdown.length && <>
            <p className={note}>按信号日期归入季度，含不完整季度。表中比较每笔平均净收益，成交笔数仅统计最终入选组。</p>
            <table className={table} aria-label="季度平均净收益">
              <Columns labels={["季度", "原始看涨", "最终入选", "入选成交"]} />
              <tbody>
                {[...breakdown].reverse().map(q =>
                  <tr key={q.quarter} className="border-t border-border">
                    <th scope="row" className="py-2 text-left font-normal">{q.quarter}</th>
                    <td>{pct(q.baseline, 3)}</td><td>{pct(q.sector, 3)}</td><td>{count(q.trades)} 笔</td>
                  </tr>)}
              </tbody>
            </table>
          </>}
          <table className={table} aria-label="各阶段盈利季度与未成交情况">
            <Columns labels={["信号", "盈利季度", "跳过买入", "待结算"]} />
            <tbody>
              {stages(report).map(([name, s]) =>
                <tr key={name} className="border-t border-border">
                  <th scope="row" className="py-2 text-left font-normal">{name}</th>
                  <td>{s.quarters ? s.positiveQuarters + " / " + s.quarters : "—"}</td>
                  <td>{count(s.skipped)}</td><td>{count(s.pending)}</td>
                </tr>)}
            </tbody>
          </table>
          <p className={note}>
            盈利季度下的分母为有已完成交易的季度数。预测后下一有效交易日开盘买入，从买入日再往后推所选周期，按收盘价卖出。
            以前复权价格近似判断涨跌停，疑似开盘涨停跳过买入，疑似收盘跌停顺延卖出。行情不足或尚未卖出记为待结算。
          </p>
        </div>
      </details>
    </article>
  );
}

function Exclusions({ report }: { report:TimingReport }) {
  return <section className={panel} aria-label="排除原因复盘">
    <h3 className="font-medium">哪些看涨信号被排除了</h3>
    <p className={note}>共排除 {count(report.rejected.count)} 条，其中 {count(report.rejected.hits)} 条后来收涨。
      同一条信号可能同时触发多项市场条件，各行不可相加。行业和资金只统计上一步通过的信号。</p>
    <table className={table} aria-label="各项排除条件下的实际表现">
      <Columns labels={["排除原因","预测日","收涨 / 信号","上涨率","净收益"]}/>
      <tbody>{report.exclusions.map(r=><tr key={r.reason} className="border-t border-border">
        <th scope="row" className="w-[30%] py-3 pr-1 text-left font-normal">{r.reason}</th>
        <td>{count(r.days)}</td><td>{count(r.hits)} / {count(r.count)}</td>
        <td>{pct(r.precision,1)}</td><td>{pct(r.net15,2)}<span className="block text-xs text-muted">{count(r.trades)} 笔</span></td>
      </tr>)}</tbody>
    </table>
    <p className={note}>净收益假设这些信号仍按相同规则成交，单笔往返成本 0.15%。各组涉及的行业和交易日期不同，不能单凭一行判断某项条件的独立作用。尤其要注意只出现过一两天的情况。</p>
  </section>;
}

export function TimingReview({ report }: { report: TimingReport }) {
  if (!report.n) return <p role="status" className={note}>当前范围暂无可核对的到期预测。</p>;
  return (
    <div className="grid min-w-0 gap-3">
      <p className={note} aria-live="polite">
        {report.from} 至 {report.until} · {count(report.dates)} 个预测日 · {count(report.n)} 条到期预测 · 实际上涨率 {pct(report.baseRate)}。横线表示暂无可计算的结果。
      </p>
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
        <HitRates report={report} />
        <TradeCosts report={report} />
      </div>
      <Exclusions report={report}/>
    </div>
  );
}
