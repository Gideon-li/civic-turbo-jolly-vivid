# 股票交易助手

A 股行情、技术分析与短期预测网页。React 19 / TanStack Start / Vite / Nitro。

## 在本机使用

已完成本机构建后，Windows 用户双击 `启动股票助手.cmd`，浏览器会打开应用；双击 `停止股票助手.cmd` 关闭后台服务。服务仅监听本机，不会自动暴露给局域网。

首次部署或更新源代码后，需要 Node.js 22.12+（推荐 Node.js 24 LTS），在项目目录执行：

```sh
npm ci
npm run typecheck
npm run local:build
npm run local:start
```

- `npm run local:start`：后台启动本地生产版本，默认地址 `http://127.0.0.1:8080/`。
- `npm run local:status`：查看本地服务状态。
- `npm run local:stop`：停止本项目启动的服务。
- `npm run local:restart`：重启，适用于重新构建之后。
- 日志保存在 `.local/server.log`，运行状态保存在 `.local/server.json`，两者均不提交到 Git。
- 如端口已被其他程序占用，启动会报错并保留原程序。可通过 `LOCAL_PORT` 环境变量选择另一个端口。

开发模式使用 `npm run dev`。生产模式与开发模式默认都使用 8080，启动前应停止另一种模式。Windows 本地服务不依赖 Linux 的 `/proc` 或额外的进程管理软件。

## GitHub / 云端部署

`npm run build` 保留原有 Vercel 构建目标及 Grok 平台集成。`npm run local:build` 单独选择 Nitro 的 `node-server` 目标，生成可在本机运行的 `.output/`。更新 GitHub 代码本身不会证明外部托管平台已部署；是否自动发布取决于该平台与仓库的连接。

项目默认关闭账户和数据库，不需要数据库凭据。不要把 API 密钥写入客户端代码、提交到 Git，或放入 `VITE_` 前缀变量。

## 预测与数据说明

短期预测页 `/forecast` 及个股页提供 1、3、5 个有效交易日的收盘收益估计、上涨概率和经验 80% 区间。使用腾讯财经最多约 640 根前复权日线，排除未收盘、未来和零成交记录。北京时间 17:15 后才纳入当日完整日 K，缓存 5 分钟；数据异常时停止预测，不使用模拟行情补齐。

趋势延续、短期反转、历史漂移三个模型按各周期最近至多 252 个已到期预测误差动态分配权重，并向均匀权重收缩。60 日特征预热后至少需要 100 个已到期训练样本。验证按时间逐次向前，3/5 日的未到期标签不进入训练，评估区间不重叠。

页面报告历史方向准确率、95% Wilson 参考区间、样本数量和日期、历史多数类与始终上涨基线、Brier 概率误差、收益绝对误差和实际区间覆盖率。上涨概率与历史准确率分开展示，未超过基线时明确提示。交易费用、滑点、实际成交及涨跌停约束没有纳入收益预测，不能视为实盘盈利回测。

原月年净值曲线是模拟公式生成，已停止显示收益与回撤数字。原五层研究评分仍包含 2026-08-26 的静态技术、财务、新闻及规划标注，并明确提示快照日期；这些因子不进入新短期模型。已修复缺失行情被当作下跌、港股错误固定 12% 裁剪、年度池风险过滤遗漏。

复权历史可能修订，当前验证是历史重建，不是不可修改的实盘预测存档。当前版本未证明相对原版准确率提高（原版没有可验证的短期准确率），也不保证未来优势。统计方法参考 [时间序列验证](https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.TimeSeriesSplit.html) 与 [概率评估](https://scikit-learn.org/stable/modules/calibration.html)。

验证命令：`npm test`、`npm run typecheck`、`npm run build`、`npm run local:build`。`npm run test:forecast` 专门检查未来数据隔离、前缀一致性、不重叠验证、数据异常与未收盘过滤。

行情依赖外部数据源及网络可用性。A 股一周预测按 5 个交易日理解，遇到休市日顺延。模型具体方法、样本范围和已知限制以页面说明及模型文档为准。
