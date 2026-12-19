# 股票排盘的上市资料

2026 年 12 月 18 日，按研究池中 120 只股票的交易所和六位证券代码核对了 A 股上市日期。最早为 1991 年 1 月 29 日，最晚为 2022 年 8 月 22 日。结果在 [listings.json](../src/lib/research/listings.json)。

| 市场 | 数量 | 上市日期依据 | 排盘城市 |
| --- | ---: | --- | --- |
| 沪市主板、科创板 | 51、16 | [上海证券交易所股票列表](https://www.sse.com.cn/assortment/stock/list/share/)中对应 A 股代码的 `LIST_DATE` | 上海 |
| 深市主板、创业板 | 33、20 | [深圳证券交易所股票列表下载](https://www.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx&CATALOGID=1110&TABKEY=tab1)中的“A 股上市日期” | 深圳 |

另取[东方财富新股申购与上市数据](https://data.eastmoney.com/xg/xg/default.html)的 `LISTING_DATE` 交叉核验，117 只可直接匹配。另有 3 只未在该清单找到，改用东方财富公司概况的发行信息核对。

| 股票 | 交易所上市日期 | 第二来源 |
| --- | --- | --- |
| 美的集团 000333 | 2013-09-18 | [公司概况](https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code=SZ000333) |
| 招商蛇口 001979 | 2015-12-30 | [公司概况](https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code=SZ001979) |
| 温氏股份 300498 | 2015-11-02 | [公司概况](https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code=SZ300498) |

本次日期差异为 0。证券简称会受除息标记、空格、全角字母及上市标识变动影响，因而按代码匹配。日期仅代表该证券在相应市场的 A 股上市日。公司成立、后续重组、其他市场首次挂牌和行情文件起点均不用于替代。

**全部 120 条上市时刻均为估计。** 上述清单只提供日期，数据源的零时占位没有实际时刻含义。为保持实验口径一致，`listingTime` 统一取北京时间 09:30，`timeEstimated` 均为 `true`。城市采用挂牌交易所所在地。没有核验公司当天举行仪式的地点、开盘或首笔成交时刻。固定时刻和城市可能影响排盘结果，回测不能用于推断实际上市时刻或证明因果关系。

## 复核与更新

使用 Python 3.11 以上版本及 Node.js 22.6 以上版本，从仓库根目录执行。脚本只依赖标准库。

- `python scripts/listings.py` 拉取两家交易所及第二来源，比较现有文件，不改写结果。
- `python scripts/listings.py --offline` 使用已下载到本机 `.local/listings/` 的原始文件重复检查。
- `python scripts/listings.py --write` 在交易所清单完整、股票代码唯一、日期有效且第二来源吻合后才重新生成结果。

脚本从 [研究池](../src/lib/research/calibration-universe.ts) 读取证券代码。成分名单变更或来源修订后，应重新核验并记录差异。交易所清单下载的是当前在市证券，固定样本存在幸存者偏差。
