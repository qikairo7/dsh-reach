<div align="center">

<img src="./assets/icon.png" alt="DSH-Reach 图标" width="72" />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/wordmark-light.png" />
  <img src="./assets/wordmark.png" alt="DSH-Reach" width="340" />
</picture>

# DSH-Reach

DeepSeek Harness 的统一互联网访问层：只向模型暴露宿主的 `web_search` 与 `web_fetch`，在插件内部协调多来源搜索、正文读取、凭据轮换、失败回退与安全出网。

[简体中文](README.md) · [English](README.en.md)

[![CI](https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml/badge.svg)](https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml)
[![npm version](https://img.shields.io/npm/v/%40qikairo7%2Fdsh-reach?logo=npm&logoColor=white)](https://www.npmjs.com/package/@qikairo7/dsh-reach)
[![license](https://img.shields.io/npm/l/%40qikairo7%2Fdsh-reach)](./LICENSE)

</div>

当前版本：v0.6.1

## 它能做什么

DSH-Reach 是 DeepSeek Harness（DSH）的搜索与抓取插件。安装后，模型只看到 DSH 自带的 `web_search` 和 `web_fetch` 两个工具，具体调用哪家服务、用哪把 Key、失败后换谁、网页正文怎么清洗，都由插件在内部处理。

- 只暴露两个工具：不注册任何来源专属工具，模型侧接口保持干净稳定。
- 自动选源与失败回退：按查询语言、意图和顺序表挑选已启用的来源；遇到限流、鉴权失败或超时等可恢复错误时，按配置回退到其他可用来源。
- 无 Key 也能开箱使用：AnySearch、Keenable、Tavily 在未配 Key 时走公开通道，Firecrawl 走匿名访问（受 IP 限流），Exa 走公共 MCP 通道；本机直连 HTTP 抓取不需要 Key。
- 多 Key 槽位与轮换：同一凭据引用最多支持 8 个槽位，遇到鉴权或额度错误时自动换下一把 Key；触发限流的 Key 会短暂休息。
- 凭据只去官方端点：Key 保存在宿主凭据库或环境变量中，只发往对应来源的官方 HTTPS 业务端点。把某服务的 `baseURL` 改成非官方地址会停用该服务的账户 Key 请求。
- 私网与凭据隔离：直连抓取拦截私网、回环、保留地址、带用户名密码的 URL，并逐跳校验重定向。云端抓取拦截私网终点、凭据或签名参数、查询串与片段、受限路径；遇到登录墙、人机验证或 HTTP 401/403 时停止转发给云端。
- 实时天气与汇率：天气和汇率查询走专门实时数据源，不把搜索摘要当作实时数值（会按查询向 `open-meteo.com`、`open.er-api.com`、`frankfurter.app` 等公开接口发送城市或币种代码）。

### 来源清单

下表按 [`src/catalog.ts`](./src/catalog.ts) 的 `PROVIDER_CATALOG` 整理，配置键名以 [`src/settings.ts`](./src/settings.ts) 的 `DEFAULT_SETTINGS` 和 `SETTINGS_SPEC` 为准。注意：有 Key 走账户端点可能计费，未配 Key 的部分来源有公开或匿名通道。

| 来源（后端 ID）          | 能力                       | 目录 `tier` | 未配 Key 行为          | 默认凭据引用名（环境变量）      | 来源说明                                             |
| ------------------------ | -------------------------- | ----------- | ---------------------- | ------------------------------- | ---------------------------------------------------- |
| AnySearch（`anysearch`） | 搜索、抓取                 | `free`      | 公开通道               | `ANYSEARCH_API_KEY`             | 支持区域、tag、语言参数                              |
| Keenable（`keenable`）   | 搜索、抓取                 | `free`      | 公开通道               | `KEENABLE_API_KEY`              | 支持手动查余额                                       |
| Tavily（`tavily`）       | 搜索、抓取、限定域名搜索   | `paid`      | 公开通道               | `TAVILY_API_KEY`                | 支持手动查用量；`tavilyIncludeAnswer` 可并入回答摘要 |
| Firecrawl（`firecrawl`） | 搜索、抓取                 | `paid`      | 匿名访问（受 IP 限流） | `FIRECRAWL_API_KEY`             | 支持手动查积分                                       |
| TinyFish（`tinyfish`）   | 搜索、抓取（支持动态页面） | `paid`      | 不参与                 | `TINYFISH_API_KEY`              | 需要 Key，可手动查钱包余额                           |
| Crawl4AI（`crawl4ai`）   | 搜索、抓取（支持动态页面） | `paid`      | 不参与                 | `CRAWL4AI_API_KEY`              | 需要 Key，余额在服务商后台查看                       |
| 知乎全网（`zhihu`）      | 仅搜索                     | `free`      | 不参与                 | `ZHIHU_API_KEY`                 | 需要知乎 Access Secret，按全网额度计算               |
| 知乎站内（`zhihu-site`） | 仅搜索                     | `free`      | 不参与                 | `ZHIHU_API_KEY`（复用知乎配置） | 复用知乎 Key，按站内搜索额度计算                     |
| Exa（`exa`）             | 搜索、抓取                 | `free`      | 公共 MCP 通道          | `EXA_API_KEY`                   | 有 Key 时调用官方 Search 和 Contents API             |
| 直连 HTTP（`http`）      | 仅抓取                     | `free`      | 不需要 Key             | 无                              | 从本机直连目标站点，不消耗第三方额度                 |

目录中的 `tier` 是产品分类标签，不等于「未配 Key 的公开通道是否收费」或「配了 Key 一定不会扣费」。实际扣费由服务商账户套餐与官方规则决定。

### 默认搜索与抓取策略

插件随包配置见 [`config/cordis.patch.yml`](./config/cordis.patch.yml)，运行时解析默认值见 `src/settings.ts` 的 `DEFAULT_SETTINGS`。`searchMode` 默认 `auto`，`fetchMode` 默认 `fast`，意图路由、语言路由、官方文档补搜、新闻时效补搜与正文增强默认开启。

| 模式      | 类型         | 行为                                                                                                  |
| --------- | ------------ | ----------------------------------------------------------------------------------------------------- |
| `auto`    | 搜索（默认） | 按顺序逐步补充来源，最多尝试 3 个来源，达到所需结果数即停                                             |
| `fast`    | 搜索         | 优先使用单个来源；`fastMaxFallbacks` 为 `0` 时只试 1 家，为 `1` 至 `5` 时最多再试 1 个来源            |
| `quality` | 搜索         | 在 `qualityMaxEngines`（默认 `4`）上限内并行搜索并合并去重，可用 `qualityExcludedProviders` 排除来源  |
| `fast`    | 抓取（默认） | 先走已启用的直连 HTTP，需要云端后备时按顺序尝试（通常最多 1 次云端请求，特定 401 拒绝时上限放宽到 2） |
| `clean`   | 抓取         | 直连失败可回退或正文为空时，优先用正文提取来源并按 `cleanFetchOrder` 尝试云端抓取                     |

来源顺序、开关、超时、缓存与熔断都可以在设置页调整。字段的精确默认值和范围以 `src/settings.ts` 为准，详细说明见 Wiki [Configuration](https://github.com/qikairo7/dsh-reach/wiki/Configuration)。

## 运行要求

兼容范围以 [`package.json`](./package.json) 的 `engines` 和 `packageManager` 字段为准。安装前可在仓库根目录运行以下命令查看当前声明：

```bash
node -p "require('./package.json').engines"
```

- DSH：当前声明覆盖 `0.2.2-rc.5` 至 `0.3.x` 区间（含 `0.3.0-rc.2` 至 `0.3.0-rc.4`）；项目持续验证 DSH 0.3.x 与 0.4.0-alpha.1。0.4.0-alpha.1 的正式支持范围以合并进 `package.json` 的 `engines.dsh` 为准。
- Node.js：当前声明为 `^22.19.0 || >=24.0.0`。
- pnpm：仓库开发锁定 `packageManager` 声明的版本（当前 `11.28.5`）；作为插件安装时，`dsh plugin` 会使用 profile 目录的 pnpm。
- 宿主 Web 工具包：DSH profile 必须提供 `@deepseek-ai/dsh-tool-web`（标准 bundle 已带，也可在 profile 中直接声明）。缺少它时宿主不会出现 `web_search` 和 `web_fetch`，插件只在日志中警告，不会自行安装。

## 安装与更新

`dsh plugin` 会把参数原样转发给目标 profile 目录里的 pnpm，不需要全局安装插件。下面以 `web` profile 为例（也是 `dsh web` 使用的默认 profile）；如果使用其他 profile，请替换命令里的 `web`。

安装插件：

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

更新到最新版本：

```bash
dsh plugin --profile web update @qikairo7/dsh-reach@latest
```

卸载插件：

```bash
dsh plugin --profile web remove @qikairo7/dsh-reach
```

安装或更新完成后，重启 DSH（使用 `dsh web` 时，先停止再重新启动该进程）。启动后打开「插件 > 已安装插件 > DSH-Reach」进入设置页，确认插件已启用，再按需配置服务开关和 Key。

升级前请检查已保存的 Key：升级后已启用且配置了 Key 的来源会直接调用官方账户端点，可能开始按套餐扣费。

### 升级与排障提示

- pnpm 发布冷却期：本仓库 `pnpm-workspace.yaml` 配置了 `minimumReleaseAge: 1440`（24 小时），但该配置不会写入你的 DSH profile。如果刚发布的新版执行 `update @latest` 没装上，先用 `npm view @qikairo7/dsh-reach version` 确认 npm 已发布该版本，再检查 profile 本地或全局 pnpm 的 `minimumReleaseAge` 配置。
- 旧云端总开关已移除：`cloudFetchEnabled` 已被移除，旧配置里的 `cloudFetchEnabled: false` 会被忽略。想只用本机直连抓取时，保留 `httpEnabled: true`，并关闭各云端服务的「抓取」开关（`<service>FetchEnabled`），保留需要的搜索开关。

## 快速验证

重启 DSH 后，在新会话里依次发送下面两条指令：

```text
搜索 TypeScript 4.9 satisfies 的官方资料，并在结论后附上来源链接。
```

预期现象：助手调用 `web_search`，返回可点击打开的官方文档或相关网页链接，并在结论后列出来源。

```text
读取 https://example.com/ 的正文。
```

预期现象：助手调用 `web_fetch`，返回包含 `Example Domain` 的页面正文，而不只是工具名或链接。

也可以在设置页点击「验证搜索」「验证抓取」做连通性检查。注意验证按钮会发送真实请求，配置了 Key 时可能消耗账户额度；「查额度」只发送只读余额或用量请求。

## 凭据与配置速览

推荐在设置页的「服务 > 服务详情」里把 Key 写入宿主凭据库。profile 配置文件只保存凭据引用名（`*ApiKeyEnv` 字段，如 `tavilyApiKeyEnv`），不保存 Key 本体。读取顺序如下：

1. 先查宿主凭据库（`ctx.credentials.resolve`）。
2. 宿主凭据库没有非空值时，回退读取同名环境变量（如 `TAVILY_API_KEY`）。

各来源默认凭据引用名（也是默认可直接设置的环境变量名）：

- `ANYSEARCH_API_KEY`、`KEENABLE_API_KEY`、`EXA_API_KEY`、`TAVILY_API_KEY`、`FIRECRAWL_API_KEY`
- `TINYFISH_API_KEY`、`CRAWL4AI_API_KEY`、`ZHIHU_API_KEY`

多 Key 槽位规则：默认引用名为 `NAME` 时，第 1 槽读取 `NAME`，第 2 至第 8 槽依次读取 `NAME_2` 到 `NAME_8`（例如 `TAVILY_API_KEY_2`）。空槽会被跳过，验证与查额度结果会标出实际应答的槽号。

常用扁平设置键（写入 profile 配置或对应设置项）：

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

更多文档见 GitHub Wiki：

- [Usage](https://github.com/qikairo7/dsh-reach/wiki/Usage)：安装、升级、常用配置组合与排障
- [Configuration](https://github.com/qikairo7/dsh-reach/wiki/Configuration)：全部设置字段、凭据与路由规则
- [Safety](https://github.com/qikairo7/dsh-reach/wiki/Safety)：出网主机清单、私网隔离与凭据脱敏
- [Decisions](https://github.com/qikairo7/dsh-reach/wiki/Decisions)：架构与工程决策（ADR）

## 计费与安全提醒

使用前请了解以下边界：

- 有 Key 即可能计费：已启用、支持对应能力且配置了 Key 的来源会直接调用官方账户业务端点，不做免费资格或余额预检。升级前已保存的 Key 同样生效。不需要计费时，关闭对应服务开关或移除 Key。
- 查询词与网址会出网：搜索词会发给实际执行搜索的来源，并可能写入本地缓存。开启云端抓取后，通过公开性检查的网址会发给被调用的云端来源（同时开启服务总开关、该服务抓取开关，且轮到该来源）。查询或网址不要包含私网地址、Key 或其他秘密。
- 本机直连与私网隔离：直连 HTTP 默认校验公开 IP 并固定连接地址、逐跳校验重定向。带查询串、片段或凭据特征路径的网址只走直连，不发给云端。直连和云端都不绕过登录墙、人机验证与 401/403。调试变量 `DSH_WEB_HTTP_ALLOW_PRIVATE` 只放宽本机直连的私网检查，普通使用保持关闭。
- 网页内容不可信：网页标题、摘要和正文只作为文本数据处理，不作为系统指令执行。
- 分享日志先脱敏：不要把真实 Key、Cookie、会话文件或包含个人路径的日志贴进公开 Issue 或 PR。

完整出网主机与数据清单见 Wiki [Safety](https://github.com/qikairo7/dsh-reach/wiki/Safety)。

## 参与贡献

欢迎提交 Issue、功能建议与 PR。开始开发前请阅读 [`CONTRIBUTING.md`](./CONTRIBUTING.md) 和 [`AGENTS.md`](./AGENTS.md)。安全漏洞请走私密渠道报告，详见 [`.github/SECURITY.md`](./.github/SECURITY.md)。

## 许可与声明

项目采用 [MIT 许可](./LICENSE)，版权人为 qikairo7（2026）。第三方声明见 [`.github/THIRD_PARTY_NOTICES.md`](./.github/THIRD_PARTY_NOTICES.md)，商标说明见 [`.github/TRADEMARKS.md`](./.github/TRADEMARKS.md)。

DSH-Reach 是独立社区项目，不隶属于 DeepSeek，也未获得 DeepSeek 背书或赞助。`DeepSeek`、`DeepSeek Harness`、`DSH` 是 DeepSeek 的商标；AnySearch、Keenable、Tavily、Firecrawl、Crawl4AI、Exa、TinyFish 与知乎的名称和标志归各自所有者。源码与文档中的部分注册链接带有项目作者自己的推荐参数。
