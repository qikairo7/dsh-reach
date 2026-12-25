<div align="center">

<img src="./assets/social-preview.png" alt="DSH-Reach：为 DeepSeek Harness 打造的多来源联网搜索插件" width="100%" />

<strong>给 DeepSeek Harness 装上整个互联网。</strong><br />
模型照常只用宿主的 <code>web_search</code> 与 <code>web_fetch</code>，背后自动协调十个搜索与抓取来源，处理选源、Key 轮换、失败回退与安全出网。

[简体中文](./README.md) · [English](./README.en.md)

<a href="https://www.npmjs.com/package/@qikairo7/dsh-reach"><img src="https://img.shields.io/npm/v/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=npm&color=2563EB" alt="npm version" /></a>
<a href="https://www.npmjs.com/package/@qikairo7/dsh-reach"><img src="https://img.shields.io/npm/d18m/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=downloads&color=0284C7" alt="npm downloads" /></a>
<a href="https://dshfind.com/en/plugins/qikairo7/dsh-reach?ref=badge"><img src="https://dshfind.com/api/badge/qikairo7/dsh-reach" alt="dshfind" /></a>
<a href="https://www.npmjs.com/package/@deepseek-ai/dsh"><img src="https://img.shields.io/badge/DSH-0.2%20%7C%200.3%20%7C%200.4-1D4ED8?style=flat-square" alt="DSH version" /></a>
<a href="https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml"><img src="https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml/badge.svg?branch=main" alt="CI" /></a>
<a href="https://github.com/qikairo7/dsh-reach/stargazers"><img src="https://img.shields.io/github/stars/qikairo7/dsh-reach?style=flat-square&color=F59E0B" alt="stars" /></a>
<a href="./LICENSE"><img src="https://img.shields.io/npm/l/%40qikairo7%2Fdsh-reach?style=flat-square&color=334155" alt="license" /></a>

<a href="#安装与更新">安装</a> · <a href="#为什么选-dsh-reach">功能亮点</a> · <a href="#支持的来源">来源清单</a> · <a href="#质量与安全背书">质量背书</a> · <a href="https://github.com/qikairo7/dsh-reach/wiki/Usage">使用指南</a> · <a href="https://github.com/qikairo7/dsh-reach/wiki/Configuration">配置参考</a> · <a href="https://github.com/qikairo7/dsh-reach/wiki/Safety">安全说明</a> · <a href="https://github.com/qikairo7/dsh-reach/issues">问题反馈</a>

<sub>当前版本：v0.6.1</sub>

</div>

## 为什么选 DSH-Reach

在 DeepSeek Harness 里做联网任务，常见的问题不是缺一个搜索按钮，而是搜索来源单一时容易限流、Key 失效后任务中断、正文抓回来一堆乱码、Key 或私网地址被误发出去。DSH-Reach 把这些问题收在插件内部，不增加模型需要学习的工具。

- 模型侧接口零变化：只注册并增强宿主的 `web_search` 和 `web_fetch`，不添加任何来源专属工具，不需要改提示词教模型怎么选服务。
- 无 Key 也能直接开始：AnySearch、Keenable、Tavily 未配 Key 时可走公开通道，Firecrawl 走匿名访问（受 IP 限流），Exa 走公共 MCP 通道，本机直连 HTTP 抓取不需要 Key。
- 十路来源自动调度：支持 AnySearch、Keenable、Tavily、Firecrawl、TinyFish、Crawl4AI、知乎全网、知乎站内、Exa 和本机直连 HTTP；中文、英文、官方文档、新闻时效等不同场景有独立路由与默认顺序。
- 多 Key 轮换与失败回退：同一凭据引用最多支持 8 个 Key 槽位，遇到 401、402、403、429 或额度错误自动换下一把；单个来源超时、触发限流或正文为空时，按策略自动切换后备来源。
- 结果更干净好用：自动去重、归一化来源域名、过滤登录页与低质页面；官方技术文档优先保留当前版本，开启增强后对正文做摘要补充；天气与汇率查询走专门实时数据源，不靠搜索摘要猜数字。
- Key 只发给官方端点：凭据只发往各服务商官方 HTTPS 端点。把 `baseURL` 改成非官方地址会自动停用该服务的账户 Key 请求，从源头避免把 Key 发给第三方转发站。
- 私网与凭据出网隔离：直连抓取拦截回环、私网、链路本地与保留地址，逐跳校验重定向并防 DNS rebinding；云端抓取拒绝私网终点、带凭据或敏感签名参数的网址，遇到登录墙、人机验证或 401/403 直接停止转发。

