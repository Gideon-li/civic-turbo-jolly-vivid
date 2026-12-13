import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertCircle, ArrowRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fetchForecast } from "@/lib/research/forecast-api";
import type { HorizonForecast } from "@/lib/research/forecast";
import { INDICES } from "@/lib/research/universe";
import { scorePredictions } from "@/lib/research/forecast-log";
import { cn, fmtPx } from "@/lib/utils";

function percent(value: number | null, signed = false) {
  if (value === null || !Number.isFinite(value)) return "—";
  const rounded = Number((value * 100).toFixed(signed ? 2 : 1));
  return `${signed && rounded > 0 ? "+" : ""}${rounded.toFixed(signed ? 2 : 1)}%`;
}

function timestamp(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
    : value;
}

export function ForecastPanel({ symbol }: { symbol: string }) {
  const [horizon, setHorizon] = useState<1 | 3 | 5>(1);
  const query = useQuery({
    queryKey: ["short-term-forecast", symbol],
    queryFn: async () => {
      const result = await fetchForecast({ data: { symbol } });
      if (!result.ok) throw new Error(result.error);
      return result;
    },
    staleTime: 5 * 60_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });
  const result = query.data;
  const report = result?.report;
  const selected = report?.horizons.find((item) => item.horizon === horizon);
  const original = result?.comparison.find((item) => item.horizon === horizon);
  const experimental = result?.experimental?.find((item) => item.horizon === horizon);
  const benchmark = INDICES.find((item) => item.symbol === result?.marketSymbol);
  const warnings = [...new Set([...(result?.warnings ?? []), ...(report?.warnings ?? [])])];

  return (
    <section aria-labelledby={`forecast-heading-${symbol}`} className="min-w-0 rounded-lg border border-border bg-bg-elevated p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h2 id={`forecast-heading-${symbol}`} className="text-lg font-medium">短期交易预测</h2>
          <p className="text-sm text-muted">从最近一个完整交易日收盘出发，分别估计未来 1、3、5 个交易日。</p>
        </div>
        <Button variant="outline" size="lg" onClick={() => void query.refetch()} disabled={query.isFetching}>
          <RefreshCw className={cn("size-4", query.isFetching && "motion-safe:animate-spin")} />
          {query.isFetching ? "计算中" : "重新计算"}
        </Button>
      </div>

      {query.isPending && (
        <div role="status" className="mt-5 grid min-h-48 place-content-center gap-2 rounded-md border border-border bg-surface p-5 text-center">
          <p className="text-sm text-fg">正在获取历史行情并进行时间顺序验证</p>
          <p className="text-xs text-muted">每个历史预测只使用当时已经完成的数据。首次计算可能需要片刻。</p>
        </div>
      )}

      {query.isError && (
        <div role="alert" className="mt-4 flex items-start gap-3 rounded-md border border-border bg-surface p-4">
          <AlertCircle className="mt-0.5 size-5 shrink-0 text-warn" />
          <div className="min-w-0 space-y-1 text-sm">
            <p className="font-medium">{result ? "本次刷新未完成，以下为上次结果" : "暂时无法生成预测"}</p>
            <p className="break-words text-muted">{query.error instanceof Error ? query.error.message : "行情服务未返回可用数据"}</p>
            <p className="text-muted">可以重新计算。数据不可用时，不生成替代预测或虚构准确率。</p>
          </div>
        </div>
      )}

      {result && report && (
        <div className="mt-4 grid gap-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
            <Badge tone={result.stale ? "warn" : "steel"}>{result.stale ? "历史数据较旧" : "真实历史日 K"}</Badge>
            <span>数据截至 {report.asOf ?? result.asOf ?? "未知"}</span>
            <span>有效交易日 {report.observations}</span>
            <span>模型 {report.version}</span>
          </div>

          {warnings.length > 0 && (
            <div className="rounded-md border border-border bg-surface p-3 text-sm text-muted">
              {warnings.map((warning) => <p key={warning} className="leading-relaxed">{warning}</p>)}
            </div>
          )}

          <div className="grid gap-3 lg:grid-cols-3" aria-label="预测周期">
            {report.horizons.map((item) => (
              <HorizonCard key={item.horizon} item={item} selected={horizon === item.horizon} onSelect={() => setHorizon(item.horizon)} />
            ))}
          </div>

          {selected && original && <section className="grid gap-3 rounded-md border border-border bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-medium">同日模型对照 · {horizon} 日</h3>
              <Link to="/forecast-review" className="inline-flex min-h-10 items-center gap-1 text-sm text-steel hover:underline">{result.archived ? "本机已存首次预测 · 查看复盘" : "查看复盘与历史对照"} <ArrowRight className="size-3" /></Link>
            </div>
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="text-muted"><tr>{["模型", "上涨概率", "历史准确率", "概率误差"].map((label) => <th key={label} className="pb-2 font-normal">{label}</th>)}</tr></thead>
              <tbody className="tabular">{[
                { name: "当前", upProbability: selected.upProbability, accuracy: selected.metrics.directionAccuracy, brier: selected.metrics.brierScore },
                { name: "原版", ...original },
                ...(experimental ? [{ name: "公告实验", ...experimental }] : []),
              ].map((m) => <tr key={m.name} className="border-t border-border"><td className="py-2">{m.name}</td><td>{percent(m.upProbability)}</td><td>{percent(m.accuracy)}</td><td>{m.brier?.toFixed(4) ?? "—"}</td></tr>)}</tbody>
            </table>
            <p className="text-xs leading-relaxed text-muted">当前方向模型占比 {percent(selected.directionMix ?? 0)}，其余沿用原版。{benchmark ? "基准为" + benchmark.name + "，按相同日期比较强弱。" : "本次仅用个股量价。"}历史准确率按相同的 {selected.metrics.sampleCount} 次验证计算，概率误差越低越好。</p>
            {experimental ? <details className="text-xs leading-relaxed text-muted">
              <summary className="cursor-pointer py-1 text-steel">公告实验 · 自 {result.eventStart} 起有 {result.eventCount} 条可用记录，本期窗口 {result.observed.length} 条</summary>
              <p>按披露次日起 3 个自然日计入事件。公告覆盖部分历史，仅做对照，未参与默认排名。</p>
              {result.observed.map((event, i) => <p className="pt-2" key={i}>{event.date} 起可用 · {event.title}</p>)}
            </details> : <p className="text-xs text-muted">{symbol.startsWith("hk") ? "港股暂未接入公告和基准指数。" : "暂无可核验的公告，未运行公告实验。"}</p>}
          </section>}
          {selected && <ValidationDetails item={selected} />}

          <div className="grid gap-2 border-t border-border pt-3 text-xs leading-relaxed text-muted">
            <p>上涨概率是当前模型估计；方向准确率是历史样本外统计，两者不能互换。区间覆盖率衡量历史实际收益落入区间的比例，未来覆盖率不保证达到 80%。1 周按 5 个交易日计算，节假日和停牌顺延。</p>
            <p className="break-words">来源：{result.source} · 获取时间：{timestamp(result.fetchedAt)}（北京时间）。预测基于收盘价收益，未计手续费、滑点和盘中交易执行限制。</p>
            <Link to="/method" className="inline-flex min-h-11 w-fit items-center gap-1 text-steel hover:underline">查看模型与验证方法 <ArrowRight className="size-3" /></Link>
          </div>
        </div>
      )}
    </section>
  );
}

