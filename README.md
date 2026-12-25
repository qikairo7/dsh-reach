<div align="center">

<img src="./assets/social-preview.png" alt="DSH-Reach：为 DeepSeek Harness 打造的多来源联网搜索插件" width="100%" />

**DeepSeek Harness 的多来源联网搜索与抓取插件。**<br />
模型只用宿主的 `web_search` 与 `web_fetch`，十路来源自动选源、轮换 Key、失败回退与安全出网。

[安装](#安装与更新) · [为什么选](#为什么选-dsh-reach) · [工作原理](#它是怎么工作的) · [来源](#支持的来源) · [Wiki 文档](https://github.com/qikairo7/dsh-reach/wiki/Usage) · [English](./README.en.md)

<p>
<a href="https://www.npmjs.com/package/@qikairo7/dsh-reach"><img src="https://img.shields.io/npm/v/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=npm&labelColor=0F172A&color=2563EB" alt="npm version" /></a>
<a href="https://www.npmjs.com/package/@qikairo7/dsh-reach"><img src="https://img.shields.io/npm/d18m/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=downloads&labelColor=0F172A&color=2563EB" alt="npm downloads" /></a>
<a href="https://dshfind.com/en/plugins/qikairo7/dsh-reach?ref=badge"><img src="https://dshfind.com/api/badge/qikairo7/dsh-reach" alt="dshfind" /></a>
<a href="https://www.npmjs.com/package/@deepseek-ai/dsh"><img src="https://img.shields.io/badge/DSH-0.2%20%7C%200.3%20%7C%200.4-2563EB?style=flat-square&labelColor=0F172A" alt="DSH version" /></a>
<a href="https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml"><img src="https://img.shields.io/github/actions/workflow/status/qikairo7/dsh-reach/check.yml?branch=main&style=flat-square&label=CI&labelColor=0F172A&color=2563EB" alt="CI" /></a>
<a href="https://github.com/qikairo7/dsh-reach/stargazers"><img src="https://img.shields.io/github/stars/qikairo7/dsh-reach?style=flat-square&labelColor=0F172A&color=2563EB" alt="stars" /></a>
<a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-2563EB?style=flat-square&labelColor=0F172A" alt="license" /></a>
</p>

<sub>当前版本：v0.6.1 · 许可：MITNC-1.0</sub>

</div>

## 为什么选 DSH-Reach

- 装上就能搜，不用改提示词：只增强宿主的 `web_search` 和 `web_fetch`，不增加模型需要学习的新工具。没配 Key 也能先用公开通道和本机直连跑起来。
- 十路来源自动接力：AnySearch、Keenable、Exa、Tavily、Firecrawl、TinyFish、Crawl4AI、知乎（全网与站内）和本机直连统一调度。遇到限流、超时或正文为空会自动换后备来源，单个来源异常不影响整个插件启动。
- Key 轮换与出网安全：同一服务最多支持 8 个 Key 槽位轮换。Key 只发往官方 HTTPS 端点（改成非官方 `baseURL` 会自动停用该服务的账户 Key），抓取自动拦截私网地址与带敏感凭据参数的网址。
- 结果干净、来源可查：自动去重、过滤登录页与低质页面、提取干净正文，优先保留当前版本的官方文档，返回给模型的结果附带来源链接。

如果你只用单一固定搜索源，也完全不需要备用来源和限流保护，可以不装它。

## 它是怎么工作的

安装后，DSH-Reach 接管 `web_search` 与 `web_fetch` 请求，在内部走完「智能路由 → 安全护栏 → 多源回退 → 结果清洗」，再把干净的正文和链接交还给模型。

<div align="center">

<img src="./assets/architecture.png" alt="DSH-Reach 工作原理：DeepSeek Harness 通过 web_search 与 web_fetch 调用 DSH-Reach，经智能路由、安全护栏、多源回退、结果清洗连接十路来源" width="100%" />

</div>

## 安装与更新

运行要求：DeepSeek Harness `0.2.2-rc.5` 至 `0.3.x` 稳定线，或 `>=0.4.0-alpha.1 <0.5.0`（含 `0.4.0-alpha.1`）；Node.js `^22.19.0 || >=24.0.0`。官方标准 bundle 已自带宿主工具包 `@deepseek-ai/dsh-tool-web`。

在 `dsh web` 界面安装（推荐）：打开 `dsh web`，进入插件管理页面（Add plugin / 添加插件），输入完整包名 `@qikairo7/dsh-reach` 并安装，确认已启用后重启 `dsh web`。

使用 `dsh` CLI 安装（以 `dsh web` 默认的 `web` profile 为例）：

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

安装或更新后先停止再重启 `dsh web` 才会生效。到「插件 > 已安装插件 > DSH-Reach」打开设置页，可点「验证搜索」或「验证抓取」确认连通（这两个按钮会发送真实请求，配了 Key 时可能消耗额度）。

升级前注意：已启用且配置了 Key 的来源会直接调用官方账户端点，可能按你的套餐计费。

<details>
<summary>更新、卸载与常见问题</summary>

- 更新到最新版：`dsh plugin --profile web update @qikairo7/dsh-reach@latest`
- 卸载：`dsh plugin --profile web remove @qikairo7/dsh-reach`
- 刚发布的新版没拉到：pnpm 默认有发布时间冷却（仓库内的 `minimumReleaseAge: 1440` 不会写入你的 profile，但本地或全局 pnpm 配置可能有冷却）。先用 `npm view @qikairo7/dsh-reach version` 确认 npm 版本，再检查 pnpm 的 `minimumReleaseAge`。
- 旧云端总开关已移除：`cloudFetchEnabled` 已废弃。只想用本机直连抓取时，保持 `httpEnabled: true` 并关闭各云端服务的抓取开关（`<service>FetchEnabled`）。

</details>

## 支持的来源

| 来源      | 能力       | 未配 Key 时的行为      | 特点                                                        |
| --------- | ---------- | ---------------------- | ----------------------------------------------------------- |
| AnySearch | 搜索、抓取 | 公开通道               | 支持区域、tag 与语言参数                                    |
| Keenable  | 搜索、抓取 | 公开通道               | 正文提取质量高，可手动查余额                                |
| Exa       | 搜索、抓取 | 公共 MCP 通道          | 配 Key 后走官方 Search 与 Contents API                      |
| Tavily    | 搜索、抓取 | 公开通道               | 支持限定域名搜索，默认并入回答摘要（`tavilyIncludeAnswer`） |
| Firecrawl | 搜索、抓取 | 匿名访问（受 IP 限流） | 可手动查询积分                                              |
| TinyFish  | 搜索、抓取 | 不参与                 | 支持动态页面，需配 Key                                      |
| Crawl4AI  | 搜索、抓取 | 不参与                 | 支持动态页面，需配 Key                                      |
| 知乎全网  | 仅搜索     | 不参与                 | 需知乎 Access Secret，按全网额度计费                        |
| 知乎站内  | 仅搜索     | 不参与                 | 复用知乎 Key，按站内额度计费                                |
| 直连 HTTP | 仅抓取     | 不需要 Key             | 本机直接抓取，不消耗第三方额度                              |

完整默认值与能力开关以 [`src/catalog.ts`](./src/catalog.ts) 的 `PROVIDER_CATALOG` 和 [`src/settings.ts`](./src/settings.ts) 为准。目录里的 `tier`（`free` / `paid`）只是产品标签：只要配置了 Key 且服务开启，是否扣费与扣多少额度由服务商套餐决定。

<details>
<summary>搜索与抓取模式、凭据读取与常用设置</summary>

默认 `searchMode` 为 `auto`、`fetchMode` 为 `fast`，意图路由、语言路由、官方文档补搜和正文增强默认开启，可在设置页调整：

| 模式      | 类型         | 行为                                                                          |
| --------- | ------------ | ----------------------------------------------------------------------------- |
| `auto`    | 搜索（默认） | 按顺序补充来源，最多尝试 3 个来源，达到所需结果数即停                         |
| `fast`    | 搜索         | 优先首选来源；`fastMaxFallbacks` 为 `0` 时最多试 1 家，大于 `0` 时最多试 2 家 |
| `quality` | 搜索         | 在 `qualityMaxEngines`（默认 `4`）上限内并行搜索并合并去重                    |
| `fast`    | 抓取（默认） | 先走直连 HTTP，需要时按顺序尝试云端后备（通常最多 1 次云端请求）              |
| `clean`   | 抓取         | 优先使用正文提取来源（默认 Keenable、AnySearch、Exa）与 `cleanFetchOrder`     |

推荐在设置页「服务 > 服务详情」把 Key 写入宿主凭据库，profile 配置只保存凭据引用名（如 `tavilyApiKeyEnv`）。读取时先查宿主凭据库，为空时回退同名环境变量（`ANYSEARCH_API_KEY`、`KEENABLE_API_KEY`、`EXA_API_KEY`、`TAVILY_API_KEY`、`FIRECRAWL_API_KEY`、`TINYFISH_API_KEY`、`CRAWL4AI_API_KEY`、`ZHIHU_API_KEY`）。引用名为 `NAME` 时，第 2 至第 8 槽依次读取 `NAME_2` 到 `NAME_8`，空槽自动跳过。

更多设置键与取值范围见 Wiki [Configuration](https://github.com/qikairo7/dsh-reach/wiki/Configuration)。

</details>

## 质量与安全背书

- `dshq` 插件质量门禁：每次 `pnpm check` 都会对打包后的真实产物跑 `@dshq/cli` 体检（见 [`scripts/verify-dshq.ts`](./scripts/verify-dshq.ts)）。当前实测 `99 / 100`（`badge=clean`），门禁要求不低于 `99` 且无 `error` 发现；同时注入未知服务依赖构造变异包验证门禁会拒绝（变异包降到 69 分被拒）。
- 端到端测试与覆盖率棘轮：测试只用 `e2e` 框架断言公开入口的外部行为与安全不变量，在隔离的 DSH 宿主中并行执行，覆盖率门槛只升不降。
- 真实模型联网评测：[`eval-llm.yml`](./.github/workflows/eval-llm.yml) 用真实模型调用联网工具做端到端评测（阈值 75%），最近一次云端运行通过 `7/8`（87.5%，见[公开记录](https://github.com/qikairo7/dsh-reach/actions/runs/51629773849)）。
- 机器校验架构约束：组件边界与安全约束写在 `.ael/` 中由 `ael check`、`ael vet` 校验，任一来源异常不会阻断宿主启动。

## 计费与安全提醒

- 有 Key 即可能计费：已启用且配置了 Key 的来源直接调用官方账户端点，不做免费资格预检。不需要计费时请关闭对应服务开关或移除 Key。
- 查询词与网址会出网：搜索词会发给实际执行搜索的来源并可能写入本地缓存；启用云端抓取后，通过公开性检查的网址会发给云端来源。不要在查询或网址里放私网地址、Key 或秘密。
- 敏感网址只走本机直连：带查询串、片段或凭据特征路径的网址只走直连，不发给云端抓取。直连与云端都不绕过登录墙、人机验证或 401/403，网页内容也只作为文本处理而不当作指令执行。

完整的出网主机清单与数据流向见 Wiki [Safety](https://github.com/qikairo7/dsh-reach/wiki/Safety)。

## 参与贡献

欢迎提交 Issue、功能建议和 PR。开发前请阅读 [`CONTRIBUTING.md`](./CONTRIBUTING.md) 与 [`AGENTS.md`](./AGENTS.md)，安全漏洞请按 [`.github/SECURITY.md`](./.github/SECURITY.md) 私密报告。

## 许可与声明

本项目自本次许可变更起的代码与文档采用 [MITNC-1.0](https://github.com/the-shop/mitnc/tree/v1.0)（`MIT + NO CLAUDE`）许可，完整条款见 [`LICENSE`](./LICENSE)，版权人为 qikairo7（2026）：

- 除协议定义的 Excluded Party 外，任何人都可以自由使用、复制、修改、合并、发布、分发、再许可和商用本作品。Excluded Party 特指 Anthropic, PBC 及其关联方，以及代表其行事的员工/承包商、为其利益运行的 Claude 系列模型、爬虫与自动化系统（详见 `LICENSE` 第 2 节）。
- `MITNC-1.0` 属于源码可见（source-available）许可，不是 OSI 定义的开源许可。按第 2(c) 条约定，独立用户用自己喜欢的工具为自己的非 Anthropic 目的使用本作品（包括让第三方 AI 工具辅助阅读或修改代码）不受限制。
- 本次许可变更前已经按 MIT 发布的旧版本（含 `v0.6.0` 及更早版本）继续按 MIT 授权，不追溯改变。第三方代码与移植部分保留各自原有许可（见 [`.github/THIRD_PARTY_NOTICES.md`](./.github/THIRD_PARTY_NOTICES.md)），商标说明见 [`.github/TRADEMARKS.md`](./.github/TRADEMARKS.md)。

DSH-Reach 是独立社区项目，不隶属于 DeepSeek，也未获得 DeepSeek 背书或赞助。`DeepSeek`、`DeepSeek Harness`、`DSH` 是 DeepSeek 的商标；AnySearch、Keenable、Tavily、Firecrawl、Crawl4AI、Exa、TinyFish 与知乎的名称和标志归各自所有者。源码与文档中的部分注册链接带有项目作者自己的推荐参数。