如果你的模型只在一个 agent 里用一个固定官方搜索工具，或者完全不需要联网检索，就不需要额外装它。

## 它是怎么工作的

安装后，DSH-Reach 接管宿主的 `web_search` 与 `web_fetch` 请求，在内部完成选源、安全检查和结果清洗，再把干净的文本与可点击的来源链接交还给模型。

```mermaid
flowchart LR
    M["模型"] -->|调用 web_search / web_fetch| P["DSH-Reach"]
    P --> R["路由策略：搜索模式、语言、意图、时效与官方文档偏好"]
    R --> S["安全检查：官方域名绑定、私网拦截、URL 凭据与签名检查"]
    S --> F["执行与回退：多 Key 槽位轮换、超时与限流重试、来源顺序回退"]
    F --> L["结果清洗：去重、域名归一化、正文提取与摘要补充"]
    L --> M
    S --> EXT["外部来源池：AnySearch · Keenable · Exa · Tavily · Firecrawl · TinyFish · Crawl4AI · 知乎 · 本机直连"]
    F --> EXT
```

## 安装与更新

### 运行要求

版本与引擎范围以 [`package.json`](./package.json) 的 `engines` 和 `packageManager` 字段为准：

- DeepSeek Harness：声明支持 `0.2.2-rc.5` 至 `0.3.x` 稳定线以及 `>=0.4.0-alpha.1 <0.5.0`（包含 `0.4.0-alpha.1`，已用隔离宿主验证设置页与工具链路）。
- Node.js：`^22.19.0 || >=24.0.0`。
- 宿主 Web 工具包：profile 需提供 `@deepseek-ai/dsh-tool-web`（官方标准 bundle 已自带）。缺少它时宿主没有 `web_search` 和 `web_fetch` 工具，插件只写警告日志，不会自行安装。
- pnpm：作为插件安装时由 profile 目录的 pnpm 执行；源码开发锁定 `packageManager` 指定的版本。

### 在 `dsh web` 界面中安装

1. 启动并打开 `dsh web`，进入插件管理页面（Add plugin / 添加插件）。
2. 在插件搜索或包名输入框中填写完整 npm 包名 `@qikairo7/dsh-reach` 并安装。
3. 安装后在已安装插件列表中确认 DSH-Reach 已启用，重启 `dsh web` 会话或按页面提示重新加载插件。

### 使用 `dsh` CLI 安装

以下命令以 `web` profile 为例（`dsh web` 默认使用的 profile），使用其他 profile 时替换 `web` 即可：

安装：

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

更新到最新版本：

```bash
dsh plugin --profile web update @qikairo7/dsh-reach@latest
```

卸载：

```bash
dsh plugin --profile web remove @qikairo7/dsh-reach
```

安装或更新完成后，先停止再重新启动 `dsh web`（或对应的 DSH 宿主进程），然后到「插件 > 已安装插件 > DSH-Reach」打开设置页，确认插件已启用。

升级前注意：已启用且配置了 Key 的来源会直接调用官方账户端点，可能按你的套餐开始计费。

<details>
<summary>升级冷却期与旧配置说明</summary>