function HorizonCard({ item, selected, onSelect }: { item: HorizonForecast; selected: boolean; onSelect: () => void }) {
  const metrics = item.metrics;
  const ready = item.status === "ready";
  return (
    <Button variant="outline" onClick={onSelect} aria-pressed={selected} className={cn("block h-auto min-w-0 whitespace-normal rounded-md p-4 text-left font-normal", selected ? "border-steel bg-surface-2" : "bg-surface")}>
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{item.label}</span>
        <Badge tone={ready ? "neutral" : "warn"}>{ready ? metrics.sampleCount > 0 ? "样本外验证" : "验证积累中" : "样本不足"}</Badge>
      </span>
      <span className="mt-4 block text-xs text-muted">收盘收益估计</span>
      <span className={cn("mt-1 block text-3xl tabular", !ready || item.expectedReturn === null ? "text-muted" : item.expectedReturn > 0 ? "text-up" : "text-down")}>{percent(item.expectedReturn, true)}</span>
      <span className="mt-3 flex flex-wrap items-baseline justify-between gap-1 text-sm"><span className="text-muted">上涨概率估计</span><span className="tabular">{percent(item.upProbability)}</span></span>
      <span className="mt-2 block text-xs text-muted">{item.upProbability === null ? "方向待验证" : item.upProbability >= 0.5 ? "方向：上涨" : "方向：非上涨（含持平）"}</span>
      <span className="mt-2 block border-t border-border pt-3 text-xs text-muted">80% 收益预测区间</span>
      <span className="mt-1 block text-sm tabular">{percent(item.lowerReturn, true)} ～ {percent(item.upperReturn, true)}</span>
      <span className="mt-4 flex items-baseline justify-between gap-2 text-sm"><span className="text-muted">历史方向准确率</span><span className="tabular">{percent(metrics.directionAccuracy)}</span></span>
      <span className="mt-1 flex items-baseline justify-between gap-2 text-xs text-muted"><span>历史多数类基线</span><span className="tabular">{percent(metrics.majorityBaselineAccuracy)}</span></span>
      <span className="mt-3 block text-xs text-muted">{metrics.sampleCount} 个不重叠验证样本 · 点击查看细节</span>
    </Button>
  );
}

