import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CalibrationJournal } from "@/components/calibration-journal";
import { CalibrationReview } from "@/components/calibration-review";
import { CalibrationRanking } from "@/components/calibration-ranking";
import { fetchCalibration, fetchCalibrationJournal } from "@/lib/research/calibration-api";
import audit from "@/lib/research/calibration-20261211.json";
import { CALIBRATION_UNIVERSE } from "@/lib/research/calibration-universe";
import { cn } from "@/lib/utils";

const views = { history:"历史回测", ranking:"校准排名", journal:"留存复盘" } as const;
const cohorts = { all:"全部 " + audit.stocks, original:"原名单 " + (audit.stocks-audit.added), added:"新增 " + audit.added };
const periods = { full:"全期", recent:"后半段" };
type View = keyof typeof views;
type Cohort = keyof typeof cohorts;
type Period = keyof typeof periods;
type Days = 1 | 3 | 5;
type Search = { view?: View; group?: Cohort; days?: Days; period?: Period };
const ext = new Set(CALIBRATION_UNIVERSE.filter(s => s.added).map(s => s.symbol));
const match = (group: Cohort, added: boolean) => group === "all" || (group === "added") === added;
const row = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2";
const note = "text-xs leading-relaxed text-muted";
const card = "grid min-w-0 gap-3 rounded-lg border border-border bg-surface p-4 sm:p-5";
const pct = (n: number | null) => n === null ? "—" : (100*n).toFixed(2) + "%";

export const Route = createFileRoute("/calibration")({
  validateSearch: (s: Record<string,unknown>): Search => ({
    view: typeof s.view === "string" && Object.hasOwn(views,s.view) ? s.view as View : undefined,
    group: typeof s.group === "string" && Object.hasOwn(cohorts,s.group) ? s.group as Cohort : undefined,
    days: s.days === 1 || s.days === 3 || s.days === 5 ? s.days : undefined,
    period: s.period === "recent" || s.period === "full" ? s.period : undefined,
  }),
  component: CalibrationPage,
});