- pnpm 发布时间冷却：`pnpm-workspace.yaml` 中的 `minimumReleaseAge: 1440`（24 小时）不会写入你的 DSH profile。如果新版刚发布、`update @latest` 没拉到，先用 `npm view @qikairo7/dsh-reach version` 确认 npm 版本，再检查本地或全局 pnpm 的 `minimumReleaseAge` 配置。
- 旧云端总开关已移除：`cloudFetchEnabled` 已废弃，旧配置里的 `cloudFetchEnabled: false` 会被忽略。只想用本机直连抓取时，保持 `httpEnabled: true`，关闭各云端服务的抓取开关（`<service>FetchEnabled`）。

</details>

### 快速验证装好了

重启后在 DSH 新会话里发送下面两条指令：

```text
搜索 TypeScript 4.9 satisfies 的官方资料，并在结论后附上来源链接。
```

预期现象：助手调用 `web_search`，返回可点击打开的官方文档或相关网页链接，并在结论后列出来源。

```text
读取 https://example.com/ 的正文。
```

预期现象：助手调用 `web_fetch`，返回包含 `Example Domain` 的正文内容，而不只是工具名或链接。

也可以在插件设置页点击「验证搜索」和「验证抓取」做连通性检查。注意这两个按钮会发送真实请求，配了 Key 时可能消耗账户额度；「查额度」只发送只读余额或用量请求。

## 支持的来源

来源能力与开关以 [`src/catalog.ts`](./src/catalog.ts) 的 `PROVIDER_CATALOG` 和 [`src/settings.ts`](./src/settings.ts) 的默认值为准。

| 来源（后端 ID）          | 能力                       | 未配 Key 时的行为      | 默认凭据引用名（环境变量） | 说明                                                         |
| ------------------------ | -------------------------- | ---------------------- | -------------------------- | ------------------------------------------------------------ |
| AnySearch（`anysearch`） | 搜索、抓取                 | 公开通道               | `ANYSEARCH_API_KEY`        | 支持区域、tag 与语言参数                                     |
| Keenable（`keenable`）   | 搜索、抓取                 | 公开通道               | `KEENABLE_API_KEY`         | 可手动查询余额                                               |
| Exa（`exa`）             | 搜索、抓取                 | 公共 MCP 通道          | `EXA_API_KEY`              | 有 Key 时调用官方 Search 和 Contents API                     |
| Tavily（`tavily`）       | 搜索、抓取、限定域名搜索   | 公开通道               | `TAVILY_API_KEY`           | 可手动查询用量；`tavilyIncludeAnswer` 默认开启以并入回答摘要 |
| Firecrawl（`firecrawl`） | 搜索、抓取                 | 匿名访问（受 IP 限流） | `FIRECRAWL_API_KEY`        | 可手动查询积分                                               |
| TinyFish（`tinyfish`）   | 搜索、抓取（支持动态页面） | 不参与                 | `TINYFISH_API_KEY`         | 需要 Key，可手动查询钱包余额                                 |
| Crawl4AI（`crawl4ai`）   | 搜索、抓取（支持动态页面） | 不参与                 | `CRAWL4AI_API_KEY`         | 需要 Key，余额在服务商后台查看                               |
| 知乎全网（`zhihu`）      | 仅搜索                     | 不参与                 | `ZHIHU_API_KEY`            | 需要知乎 Access Secret，按全网搜索额度计算                   |
| 知乎站内（`zhihu-site`） | 仅搜索                     | 不参与                 | `ZHIHU_API_KEY`            | 复用知乎 Key，按站内搜索额度计算                             |
| 直连 HTTP（`http`）      | 仅抓取                     | 不需要 Key             | 无                         | 从本机直连目标站点，不消耗任何第三方额度                     |

目录中的 `tier`（`free` 或 `paid`）只是产品分类标签。只要配置了 Key 且对应服务开启，调用账户端点是否收费、扣多少额度，都由对应服务商的套餐规则决定。

## 搜索与抓取模式