function Metric({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="min-w-0"><dt className="text-xs text-muted">{label}</dt><dd className="mt-1 text-base tabular text-fg">{value}</dd>{note && <dd className="mt-1 text-xs leading-relaxed text-muted">{note}</dd>}</div>;
}

function ValidationDetails({ item }: { item: HorizonForecast }) {
  const m = item.metrics;
  const score = scorePredictions(item.history.map((p) => ({ probability: p.upProbability, actualReturn: p.actualReturn })));
  const lift = m.directionAccuracy !== null && m.majorityBaselineAccuracy !== null ? m.directionAccuracy - m.majorityBaselineAccuracy : null;
  return (
    <div className="grid gap-4 rounded-md border border-border bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-medium">{item.label} · 验证明细</h3>
        <span className="text-xs text-muted">{m.startDate && m.endDate ? `${m.startDate} 至 ${m.endDate}` : "尚无足够的验证记录"}</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3">
        <Metric label="方向准确率 / 95% 置信区间" value={percent(m.directionAccuracy)} note={`${percent(m.accuracyLow)} ～ ${percent(m.accuracyHigh)} · ${m.sampleCount} 个样本`} />
        <Metric label="看涨命中率" value={percent(score.precision)} note={score.bullish ? "看涨 " + score.bullish + " 次，实际上涨 " + score.bullishHits + " 次" : "尚无看涨样本"} />
        <Metric label="相对多数类基线" value={lift === null ? "—" : `${lift > 0 ? "+" : ""}${(lift * 100).toFixed(1)} 个百分点`} note="每个时点仅用此前已知涨跌选择多数方向" />
        <Metric label="始终预测上涨的准确率" value={percent(m.alwaysUpAccuracy)} note="同一验证日期的简单基准" />
        <Metric label="80% 区间实际覆盖率" value={percent(m.intervalCoverage)} note="历史预测区间的校准检查" />
        <Metric label="收益平均绝对误差" value={percent(m.meanAbsoluteError)} note="预测收益与实际收益差值的绝对值均值" />
        <Metric label="概率误差（Brier）" value={m.brierScore === null ? "—" : m.brierScore.toFixed(3)} note="越低越好；恒定 50% 概率的分数为 0.250" />
      </dl>
      {lift !== null && <p className="border-t border-border pt-3 text-sm text-muted">{lift > 0 ? "本段验证期内高于多数类基线，但这不能证明未来仍有优势。" : "本段验证期内未超过多数类基线，尚未验证出方向预测优势。"}置信区间未消除市场序列相关性，短样本结果应保守解读。</p>}
      <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
        <div className="grid content-start gap-2 text-sm">
          <h3 className="font-medium">本周期的收益模型权重</h3>
          <p className="text-xs leading-relaxed text-muted">根据已完成历史样本的误差调整，并向均匀权重收缩。当前训练样本 {item.trainingSamples} 个。</p>
          {item.weights.length ? item.weights.map((weight) => (
            <div key={weight.key}>
              <div className="flex items-center justify-between gap-3 text-xs"><span className="text-muted">{weight.label}</span><span className="tabular">{percent(weight.weight)}</span></div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2"><div className="h-full rounded-full bg-steel" style={{ width: `${Math.max(0, Math.min(100, weight.weight * 100))}%` }} /></div>
            </div>
          )) : <p className="text-xs text-muted">数据不足，未生成权重。</p>}
        </div>
        <div className="grid content-start gap-2 text-sm">
          <h3 className="font-medium">如何读取这次预测</h3>
          <p className="text-xs leading-relaxed text-muted">基准是 {item.asOf ?? "—"} 的复权收盘价 {item.basePrice === null ? "—" : fmtPx(item.basePrice)}。收益区间描述未来收盘收益的不确定性，不是盘中最高价、最低价或买卖指令。</p>
          <p className="text-xs leading-relaxed text-muted">滚动验证逐次向前推进；训练只纳入结果已经揭晓的样本。不同周期各自训练与检验，不能把 1 天准确率直接套用到 1 周。</p>
        </div>
      </div>
    </div>
  );
}
