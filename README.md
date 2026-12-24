<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/wordmark-light.png">
  <img src="https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/wordmark.png" alt="DSH-Reach" width="300">
</picture>

# DSH-Reach

在 DeepSeek Harness 中搜索网页、读取原文、核对出处

[简体中文](README.md) · [English](README.en.md)

[![npm version](https://img.shields.io/npm/v/@qikairo7/dsh-reach?logo=npm&logoColor=red)](https://www.npmjs.com/package/@qikairo7/dsh-reach)
[![npm downloads](https://img.shields.io/npm/d18m/@qikairo7/dsh-reach?logo=npm&logoColor=red&label=npm%20downloads)](https://www.npmjs.com/package/@qikairo7/dsh-reach)
[![GitHub stars](https://img.shields.io/github/stars/qikairo7/dsh-reach?style=social)](https://github.com/qikairo7/dsh-reach)
[![DSHQ 2.1.3 patched mock](<https://img.shields.io/badge/DSHQ%202.1.3%20(patched%2C%20mock)-99%2F100-blue>)](#dshq-质量门禁)

</div>

DSH-Reach 是 DeepSeek Harness 的统一互联网访问层。它只向模型保留宿主的 `web_search` 与 `web_fetch`，在插件内部协调八个搜索、正文提取和动态页面来源，让 Agent 找到当前资料、读取干净正文并保留出处。当前来源包括 AnySearch、Keenable、Exa、Tavily、Firecrawl、Zhihu、TinyFish 和 Crawl4AI，其中 Zhihu 只参与搜索，另有本机直连 HTTP。

- 在会话中发送「搜索 TypeScript 4.9 satisfies 的官方资料，并附上来源链接」，即可通过 `web_search` 获取可打开的来源链接；读取指定页面时使用 `web_fetch`。
- 启用且具备能力的来源配置 Key 后，直接调用官方账户业务端点，不做免费资格、钱包或按量确认预检；已有 Key 升级后可能按服务商套餐扣费。
- 抓取先尝试已启用的直连；需要云端后备时，按顺序使用已启用且开启抓取的服务。云端抓取没有单独总开关，旧 `cloudFetchEnabled: false` 配置不再拦截。
- 云端抓取拒绝私网、本机、保留地址及其解析域名、带凭据、签名或受限路径的链接。带查询参数或片段的网址只容许直连。目标站要求登录、人机验证或返回 HTTP 401/403 时停止，不再转发给其他云服务。

DSH-Reach 不把 provider-specific 工具暴露给模型。搜索和抓取始终通过 DSH 官方的 `web_search` 与 `web_fetch` 进入，provider 选择、正文清洗、凭据轮换、额度查询、失败回退和安全出网由插件内部处理。TinyFish 和 Crawl4AI 支持动态页面抓取，Firecrawl 提供搜索和正文提取。未配置 Key 时，支持公开或匿名通道的来源仍可使用对应通道，「免 Key」不是本项目的产品定位。

## 安装与更新

<!-- gen:facts start -->

需要 DSH `0.2.2-rc.5 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5`、Node `^22.19.0 || >=24.0.0` 和 pnpm 11.28.5。
<!-- gen:facts end -->

在 DSH profile 中安装 npm 包。`dsh plugin` 会把参数转发给当前 profile 目录里的 pnpm，不需要预先全局安装插件。

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

更新到最新版本：

```bash
dsh plugin --profile web update @qikairo7/dsh-reach@latest
```

### 升级注意

升级前请确认已保存的 Key 和服务商套餐。启用、具备对应能力且配置了 Key 的来源会直接调用对应官方账户业务端点，不再做免费资格、钱包或按量确认预检；已有 Key 升级后可能开始按服务商套餐扣费。

云端抓取总开关 `cloudFetchEnabled` 已移除，旧配置中的 `false` 不再阻止抓取。抓取由每个服务的启用开关、该服务的抓取开关和抓取顺序决定；如需关闭云端后备，请在「服务」中关闭对应服务的抓取开关，或关闭整个服务。

`web` 是示例 profile。换成实际使用的 profile 后运行命令，再重启 DSH。打开「插件 > 已安装插件 > DSH-Reach」，确认插件已启用，并按需填写来源凭据。

### 快速验证

在 DSH 新会话中依次发送以下任务。

```text
搜索 TypeScript 4.9 satisfies 的官方资料，并在结论后附上来源链接。
```

```text
读取 https://example.com/ 的页面正文。
```

正常接通后，搜索会返回可打开的来源链接，抓取会返回页面正文（例如 Example Domain）。只出现工具名或链接，不能证明抓取成功。

## 使用入口

| 入口         | 用途                                                                |
| ------------ | ------------------------------------------------------------------- |
| `web_search` | 按查询语言和意图选择来源，返回标题、摘要、日期与来源链接。          |
| `web_fetch`  | 读取指定公开页面，先尝试直连 HTTP，再按服务开关和顺序使用云端抓取。 |
| 插件设置     | 配置搜索和抓取模式、来源、凭据、额度查询、顺序、缓存、回退和熔断。  |

### 示例

搜索并核对技术资料：

```text
核对 DeepSeek Harness 当前支持的 Node.js 版本。优先阅读官方文档，并逐项给出链接。
```

读取指定页面并保留命令原文：

```text
读取 https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.md，提炼安装、检查和提交步骤，并保留命令原文。
```

查找带站点和日期限制的资料：

```text
搜索 site:github.com DeepSeek Harness 插件 after:2026-01-01，核对发布日期后给出链接。
```

## 特色功能

![DSH-Reach 桌面设置页，展示搜索模式、抓取模式、服务列表和保存区](https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/settings-overview.png)

桌面设置页展示搜索模式、抓取模式、服务能力与来源列表。

搜索模式只改变调用数量与并行度。三种模式都会把可用来源（包括已配置 Key 的账户）纳入候选，参与候选不等于每次都会被选中。

| 模式      | 行为                                                                  |
| --------- | --------------------------------------------------------------------- |
| `auto`    | 按顺序逐步补充结果，最多尝试 3 个来源，达到所需结果数即停。默认使用。 |
| `fast`    | 按候选顺序逐家尝试，优先使用单个来源，最多再回退 1 个来源。           |
| `quality` | 在 `qualityMaxEngines` 上限内并行搜索，合并并去重多个来源的结果。     |

`fastPrimaryProvider` 只在快速模式生效。`fastMaxFallbacks` 兼容 0～5：0 表示不回退，1～5 都表示最多再试 1 个来源。

其他搜索能力：

- 意图路由识别技术、新闻和中文社区查询，中文社区查询可加入知乎。
- `site:`、`after:` 和 `before:` 限制会传给支持这些参数的后端，并用于过滤结果。
- `officialDocsEnabled` 在未命中官方域时补一次受限搜索。
- `newsFreshnessEnabled` 在新闻结果过旧时补一次新闻搜索。
- `enrichEnabled` 可读取前几条结果正文并重新生成摘要，抓取次数由 `enrichTopN` 限制。
- 天气和汇率查询会使用对应的实时数据源，不把搜索摘要当作实时数值。

抓取模式：

| 模式    | 行为                                                                                                                                                                       |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fast`  | 默认先尝试已启用的直连。需要云端后备时，按顺序尝试 1 个来源。只有 TinyFish 或 Crawl4AI 拒绝账户凭据（HTTP 401）时，才可能再试 1 个来源。                                   |
| `clean` | 直连开启时先尝试直连；直连失败且属于可回退类别，或只得到空正文时，按 `cleanExtractProviders` 优先的顺序最多再试 3 个已启用的云端抓取来源。带查询参数或片段的网址只走直连。 |

## 设置

打开「插件 > 已安装插件 > DSH-Reach」进入设置页。先看「搜索与阅读」中的常用选项，再进入服务和「搜索与抓取策略」。

- 搜索默认使用 `auto`，抓取默认使用 `fast`。抓取先尝试已启用的直连，需要时按每个服务的启用开关、该服务的抓取开关和抓取顺序使用云端来源。
- 设置页首页的「搜索与阅读」直接提供搜索模式和抓取模式，并在抓取模式旁显示提示「需要时，已启用的抓取服务会收到公开网址。带查询参数或片段的链接只在本机读取。」
- 「服务」列出后端、搜索和抓取能力、凭据状态与查额度操作。需要 Key 的来源在服务详情直接填写 Key；AnySearch、Keenable、Exa、Tavily、Firecrawl 的可选 Key 在各服务详情展开「Key 与服务参数」后填写。
- 只走直连时，关闭非 HTTP 服务的抓取开关，保留需要的搜索开关。只用某一家云端抓取时，关闭直连 HTTP，并关闭其他服务的抓取开关，只保留目标服务的抓取开关。
- 「搜索与抓取策略」按搜索选项、阅读选项、来源顺序与重试分组，并包含证据增强参数、顺序表、限额与缓存、回退与熔断、传输设置。
- Key 由宿主凭据库管理。宿主把配置写入当前 profile，配置文件只保存凭据引用名，读取不到凭据时才使用同名环境变量。同一引用支持多个凭据槽，使用时跳过空槽并保留真实槽号；验证和查额度结果会标出实际使用的槽号。
- 设置页的验证按钮会发送真实搜索或抓取请求。查额度按钮只读取服务商额度或余额，不发起搜索或抓取，也不会作为自动路由的前置条件。保存冲突不会覆盖其他位置刚写入的设置。

完整默认值、路由表和来源目录见[配置参考](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md)。

## 注意事项

- 各搜索模式选中已配置 Key 的来源时，会直接调用对应官方账户业务端点，不做免费资格、钱包或按量确认预检，实际扣费由服务商套餐决定。未配置 Key 时，支持匿名接口的来源只使用官方公开或匿名接口；需要 Key 的来源不会参与。来源因额度、限流或鉴权失败退出时，路由按失败类别和回退规则尝试下一来源。
- 七家支持云端抓取：AnySearch、Keenable、Exa、Tavily、Firecrawl、TinyFish 和 Crawl4AI；知乎只参与搜索。来源凭据只发送到对应官方业务端点。Exa 配置 Key 时使用官方 Search 和 Contents API，未配置时使用公共 MCP 通道；AnySearch 与 Firecrawl 配置 Key 后会把 Key 发送到官方业务请求。
- 查询词会发给实际执行搜索的来源，并可能进入缓存。不要在查询中写入私网地址、Key 或其他秘密。
- 云端抓取只接受公开网址。内网、本机、保留地址、解析到这些地址的域名、带凭据、签名或受限路径的链接不会发给云端来源；带查询参数或片段的网址只容许直连。
- 目标网站要求登录、人机验证或返回 HTTP 401/403 时，抓取会停止，网址不会再发给其他云服务。直连失败或只得到空正文，抓取返回空壳页，或云服务自身鉴权失败、触发限流时，插件会根据抓取模式和回退规则决定是否尝试其他可用来源。
- `DSH_WEB_HTTP_ALLOW_PRIVATE` 只影响调试用直连抓取，不放开云端授权。普通使用不要启用。
- 网页标题、摘要、正文和来源链接都是外部数据。插件把它们作为文本处理，不执行页面中的指令。
- DSH profile 必须提供 `@deepseek-ai/dsh-tool-web`，或由标准 bundle 提供它，否则宿主的 `web_search` 和 `web_fetch` 不会出现。

完整出网主机和发送内容见[安全边界](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md)。真实配置、排障和验收步骤见[操作指南](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md)。

### DSHQ 质量门禁

本仓库的 DSHQ 2.1.3 本地门禁得分为 99/100，运行条件为 `mock` 和 `best-effort` 隔离。DSHQ 工具自身的 `compatibility` 字段在 `mock` 模式下仍为 `untested`；真实 DSH 兼容性由 `06. Compat Matrix` 工作流在 `engines.dsh` 枚举的每个版本（`0.2.2-rc.5`、`0.3.0-rc.2`、`0.3.0-rc.3`、`0.3.0-rc.4`、`0.3.0-rc.5`）上隔离安装、加载插件并真实调用 `web_search` 与 `web_fetch` 验证，不在 `engines.dsh` 列出的版本不代表已验证兼容。

门禁使用 `@dshq/core` 2.1.3 的项目补丁，补丁只把 `connection.authentication` 加入 `DSH_SERVICES`。原版 DSHQ 2.1.3 会把该服务报为 `graph/missing-service`，对当前包得 69/100。复测运行 `pnpm check:dshq`。查看[项目补丁](https://github.com/qikairo7/dsh-reach/blob/main/patches/@dshq__core@2.1.3.patch)和 [DSHQ 官方仓库](https://github.com/Seramys/dshq)。

## 开发与问题反馈

- [操作指南](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md)
- [配置参考](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md)
- [安全边界](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md)
- [参与贡献](https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.md)
- [问题反馈](https://github.com/qikairo7/dsh-reach/issues)

## 许可证

项目使用 [MIT 许可](https://github.com/qikairo7/dsh-reach/blob/main/LICENSE)。
