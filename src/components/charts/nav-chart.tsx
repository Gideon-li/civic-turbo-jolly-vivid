import { Link } from "@tanstack/react-router";

export function NavChart({ kind }: { kind: "month" | "year" }) {
  return (
    <div className="grid gap-3 rounded-lg border border-border bg-surface p-5">
      <h2 className="text-base font-medium">{kind === "month" ? "月度" : "年度"}组合收益：尚未验证</h2>
      <p className="max-w-3xl text-sm leading-relaxed text-muted">原净值曲线由模拟公式生成，并非历史持仓回测，已停止展示其收益与回撤数值。当前缺少按披露日对齐的因子、历史成分与真实调仓记录，无法报告可核验的组合业绩。</p>
      <Link to="/forecast" className="inline-flex min-h-11 w-fit items-center text-sm text-steel hover:underline">查看基于真实日 K 的短期滚动验证</Link>
    </div>
  );
}