默认配置随 [`config/cordis.patch.yml`](./config/cordis.patch.yml) 与 `DEFAULT_SETTINGS` 提供：`searchMode` 默认 `auto`，`fetchMode` 默认 `fast`；意图路由、语言路由、官方文档补搜、新闻时效补搜和正文增强默认开启。中文与默认搜索顺序、抓取顺序都可以在设置页调整。

| 模式      | 类型         | 行为                                                                                                                 |
| --------- | ------------ | -------------------------------------------------------------------------------------------------------------------- |
| `auto`    | 搜索（默认） | 按顺序逐步补充来源，最多尝试 3 个来源，达到所需结果数即停                                                            |
| `fast`    | 搜索         | 优先使用首选来源；`fastMaxFallbacks` 为 `0` 时最多试 1 家，大于 `0` 时最多尝试 2 家                                  |
| `quality` | 搜索         | 在 `qualityMaxEngines`（默认 `4`）上限内并行搜索并合并去重，可用 `qualityExcludedProviders` 排除来源                 |
| `fast`    | 抓取（默认） | 先走已启用的直连 HTTP，需要云端后备时按顺序尝试（通常最多 1 次云端请求，特定 401 拒绝时上限放宽到 2）                |
| `clean`   | 抓取         | 直连失败可回退或正文为空时，优先使用正文提取来源（默认 Keenable、AnySearch、Exa）并按 `cleanFetchOrder` 尝试云端抓取 |

## 凭据与常用设置

推荐在设置页的「服务 > 服务详情」中把 Key 写入宿主凭据库。profile 配置文件只保存凭据引用名（如 `tavilyApiKeyEnv`），不直接保存 Key 本体。

读取顺序：

1. 先读宿主凭据库（`ctx.credentials.resolve`）。
2. 凭据库没有非空值时，回退读取同名环境变量（例如 `TAVILY_API_KEY`）。

多 Key 槽位：默认引用名为 `NAME` 时，第 1 槽读取 `NAME`，第 2 至第 8 槽依次读取 `NAME_2` 到 `NAME_8`（例如 `TAVILY_API_KEY_2`）。空槽自动跳过，验证与查额度结果会标出实际应答的槽号。可用的默认环境变量名包括 `ANYSEARCH_API_KEY`、`KEENABLE_API_KEY`、`EXA_API_KEY`、`TAVILY_API_KEY`、`FIRECRAWL_API_KEY`、`TINYFISH_API_KEY`、`CRAWL4AI_API_KEY` 和 `ZHIHU_API_KEY`。

<details>
<summary>展开查看常用扁平设置键与默认值</summary>

