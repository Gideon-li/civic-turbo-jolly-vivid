import { createFileRoute, Link } from "@tanstack/react-router";
import { Disclaimer } from "@/components/disclaimer";
import { ADAPTIVE_FORECAST_VERSION, FORECAST_VERSION } from "@/lib/research/forecast";
import { MODEL_VERSION, UNIVERSE_AS_OF } from "@/lib/research/types";

export const Route = createFileRoute("/method")({ component: MethodPage });

function MethodPage() {
  return (
    <article className="grid max-w-3xl gap-6 text-sm leading-relaxed text-muted">
      <header className="grid gap-2 text-fg">
        <h1 className="text-2xl font-medium tracking-tight">方法与验证口径</h1>
        <p className="text-muted">短期预测 {ADAPTIVE_FORECAST_VERSION} · 原版 {FORECAST_VERSION} · 研究排序 {MODEL_VERSION}。两个模块的数据、权重与验证口径分别展示。</p>
      </header>
      <section className="grid gap-2 rounded-lg border border-border bg-bg-elevated p-5">
        <h2 className="text-lg text-fg">1、3、5 个交易日预测</h2>
        <p>输入为同一复权口径下的完整历史日 K。以最后完整交易日收盘价为起点，目标是未来第 1、3、5 个交易日的收盘收益。周末、休市和停牌不计为交易日；1 周表示 5 个交易日，并非固定 7 个自然日。</p>
        <p>收益估计不等于可成交收益：模型计算时起点收盘价已知，但实际下单未必能以该价成交。结果未扣佣金、税费、滑点，也没有模拟涨跌停、停牌和港股交易费用。</p>
        <Link to="/forecast" className="inline-flex min-h-11 w-fit items-center text-steel hover:underline">打开短期预测</Link>
      </section>
      <section className="grid gap-2">
        <h2 className="text-lg text-fg">动态权重如何调整</h2>
        <p>三个基础模型分别刻画趋势延续、短期反转和历史漂移。先用 60 个交易日计算历史收益与波动，再收集至少 100 个结果已到期的训练样本。每个周期独立维护最近至多 252 个已到期样本，根据波动标准化的预测误差调整组合权重，并向均匀权重收缩，避免少量样本或极端收益主导模型。</p>
        <p>基础系数事先固定，当前版本没有在所展示的验证期上搜寻“最优参数”。可学习权重只由预测发出时已经揭晓的历史结果决定。该机制提供可检验的改进路径，不能据此宣称准确率必然提高。</p>
      </section>
      <section className="grid gap-2">
        <h2 className="text-lg text-fg">方向模型与公告实验</h2>
        <p>每个周期用正则化逻辑回归学习跳空、日内涨跌、收盘位置、量价配合、动量和波动。沪深主板参考沪深 300，科创板参考科创 50，创业板参考创业板指。指数按行情日期对齐。港股和指数不可用的情况只用个股行情。</p>
        <p>原版的上涨概率来自已到期的历史残差。新方向模型只在结果到期后更新。最近最多 60 个不重叠样本中，至少有 20 个可比较时，才尝试将方向模型权重设为 25% 或 50%。要求命中数不低于原版且 Brier 更小，选择误差最低的组合，否则沿用原概率。收益和区间仍由原版估计。</p>
        <p>公告实验对每只 A 股最多读取东方财富最近 100 条公告。取公告日期和可核验披露时间中的较晚者，次日起 3 个自然日内记录风险、支持或其他事件。方向由已经到期的数据学习。覆盖不完整，公告版只做并行对照。新闻页打分、未按发布时间归档的政策消息都不进入默认预测。</p>
      </section>
      <section className="grid gap-2">
        <h2 className="text-lg text-fg">本机留存与复盘</h2>
        <p>网站通过本地启动器运行时，启动和工作日北京时间 17:30 自动检查研究名单。同行情日、同一股票、周期和版本保留第一次预测。按有效交易日核对，起止收盘价来自核对时同一份前复权日线，首次结果留存。若在下一有效交易日 09:00 或以后才保存，标为留存过晚，不参与计分。休市和停机期间不补造历史信号。</p>
        <p>预测日线优先使用腾讯财经，失败后整段改用东方财富，价格精度可能不同。复盘中的旧版快照仅包含本机实际留存的页面数值，历史回测是固定的版本评估，留存预测按每天实际生成的结果核对，三者各自统计。</p>
        <Link to="/forecast-review" className="inline-flex min-h-11 w-fit items-center text-steel hover:underline">打开预测复盘 →</Link>
      </section>
      <section className="grid gap-2">
        <h2 className="text-lg text-fg">时间顺序验证，防止未来数据泄漏</h2>
        <p>每次先接收截至当日收盘已经完成的历史结果，再生成新的预测。3 日和 5 日预测尚未到期的标签不能进入训练。验证按相应周期选取不重叠的预测区间，并展示样本数、首个预测日期和最后结果日期。不同周期的样本数不同，不应直接比较准确率高低。</p>
        <p>至少 165 根有效完整日线才能为全部周期完成初始校准；历史不足、价格无效或价格长期不变时显示不可用，绝不以研究快照或随机数据补齐。验证不足 60 个样本会提示准确率不稳定。</p>
      </section>
      <section className="grid gap-2">
        <h2 className="text-lg text-fg">准确率、上涨概率与对照基线</h2>
        <p>方向定义：实际收益大于 0 为上涨，等于或小于 0 为非上涨；预测上涨概率不低于 50% 时判为上涨。历史方向准确率是验证样本中方向判断正确的比例，并展示 95% Wilson 置信区间。即使验证区间不重叠，仍可能存在序列相关，因此区间只是近似参考。</p>
        <p>看涨命中率只统计预测上涨的记录中真正上涨的比例。当前上涨概率与历史准确率分别显示。收益点估计和方向分类分别计算，有时可能显示不同方向，应同时查看区间与概率。</p>
        <p>“始终上涨”基线在全部验证日期预测上涨；“历史多数类”基线在每个时点仅根据此前已知的涨跌占比选择方向。高准确率可能来自市场本身的单边趋势，必须与同一验证日期的基线比较。页面还报告概率误差 Brier 分数，越低越好。</p>
      </section>
      <section className="grid gap-2">
        <h2 className="text-lg text-fg">短期准确率排名</h2>
        <p>排行榜默认按所选周期的当前上涨概率从高到低排列，也可切换看涨命中率、历史方向准确率、95% Wilson 下界和多数类基准差。历史指标取最近 60 个不重叠验证样本。同分先比较历史准确率，再按代码固定排序；数据过旧、样本不足及行情截至日期不同的股票不进入同一榜单。</p>
        <p>排名统计窗口与个股页全历史窗口不同，各股验证起止日期仍可能略有差异。它不是未来准确率的估计或保证；在同一历史区间挑选排名靠前的股票还会带来择优偏差，需要后续新样本检验。</p>
        <Link to="/forecast-ranking" className="inline-flex min-h-11 w-fit items-center text-steel hover:underline">打开准确率排名与板块筛选</Link>
      </section>
      <section className="grid gap-2">
        <h2 className="text-lg text-fg">收益区间如何校准</h2>
        <p>80% 区间使用此前预测的波动标准化残差的 10% 和 90% 分位数，结合当前波动生成。页面单独报告历史实际覆盖率与收益平均绝对误差。市场分布变化时，未来覆盖率可能偏离 80%；该区间不是盘中最高最低价，也不是风险上限。</p>
        <p>日 K 复权历史可能被数据商修订，滚动验证是根据当前可获取的历史重建，尚未等同于持续留存、不可修改的实盘预测记录。当前研究宇宙为人工选择，不能推广为全市场表现。</p>
      </section>
      <section className="grid gap-2">
        <h2 className="text-lg text-fg">五层研究评分与观察带</h2>
        <p>L1 技术 T、L2 事件 N、L3 质量 F、L4 空间 S、L5 规划 P 用于研究排序。除行情快照外，财务、技术标注、新闻与行业假设仍来自 {UNIVERSE_AS_OF} 的静态研究快照，未做完整公告披露日对齐，不属于已经验证的预测特征。</p>
        <p>日评分按市场状态预设权重，并在价格偏离规则观察带时调整；这属于启发式规则，不能称为基于真实预测误差的训练。月度和年度评分强调质量、空间与规划。规则观察带使用研究波动与漂移假设，尚未验证覆盖率。短期预测不使用这些静态评分或观察带。</p>
      </section>
      <section className="grid gap-2">
        <h2 className="text-lg text-fg">组合业绩与数据可用性</h2>
        <p>原月年净值图由模拟公式生成，无法支持真实回测、累计收益、超额收益或最大回撤结论，已停止展示。待历史因子、成分变更、调仓与交易成本可核验后，才能报告组合业绩。</p>
        <p>行情与历史日 K 来自公开行情接口；页面显示来源、最后行情日期和获取时间。上游失败会显示错误并支持重试，较旧数据会标记日期。公开源可能延迟、中断或修订，数据截止日期以页面实际显示为准。</p>
      </section>
      <Disclaimer />
    </article>
  );
}
