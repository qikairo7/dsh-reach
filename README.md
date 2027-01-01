# DSH-Reach

[![DSH-Reach：为 DeepSeek Harness 打造的多来源联网搜索插件](./assets/social-preview.png)](./assets/social-preview.png)

DSH-Reach 是一个为 DeepSeek Harness（DSH）打造的多来源网页搜索与正文抓取插件，适合已经使用 DSH 或准备搭建可靠联网工作流的开发者。它让模型继续使用熟悉的 `web_search` 和 `web_fetch`，在后台完成来源选择、失败重试和结果清洗。

[![npm](https://img.shields.io/npm/v/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=npm&labelColor=0F172A&color=2563EB)](https://www.npmjs.com/package/@qikairo7/dsh-reach)
[![downloads](https://img.shields.io/npm/dm/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=downloads&labelColor=0F172A&color=2563EB)](https://www.npmjs.com/package/@qikairo7/dsh-reach)
[![Node](https://img.shields.io/badge/Node-%5E22.19.0%20%7C%7C%20%3E%3D24.0.0-2563EB?style=flat-square&labelColor=0F172A)](https://github.com/qikairo7/dsh-reach/blob/main/package.json)
[![DSH](https://img.shields.io/badge/DSH-compatibility-2563EB?style=flat-square&labelColor=0F172A)](https://github.com/qikairo7/dsh-reach/blob/main/package.json)
[![CI](https://img.shields.io/github/actions/workflow/status/qikairo7/dsh-reach/check.yml?branch=main&style=flat-square&label=CI&labelColor=0F172A&color=2563EB)](https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml)
[![dshq gate](https://img.shields.io/badge/dshq-%E2%89%A599%20gate-2563EB?style=flat-square&labelColor=0F172A)](https://github.com/qikairo7/dsh-reach/blob/main/scripts/verify-dshq.ts)
[![License: MIT](https://img.shields.io/badge/License-MIT-2563EB.svg)](./LICENSE)

简体中文 · [English](./README.en.md) · [更新日志](./CHANGELOG.md) · [Wiki 文档](https://github.com/qikairo7/dsh-reach/wiki)

## 它能做什么

- 保留 `web_search` 和 `web_fetch` 两个工具，不用给模型增加新工具，也不用重写提示词。
- 在一个插件中协调 AnySearch、Keenable、Exa、Tavily、Firecrawl、TinyFish、Crawl4AI、知乎和本机直连 HTTP。
- X（Twitter）作为独立来源接入 `web_search` 和 `web_fetch`：默认关闭。可在设置页的「X (Twitter)」服务卡片中分别开启 X 登录态（用于 `site:x.com` 搜索和读取帖子、长文）或 FxEmbed（免登录读取公开帖子和长文）。X Cookie 只发往 `x.com` 且不写入公共缓存；FxEmbed 只接收公开帖子 ID，不接收 Cookie。同时开启时先尝试 X 登录态，遇到可恢复故障时可退 FxEmbed，再按抓取策略回退其他公开提取来源；Cookie 未配置时不外发搜索词或登录态链接。详见[站点路由与数据去向](./docs/native-web.md)。
- 搜索遇到限流、超时或空结果时尝试后备来源，正文提取失败时按策略换源。
- 同一服务最多配置 8 个 Key 槽位，支持凭据轮换与冷却。
- 去重搜索结果、提取正文并附上来源链接，优先补搜当前版本的官方文档。
- 拦截私网抓取目标，阻止带凭据的网址进入云端抓取，不绕过登录墙、人机验证或 401/403。
- AnySearch、Keenable、Tavily 和 Firecrawl 支持公开或匿名访问，本机直连无需 Key。Exa 仅通过官方 REST API 提供搜索和抓取，未配置 Key 时跳过该来源。

## 什么时候需要它

你正在用 DSH 查技术资料、读文档、做调研或整理网页内容，但不满足于单一搜索源。限流、动态页面、正文混杂和来源缺失会打断工作。DSH-Reach 让模型自己完成搜索、读取和引用，减少手动切换工具的次数。

DSH-Reach 是 DSH 插件，不能直接装进其他聊天产品或编程助手。如果你还没有使用 DSH，请先安装 [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh)，再回来安装本插件。

它也不是独立浏览器：需要登录、验证码或付费墙的页面仍可能无法读取。

## 它怎么工作

DSH-Reach 负责把公开网页转换成可核对的材料。它按查询特征和配置选择来源，检查地址和出网权限，在可恢复的失败后重试或换源，并记录请求次数和来源返回的用量。读取长文时，插件保留原文的标题、段落、表格和可验证的定位链接，在缓存策略允许时复用同轮原文。

宿主模型负责理解问题、决定还要查什么、交叉核实事实并为结论选择引用。插件无法保证上游一定有结果，也不能替模型判断证据是否充分。遇到无法定位的章节时，请从原页提供的链接继续读取。

使用 Clash 时，可按[分流指南](./docs/clash.md)逐个检查 API 的连接路径。

单个来源异常不会阻止插件加载或工具注册。

![DeepSeek Harness 通过 web_search 和 web_fetch 调用 DSH-Reach，经过路由、安全检查、多来源回退和正文清洗后返回结果](./assets/architecture.png)

## 使用示例

新建一个 DSH 会话，直接用自然语言提出任务。例如，搜索官方文档并附来源链接：

```text
搜索 TypeScript satisfies 的官方文档，附上来源链接。
```

或者读取网页正文并总结要点：

```text
读取 https://example.com/ 的页面正文，并总结要点。
```

正常情况下，搜索会返回来源链接，抓取会返回页面正文。只看到工具名称或链接，不能证明抓取成功。

需要调整来源顺序、搜索模式、缓存或网络方式时，打开 DSH-Reach 设置页。各项设置的键名、默认值和取值范围见[配置字段](./docs/configuration.md)。

会话中的每次 `web_search` 和 `web_fetch` 会在工具行显示本次实际使用的检索或提取服务，点击可查看回退来源、缓存命中或限流等失败原因，便于核对信息来自哪里。设置页结构与组件规范见[界面与交互设计规范](./docs/ui-design.md)。

## 安装

安装前确认 DSH 和 Node.js 版本符合要求，且当前 profile 包含宿主网页工具包。标准 bundle 已自带 `@deepseek-ai/dsh-tool-web`，自定义 profile 需要自行提供。

- DeepSeek Harness `>=0.2.2-rc.5 <0.4.0-0 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || >=0.4.0-alpha.1 <0.5.0 || 0.4.1-alpha.1`
- Node.js `^22.19.0 || >=24.0.0`
- 操作系统须能运行 DSH，网络须能访问所选的搜索或抓取服务。项目仅在 Windows 上运行自动化验收。
- API Key 为可选项。需要账户额度或指定服务时再配置。

先运行 `dsh --version` 核对宿主版本。npm 的 `latest` 标签会移动，预发布版也不一定满足上述范围。例如，DSH `0.3.0-rc.5` 不在支持范围内。当前基线为 [DSH `0.4.0-rc.2`](https://www.npmjs.com/package/@deepseek-ai/dsh/v/0.4.0-rc.2)，`0.4.1-alpha.1` 也已纳入兼容范围，验收状态见[宿主兼容性](./docs/compatibility.md)。已有兼容版本的用户无需切换。

推荐在 `dsh web` 中安装：

1. 运行 `dsh web`，打开插件管理页面（Add plugin / 添加插件）。
2. 输入 `@qikairo7/dsh-reach`，安装并确认已启用。
3. 停止并重启 `dsh web`，让插件完成加载。
4. 打开 DSH-Reach 设置页，按需添加 Key，或先使用公开通道。
5. 在设置页点击「验证搜索」和「验证抓取」，确认能返回结果。

也可以用 CLI 安装。将下面的 `web` 换成实际 profile 名：

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

安装或更新后必须重启 `dsh web`。更新到最新版：

```bash
dsh plugin --profile web update @qikairo7/dsh-reach@latest
```

设置页的验证按钮会发送真实请求，配置了 Key 时可能消耗额度。启用且配置了 Key 的来源会调用官方账户端点，是否扣费由服务商套餐决定。不需要计费时，关闭对应服务或移除 Key。

## 更多文档

- [安装、升级与排障](https://github.com/qikairo7/dsh-reach/wiki/Usage)：更新、卸载、发布冷却和常用配置组合。
- [配置字段](./docs/configuration.md)：键名、默认值和取值范围。
- [配置指南](https://github.com/qikairo7/dsh-reach/wiki/Configuration)：来源能力、凭据引用、搜索与抓取策略和网络模式。
- [安全说明](https://github.com/qikairo7/dsh-reach/wiki/Safety)：数据流向、私网拦截、凭据存储和漏洞报告。
- [架构决策](https://github.com/qikairo7/dsh-reach/wiki/Decisions)：工程约束与取舍。
- [参与贡献](./CONTRIBUTING.md)：反馈问题、开发环境和验证命令。

## 隐私与错误上报

匿名错误上报（`sentryEnabled`）默认关闭。在设置页「阅读选项 → 传输」或 profile 配置中开启后，插件仅把自身内部未预期的代码运行异常（如内部 `TypeError`、`RangeError`）以脱敏堆栈的形式异步发送给 Sentry，用于维护者定位并修复缺陷。

- 不上报的内容：API Key、Cookie、搜索词、抓取的网页正文、带参数的完整 URL 均不会外发，相关字段在离开本机前强制脱敏；限流（429）、网络超时、用户主动取消、私网地址拦截等预期业务回退不作为代码错误上报。
- 不干扰宿主：不挂钩宿主全局异常处理、不拦截 `console` 或其他插件的请求；上报失败或超时会静默丢弃，绝不影响搜索和抓取结果。
- 关闭方式：设置页开关保持关闭（默认）或在 profile 中设 `sentryEnabled: false`，即可保证零外发。

## 许可与声明

本项目自有代码与文档采用 [MIT 许可证](./LICENSE)（Copyright (c) 2026 qikairo7），全部历史版本（含曾按 MITNC-1.0 发布的版本）中的自有版权部分均追溯适用 MIT。移植代码与依赖保留各自许可，本地链接密度过滤改编自 Apache-2.0 许可的 Crawl4AI；许可全文与修改说明见[第三方声明](./.github/THIRD_PARTY_NOTICES.md)。

This product includes software developed by UncleCode (https://x.com/unclecode) as part of the Crawl4AI project (https://github.com/unclecode/crawl4ai).

DSH-Reach 是独立社区项目，不隶属于 DeepSeek，也未获得 DeepSeek 背书或赞助。`DeepSeek`、`DeepSeek Harness`、`DSH` 是 DeepSeek 的商标，各搜索与抓取服务的名称和标志归各自所有者。
