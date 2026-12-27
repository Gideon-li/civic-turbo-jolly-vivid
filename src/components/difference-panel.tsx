import { useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Difference } from "@/lib/research/model-difference";
import { cn } from "@/lib/utils";

const groups = {
  technical: { name: "动态修正", from: 3, to: 6 },
  charts: { name: "独立排盘", from: 11, to: 7 },
  machine: { name: "机器学习", from: 10, to: 11 },
  capital: { name: "资金行为", from: 6, to: 5 },
};
type Group = keyof typeof groups;
type Props = { charts: Difference; technical?: Difference; machine?: Difference; capital?: Difference; stock?: boolean };
const note = "text-xs leading-relaxed text-steel";
const line = "flex flex-wrap items-center justify-between gap-2";
const pct = (value: number | null) => value === null ? "—" : (100 * value).toFixed(2) + "%";
const number = (n: number) => n.toLocaleString("zh-CN");

function Pair({ data, group, stock = false }: { data: Difference; group: Group; stock?: boolean }) {
  const { labels, n, dates, baseRate, models, pairs } = data;
  const start = groups[group];
  const [[first, second], setModels] = useState([start.from, start.to]);
  const a = labels[first] ? first : 0, b = labels[second] && second !== a ? second : 1;
  const pair = pairs.find(p => p.i === Math.min(a, b) && p.j === Math.max(a, b));
  if (!n || !pair || baseRate === null) {
    return <p className={note}>尚无可同时核对的预测，等待模型完成预热并取得到期行情。</p>;
  }
  const fixes = a < b ? pair.fixes : pair.breaks;
  const breaks = a < b ? pair.breaks : pair.fixes;
  const net = fixes - breaks;
  const delta = (net > 0 ? "+" : "") + (net / n * 100).toFixed(3);
  const sameMarket = (a === 3 && b === 5) || (a === 5 && b === 3);
  const hasChart = group === "technical" || group === "charts";
  const select = (role: string, index: number, other: number, primary: boolean) => (
    <label className="grid min-w-0 flex-1 gap-1">
      <span className={note}>{role}</span>
      <select aria-label={role} className="min-h-11 w-full min-w-0 truncate rounded-md border border-border-strong bg-surface-2 px-2 text-sm text-fg sm:px-3"
        value={index} onChange={e => setModels(primary ? [+e.target.value, b] : [a, +e.target.value])}>
        {labels.map((label, i) => <option key={i} value={i} disabled={i === other}>{label}</option>)}
      </select>
    </label>
  );
  return <div className="grid min-w-0 gap-4">
    <div className="flex min-w-0 items-end gap-2">
      {select("对照模型", a, b, true)}
      <Button aria-label="交换模型" type="button" variant="outline" size="icon" className="size-11 shrink-0"
        onClick={() => setModels([b, a])}><ArrowLeftRight className="size-4" aria-hidden="true" /></Button>
      {select("比较模型", b, a, false)}
    </div>
    <div className="grid gap-2 rounded-md bg-surface-2 p-3 text-fg sm:p-4" aria-live="polite">
      <p className="text-sm leading-relaxed">
        {pair.flips ? <>两者有 <strong className="tabular">{number(pair.flips)}</strong> 次方向不同，换用{labels[b]}后
          改对 {number(fixes)} 次，改错 {number(breaks)} 次。</> : <>两者的涨跌方向全部一致。</>}
      </p>
      <p className="font-medium tabular">方向命中率变化 {delta} 个百分点</p>
      <p className={note}>{pair.same === n ? "两组上涨概率逐条完全相同，建议检查是否使用了相同输入或备用结果。" :
        "只有两组概率分处 50% 门槛两侧才会改变判断。改对和改错的次数越接近，命中率差距越小。"}</p>
    </div>
    <dl className={cn("grid grid-cols-2 gap-3 tabular", stock ? "sm:grid-cols-3" : "sm:grid-cols-4")}>
      {[
        ["方向分歧率", pct(pair.flips / n)],
        ["平均概率绝对差", pair.gap === null ? "—" : (pair.gap * 100).toFixed(3) + " 个百分点"],
        ["概率完全相同", number(pair.same) + " 次"],
        ...(stock ? [] : [["前十重合率", pct(pair.top10Overlap)]]),
      ].map(([name, value]) => <div key={name}><dt className={note}>{name}</dt>
        <dd className="mt-1 text-sm font-medium sm:text-base">{value}</dd></div>)}
    </dl>
    <table aria-label="同样本命中率"
      className="w-full table-fixed text-right text-xs tabular sm:text-sm [&_th]:pb-2 [&_th]:font-normal [&_th]:text-steel [&_td]:py-3 [&_tr]:border-b [&_tr]:border-border [&_tr>*:first-child]:text-left">
      <thead><tr><th className="w-1/3">模型</th><th>方向命中</th><th>看涨占比</th><th>概率误差</th></tr></thead>
      <tbody>{[a, b].map(i => <tr key={i}>
        <td className="break-words pr-1">{labels[i]}</td>
        <td>{pct(models[i].accuracy)}</td><td>{pct(models[i].upRate)}</td>
        <td>{models[i].brier?.toFixed(5) ?? "—"}</td>
      </tr>)}</tbody>
    </table>
    <div className={cn(note, "grid gap-1")}>
      <p>同一批股票与预测日期 · {number(dates)} 期 · 已核对 {number(n)} 条。实际上涨 {pct(baseRate)}，
        全判非涨的命中率为 {pct(1 - baseRate)}。平盘归非涨，概率误差用 Brier 分数，越低越好。</p>
      {hasChart && sameMarket && <p className="text-fg">「动态 + 奇门」每天对所有股票作相同幅度的对数几率修正，能改变看涨判断，股票之间的排序保持不变。</p>}
      {group === "technical" && !sameMarket && <p>「动态 +」各组都从动态组合出发，再按排盘信号调整上涨概率。只加奇门时，同日对全部股票统一修正，前十名单不变。</p>}
      {group === "charts" && <p>仅取个股模型预热后共同核对的样本。「仅历史涨跌」只按已到期的涨跌学习全体和个股倾向。紫微、八字、奇门分别使用各自的排盘特征，训练规则和涨跌标签相同。</p>}
      {group === "machine" && <p>分行情和统一权重组合使用相同的十个候选，按不同规则分配权重。情报增强组也沿用了基础行情特征。</p>}
      {!stock && <p>{group === "charts" ? "前十重合仅比较可共同核对的股票。" : "先按各自的上涨概率排出每期前十，结果缺失不补位。"}重合率按两份前十名单共有的股票数计算，不比较名次，少于十只的期次跳过。</p>}
    </div>
  </div>;
}

export function DifferencePanel({ charts, technical, machine, capital, stock = false }: Props) {
  const [choice, setChoice] = useState<Group | null>(null);
  const sources = { charts, technical, machine, capital };
  const active = choice && sources[choice] ? choice : technical ? "technical" : "charts";
  if (stock) return <details className="min-w-0 border-t border-border pt-1" aria-label="个股模型差异">
    <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">个股模型差异</summary>
    <Pair data={charts} group="charts" stock />
  </details>;
  return <section aria-label="模型差异" className="grid min-w-0 gap-4 rounded-lg border border-border bg-surface p-4 sm:p-5">
    <div className={line}>
      <h2 className="text-lg font-medium">模型差异</h2>
      <div role="group" aria-label="对比范围" className="flex flex-wrap gap-1">
        {(Object.keys(groups) as Group[]).filter(k => sources[k]).map(key =>
          <Button key={key} type="button" className="h-11 px-2 sm:px-3"
            variant={active === key ? "default" : "ghost"} onClick={() => setChoice(key)}
            aria-pressed={active === key}>{groups[key].name}</Button>)}
      </div>
    </div>
    <Pair key={active} data={sources[active] ?? charts} group={active} />
  </section>;
}