function CalibrationPage() {
  const { view="history", days=1, group="all", period="full" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const search = {view,days,group,period};
  const update = (fields: Search) => void navigate({search:{...search,...fields},resetScroll:false});
  return <div className="grid min-w-0 gap-4 max-sm:[&_button]:min-h-11">
    <header className="grid gap-2">
      <div className={row}>
        <h1 className="text-2xl font-medium tracking-tight">沪深股上涨概率校准</h1>
        <div className="flex flex-wrap gap-x-5">
          <Link to="/timing" search={{view:"history",days}} className="inline-flex min-h-10 items-center text-sm text-steel hover:underline">查看择时回测 →</Link>
          <Link to="/forecast-ranking" className="inline-flex min-h-10 items-center text-sm text-steel hover:underline">查看正式排名 →</Link>
        </div>
      </div>
      <p className="text-sm leading-relaxed text-muted">对照预测概率与实际上涨比例。用原名单的到期结果校准，在新增股票上检验效果。正式排名沿用原模型。</p>
    </header>
    <div className={cn(row,"border-b border-border")}>
      <nav className="flex flex-wrap gap-x-5" aria-label="校准实验">
        {(Object.keys(views) as View[]).map(v => <Link key={v} to="/calibration" search={{...search,view:v}}
          aria-current={view === v ? "page" : undefined}
          className={cn("inline-flex min-h-11 items-center border-b-2 text-sm",view===v?"border-steel text-fg":"border-transparent text-muted hover:text-fg")}>{views[v]}</Link>)}
      </nav>
      <div role="group" className="mb-2 flex flex-wrap gap-1 rounded-md bg-surface p-1" aria-label="预测周期">
        {([1,3,5] as const).map(h => <Button key={h} aria-pressed={days===h} variant={days===h?"default":"ghost"}
          onClick={() => update({days:h})}>{h === 5 ? "5 日（1 周）" : h+" 日"}</Button>)}
      </div>
    </div>
    <div className={row}>
      <div className="flex flex-wrap gap-2" role="group" aria-label="股票范围">
        {(Object.keys(cohorts) as Cohort[]).map(g => <Button key={g} variant={group===g?"default":"outline"}
          aria-pressed={group===g} onClick={() => update({group:g})}>{cohorts[g]}</Button>)}
      </div>
      {view === "history" && <div className="flex gap-1" role="group" aria-label="预测日期范围">
        {(Object.keys(periods) as Period[]).map(p => <Button key={p} variant={period===p?"outline":"ghost"}
          aria-pressed={period===p} onClick={() => update({period:p})}>{periods[p]}</Button>)}
      </div>}
    </div>
    <p className={note}>校准筛选要求原始概率 ≥ {pct(audit.rawFloor)} 且校准后 ≥ {pct(audit.calibratedFloor)}。筛选结果仅供研究，历史命中率不能当作未来上涨概率。</p>
    {view === "history" && <History days={days} group={group} period={period}/>}
    {view === "ranking" && <Ranking days={days} group={group}/>}
    {view === "journal" && <Journal days={days} group={group}/>}
    <details className={card}>
      <summary className="cursor-pointer text-sm">数据来源与校准方法</summary>
      <div className="mt-3 grid gap-2 text-sm leading-relaxed text-muted">
        <p>固定回测取截至 {audit.asOf} 的腾讯财经和东方财富前复权日线，使用沪深 300、创业板指和科创 50 作为对应基准。样本按当前名单回看，可能有幸存者偏差。同日多只股票会受共同因素影响。</p>
        <p>原始模型按个股历史逐日训练。校准器按周期单独拟合，只用原名单在预测日之前已到期的结果。至少需要 40 个到期日和 1,000 条标签。对数几率经单调逻辑回归转换，按到期日限制权重，保留同日相对次序，可能出现并列。</p>
        <p>每只股票的历史验证按所选周期等间隔取样，剔除预热期。后半段按全部样本的预测日期中点划分。新增股票自身的历史行情参与个股预测，其结果不用于训练校准器。</p>
        <p>看涨命中率的变化以校准后减原始值计算。同一天的股票一起保留，按连续 20 个预测日循环分块，有放回重采样 2,000 次，取 2.5% 和 97.5% 分位数。估计区间仅反映这批历史预测的波动，未计入名单选择或重新训练的不确定性。</p>
        <p>校准排名根据最新可对齐的至多 640 根日线重算。随着窗口滚动，回测取样日和参数可能变化。留存复盘只认该版本当日首次记录，保留原始概率与到期实际涨跌。校准版本 {audit.version}。</p>
      </div>
    </details>
  </div>;
}

function History({days,group,period}: {days: Days; group: Cohort; period: Period}) {
  const {full,recent} = audit.horizons.find(r => r.h === days)![group];
  const net = recent.picks.net15;
  return <>
    <div className="border-l-2 border-steel bg-surface px-4 py-3 text-sm leading-relaxed">
      <strong className="font-medium">校准筛选 · 每笔平均净收益</strong>
      <span className="ml-2 text-xs text-muted">往返成本 0.15%</span>
      <div className="mt-1 flex flex-wrap gap-x-6 gap-y-1 tabular">
        <span>全期 {pct(full.picks.net15)}（{full.picks.trades} 笔）</span>
        <span className={net !== null && net < 0 ? "text-down" : ""}>后半段 {pct(net)}（{recent.picks.trades} 笔）</span>
      </div>
      {net !== null && net < 0 && <p className="mt-1 text-xs text-muted">后半段模拟净收益为负。信号集中在 {recent.picks.days} 个预测日，尚未证明能持续获利。</p>}
    </div>
    <CalibrationReview report={period === "full" ? full : recent}/>
  </>;
}

function Refresh({busy,refresh}:{busy:boolean;refresh:()=>void}) {
  return <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>
    <RefreshCw className={cn("size-3.5",busy && "motion-safe:animate-spin")}/>刷新</Button>;
}

function Ranking({days,group}: {days: Days; group: Cohort}) {
  const q = useQuery({
    queryKey:["calibration"], queryFn:() => fetchCalibration(), retry:false, staleTime:60_000,
    refetchInterval: query => query.state.data?.data === null && !query.state.error ? 2000 : false,
  });
  const data = q.data?.data;
  const model = data?.horizons.find(r => r.h === days);
  const busy = q.isFetching || (!q.isError && q.data?.data === null);
  return <>
    <div className={row}>
      <p role="status" className={note}>{data ? "收盘日 " + (data.asOf ?? "未取得") + " · 同日行情 " + data.count + " / " + data.total + " 只 · 缓存最长 5 分钟"
        : busy ? "正在核对个股与基准收盘数据…" + (q.data ? " " + q.data.checked + " / " + q.data.total : "") : "暂无行情"}</p>
      <Refresh busy={busy} refresh={() => void q.refetch()}/>
    </div>
    {q.isError && <p role="alert" className="text-sm text-warn">行情更新失败。{data ? "下方为上次结果。" : "请稍后重试。"}</p>}
    {!!data?.errors.length && <p role="alert" className="text-sm text-warn">{data.errors.length} 只股票未能保存实验预测，已保留原有记录。</p>}
    {data && !model?.rows.length && <p className={card}>同日基准或训练样本不足，暂停本期排名。原名单至少需要 33 只有效，当前 {data.originals} 只。</p>}
    {!!model?.rows.length && <>
      <p className={note}>本期校准使用截至 {model.through} 已到期的 {model.samples.toLocaleString("zh-CN")} 条原名单样本。缺少同日行情的股票不参与排名。</p>
      <CalibrationRanking rows={model.rows.filter(r => match(group,ext.has(r.symbol)))}/>
    </>}
  </>;
}

function Journal({days,group}: {days: Days; group: Cohort}) {
  const q = useQuery({
    queryKey:["calibration-journal"], queryFn:() => fetchCalibrationJournal(), retry:false,
    refetchInterval: query => query.state.data?.pending && !query.state.error ? 2500 : false,
  });
  const data = q.data;
  return <>
    <div className={row}>
      <h2 className="font-medium">首次预测与实际涨跌</h2>
      <Refresh busy={q.isFetching || !!data?.pending} refresh={() => void q.refetch()}/>
    </div>
    {q.isError && <p role="alert" className="text-sm text-warn">未能读取留存预测，请检查存档。{data && "下方为上次结果。"}</p>}
    {q.isPending && <p role="status" className={note}>正在读取留存预测…</p>}
    {data && !data.local && <p className={card}>留存复盘仅在本机部署中可用。此处可查看历史回测和校准排名。</p>}
    {data?.local && <>
      <p role="status" className={note}>{data.pending ? "正在核对最新日线，以下为已有记录。" : "本机服务启动时和工作日 17:30 自动核对。预测期开始后补录的记录不计分。"}</p>
      {data.failed && <p className="text-sm text-warn">部分行情或存档未完成核对。已有记录仍可查看。</p>}
      <CalibrationJournal key={days+group} rows={data.rows.filter(r => r.horizon === days && match(group,r.added))}/>
    </>}
  </>;
}