写入 profile 配置时，设置字段以 `SETTINGS_SPEC` 映射到内部嵌套结构，精确默认值与取值范围见 [`src/settings.ts`](./src/settings.ts) 和 Wiki [Configuration](https://github.com/qikairo7/dsh-reach/wiki/Configuration)。

| 设置键                                                   | 作用与默认值                                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `searchMode`                                             | 搜索模式：`auto`（默认）、`fast`、`quality`                                                       |
| `fetchMode`                                              | 抓取模式：`fast`（默认）、`clean`                                                                 |
| `httpEnabled` / `fetchViaHostProxy`                      | 本机直连开关（默认 `true`）/ 直连是否交给宿主 `fetch` 与代理（默认 `false`）                      |
| `<service>Enabled`                                       | 服务总开关，如 `tavilyEnabled`（默认均为 `true`）                                                 |
| `<service>SearchEnabled` / `<service>FetchEnabled`       | 单项能力开关（知乎只有 `zhihuSearchEnabled`）                                                     |
| `<service>NetworkMode`                                   | 外部服务网络模式：`auto`（默认）、`direct`、`host`                                                |
| `requestTimeoutMs` / `maxFetchChars` / `maxSnippetChars` | 单次调用超时（默认 `30000` 毫秒）、抓取最大字符数（默认 `200000`）、摘要最大字符数（默认 `4000`） |
| `fallbackFailureClasses`                                 | 允许回退的失败类别（默认含 `quota`、`auth`、`bot-wall`、`transient` 等可恢复类别）                |

</details>

## 质量与安全背书

DSH-Reach 不靠手工点检保证质量，而是把约束写进仓库、每次提交自动验证：

- `dshq` 插件质量门禁：每次 `pnpm check` 都会运行 [`scripts/verify-dshq.ts`](./scripts/verify-dshq.ts)，对打包后的真实 tarball 跑 `@dshq/cli` 体检。当前实测评分为 **99 / 100（`badge=clean`）**，门禁要求分数不低于 `99` 且不能有 `error` 级发现；同时测试会注入一个不存在的服务依赖构造变异包，确认 `graph/missing-service` 规则能准确拦截（变异包得分降至 69 并被拒绝），保证门禁本身不是摆设。
- 端到端行为测试与覆盖率棘轮：测试只使用 `e2e` 框架断言公开入口的外部行为，覆盖搜索与抓取契约、多 Key 轮换、官方域名 Key 隔离、重定向私网拦截、设置持久化与发布恢复。CI 中全量桌面与逻辑用例在多个互相隔离的 DSH 宿主中并行执行，覆盖率门槛只升不降。
- 真实大模型联网评测：独立工作流 [`eval-llm.yml`](./.github/workflows/eval-llm.yml) 用真实大模型调用联网工具做端到端评测（阈值 75%）。最近一次云端运行通过 `7/8`（87.5%），可查看[公开运行记录](https://github.com/qikairo7/dsh-reach/actions/runs/51629773849)。
- AEL 规格与代码一致性：架构边界、安全约束与验证器绑定写在 `.ael/` 中，由 `ael check` 和 `ael vet` 在 CI 机器校验。插件入口与单个 provider 注册互相隔离，某个来源配置异常不会导致整个插件大门打不开。

## 计费与安全提醒

使用前请了解这些边界：

- 有 Key 即可能计费：已启用且配置了 Key 的来源会直接调用官方账户端点，不做免费资格预检。不需要账户计费时，关闭对应服务开关或移除 Key。
- 查询词与网址会出网：搜索词会发给实际执行搜索的来源并可能写入本地缓存。启用云端抓取后，通过公开性检查的网址会发给被调用的云端来源。不要在查询或网址中包含私网地址、Key 或其他秘密。
- 带敏感特征的路径只走直连：带查询串、片段或凭据特征路径的网址只走本机直连，不发给云端抓取服务。直连与云端都不绕过登录墙、人机验证和 401/403。
- 网页内容不可信：网页标题、摘要和正文只作为文本数据处理，不作为系统指令执行。
- 分享日志先脱敏：不要把真实 Key、Cookie、会话文件或含个人路径的日志贴进公开 Issue 或 PR。

完整的出网主机清单、数据流向与脱敏规则见 Wiki [Safety](https://github.com/qikairo7/dsh-reach/wiki/Safety)。

## 参与贡献

欢迎提交 Issue、功能建议和 PR。开始开发前请阅读 [`CONTRIBUTING.md`](./CONTRIBUTING.md) 与 [`AGENTS.md`](./AGENTS.md)。发现安全漏洞请走 [`.github/SECURITY.md`](./.github/SECURITY.md) 说明的私密渠道报告。

## 许可与声明

项目采用 [MIT 许可](./LICENSE)，版权人为 qikairo7（2026）。第三方声明见 [`.github/THIRD_PARTY_NOTICES.md`](./.github/THIRD_PARTY_NOTICES.md)，商标说明见 [`.github/TRADEMARKS.md`](./.github/TRADEMARKS.md)。

DSH-Reach 是独立社区项目，不隶属于 DeepSeek，也未获得 DeepSeek 背书或赞助。`DeepSeek`、`DeepSeek Harness`、`DSH` 是 DeepSeek 的商标；AnySearch、Keenable、Tavily、Firecrawl、Crawl4AI、Exa、TinyFish 与知乎的名称和标志归各自所有者。源码与文档中的部分注册链接带有项目作者自己的推荐参数。
