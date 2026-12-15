import type { Bin, CalibrationReport, Screen } from "@/lib/research/calibration-report";

const panel = "grid min-w-0 content-start gap-3 rounded-lg border border-border bg-surface p-4 text-fg sm:p-5";
const note = "text-xs leading-relaxed text-muted";
const table = "w-full text-right text-xs tabular sm:text-sm";
const count = (n: number) => n.toLocaleString("zh-CN");
const pct = (n: number | null, digits = 2) => n == null ? "—" : (100 * n).toFixed(digits) + "%";
const costColumns = ["原始 ≥ 55%", "校准筛选"] as const;

function change(before: number, after: number) {
  if (before === after) return "不变";
  const points = Number(((after - before) * 100).toFixed(2));
  if (points === 0) return "变化不足 0.01 个百分点";
  return (points > 0 ? "提高 " : "降低 ") + Math.abs(points).toFixed(2) + " 个百分点";
}

function Comparison({ label, columns, rows }: {
  label: string;
  columns: readonly [string, string];
  rows: [string, string, string][];
}) {
  return (
    <table className={table} aria-label={label}>
      <thead className="text-muted">
        <tr>
          <th scope="col" className="pb-2 text-left font-normal">{label}</th>
          {columns.map(name => <th scope="col" key={name} className="w-1/3 pb-2 font-normal">{name}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, before, after]) => (
          <tr key={name} className="border-t border-border">
            <th scope="row" className="py-2 text-left font-normal">{name}</th>
            <td className="text-steel">{before}</td>
            <td className="font-medium">{after}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ProbabilityBands({ bins }: { bins: Bin[] }) {
  return (
    <div className="grid gap-2 border-t border-border pt-4">
      <h4 className="text-sm font-medium">按原始概率分组</h4>
      <table className={table} aria-label="同组平均预测概率与实际上涨率">
        <thead className="text-muted">
          <tr>
            {["区间", "样本", "原始", "校准后", "实际上涨"].map(name =>
              <th key={name} scope="col" className="pb-2 font-normal first:text-left">{name}</th>)}
          </tr>
        </thead>
        <tbody>
          {bins.map(({ lower, upper, n, raw, calibrated, actual }) => (
            <tr key={lower} className="border-t border-border">
              <th scope="row" className="py-2 text-left font-normal">
                {lower === 0 ? "< " + pct(upper, 0) : upper === 1 ? "≥ " + pct(lower, 0) : Math.round(lower * 100) + "–" + pct(upper, 0)}
              </th>
              <td className="text-muted">{count(n)}</td>
              <td>{pct(raw)}</td>
              <td>{pct(calibrated)}</td>
              <td className="font-medium">{pct(actual)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={note}>区间含下限，不含上限。每行用同一批样本比较两次预测的均值与实际上涨比例。</p>
    </div>
  );
}

function ModelReview({ report }: { report: CalibrationReport }) {
  const { raw, calibrated, baseRate, bins, precisionDelta } = report;
  return (
    <article className={panel}>
      <h3 className="font-medium">看涨命中率与覆盖率</h3>
      <p className="text-sm leading-relaxed">
        {raw.precision == null || calibrated.precision == null
          ? "至少一组没有看涨信号，无法比较命中率。"
          : "校准后看涨命中率" + change(raw.precision, calibrated.precision) + "。"}
        样本实际上涨率为 {pct(baseRate)}，始终预测非上涨的方向准确率为 {pct(baseRate == null ? null : 1 - baseRate)}。
      </p>
      <p className={note}>
        {precisionDelta ? <>看涨命中率变化的 95% 估计区间为 {(100*precisionDelta.low).toFixed(2)} 至 {(100*precisionDelta.high).toFixed(2)} 个百分点。
          {precisionDelta.low <= 0 && precisionDelta.high >= 0 && "区间包含 0，无法确认有稳定改善。"}
        </> : "有效预测日或看涨日较少，暂不展示变化区间。"}
      </p>
      <Comparison label="预测指标" columns={["原始", "校准后"]} rows={[
        ["看涨命中率", pct(raw.precision), pct(calibrated.precision)],
        ["看涨覆盖率", pct(raw.coverage), pct(calibrated.coverage)],
        ["看涨次数", count(raw.bullish), count(calibrated.bullish)],
        ["方向准确率", pct(raw.accuracy), pct(calibrated.accuracy)],
        ["平均上涨概率", pct(raw.mean), pct(calibrated.mean)],
        ["Brier 分数", raw.brier?.toFixed(5) ?? "—", calibrated.brier?.toFixed(5) ?? "—"],
        ["校准误差 ECE", pct(raw.ece, 3), pct(calibrated.ece, 3)],
      ]} />
      <p className={note}>
        概率 ≥ 50% 算看涨，到期收盘价高于预测日收盘价算上涨。Brier 衡量概率均方误差，ECE 按各自概率每 5 个百分点分组，加权平均组内预测与实际比例的绝对差。两项均越低越好。
      </p>
      <ProbabilityBands bins={bins} />
    </article>
  );
}

const positive = (s: Screen) => s.quarters ? s.positiveQuarters + " / " + s.quarters : "—";

function QuarterReview({ raw55, picks }: Pick<CalibrationReport, "raw55" | "picks">) {
  const raw = new Map(raw55.breakdown.map(row => [row.quarter, row]));
  const selected = new Map(picks.breakdown.map(row => [row.quarter, row]));
  const quarters = [...new Set([...raw.keys(), ...selected.keys()])].sort().reverse();
  function result(row?: Screen["breakdown"][number]) {
    return row ? pct(row.net15, 3) + " · " + count(row.trades) + "\u00a0笔" : "—";
  }
  return (
    <details className="border-t border-border">
      <summary className="cursor-pointer py-3 text-sm text-steel">季度表现与交易口径</summary>
      <div className="grid gap-3">
        <p className={note}>
          按信号日期归入季度，含不完整季度。表中列出往返成本 0.15% 时每笔平均净收益和已完成笔数。仅有已完成交易的季度计入盈利季度占比。
        </p>
        {quarters.length > 0 && (
          <Comparison label="信号季度" columns={costColumns}
            rows={quarters.map(q => [q, result(raw.get(q)), result(selected.get(q))])} />
        )}
        <Comparison label="未完成信号" columns={costColumns} rows={[
          ["跳过买入", count(raw55.skipped), count(picks.skipped)],
          ["待结算", count(raw55.pending), count(picks.pending)],
        ]} />
        <p className={note}>
          预测后下个交易日开盘买入，从买入日往后推所选周期，在对应交易日收盘卖出。按前复权价格近似判断涨跌停，疑似开盘涨停跳过，疑似收盘跌停顺延。行情不足或仍未卖出的信号待结算。
        </p>
      </div>
    </details>
  );
}

function ScreeningReview({ raw55, picks }: Pick<CalibrationReport, "raw55" | "picks">) {
  return (
    <article className={panel}>
      <h3 className="font-medium">筛选信号与交易成本</h3>
      <p className="text-sm leading-relaxed">
        {picks.precision == null ? "当前范围没有信号通过校准筛选。"
          : raw55.precision == null ? "原始概率达到 55% 的信号为零，无法比较命中率。"
          : "与原始概率 ≥ 55% 的信号相比，校准筛选的看涨命中率" + change(raw55.precision, picks.precision) + "。"}
        校准筛选覆盖全部样本的 {pct(picks.coverage)}。
      </p>
      <Comparison label="信号表现" columns={costColumns} rows={[
        ["看涨命中率", pct(raw55.precision), pct(picks.precision)],
        ["样本覆盖率", pct(raw55.coverage), pct(picks.coverage)],
        ["入选次数", count(raw55.count), count(picks.count)],
        ["收涨次数", count(raw55.hits), count(picks.hits)],
        ["信号天数", count(raw55.days), count(picks.days)],
      ]} />
      <h4 className="border-t border-border pt-4 text-sm font-medium">扣费后每笔平均净收益</h4>
      <Comparison label="模拟交易" columns={costColumns} rows={[
        ["成本 0.15%", pct(raw55.net15, 3), pct(picks.net15, 3)],
        ["成本 0.30%", pct(raw55.net30, 3), pct(picks.net30, 3)],
        ["完成笔数", count(raw55.trades), count(picks.trades)],
        ["扣费后胜率", pct(raw55.winRate), pct(picks.winRate)],
        ["盈利季度占比", positive(raw55), positive(picks)],
      ]} />
      <p className={note}>
        成本含往返费用和滑点，胜率和盈利季度按 0.15% 计算。各笔交易独立等权，持有期可能重叠，未模拟资金占用。仅统计已完成交易。
      </p>
      <QuarterReview raw55={raw55} picks={picks} />
    </article>
  );
}

export function CalibrationReview({ report }: { report: CalibrationReport }) {
  if (!report.n) return <p className={note} role="status">当前范围还没有可核对的到期预测。</p>;
  return (
    <div className="grid min-w-0 gap-3">
      <p className={note} aria-live="polite">
        {report.from} 至 {report.until} · {count(report.dates)} 个预测日 · {count(report.n)} 条到期预测。横线表示暂无可计算的结果。
      </p>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2 lg:items-start">
        <ModelReview report={report} />
        <ScreeningReview raw55={report.raw55} picks={report.picks} />
      </div>
    </div>
  );
}
