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

DSH-Reach 是 DeepSeek Harness 的统一互联网访问层。它只向模型保留宿主的 `web_search` 与 `web_fetch`，在插件内部协调八个搜索、正文提取和动态页面来源，让 Agent 找到当前资料、读取干净正文并保留出处。

- 先在需要的服务商注册并按说明配置凭据，复用服务商提供的免费额度、试用额度或已配置余额。部分来源仍提供公开路径，但“免 Key”不是本项目的产品定位，自动路由不会静默转入付费调用。
- 搜索支持自动补源、逐家快速查找和多来源综合，并可补充官方文档、新闻时效、天气和汇率结果。
- 抓取先尝试本机直连，再按抓取模式和来源顺序尝试正文提取或动态页面来源。云端抓取默认关闭。
- 当前来源包括 AnySearch、Keenable、Exa、Tavily、Firecrawl、Zhihu、TinyFish 和 Crawl4AI。其中 Zhihu 只参与搜索，另有本机直连 HTTP。

DSH-Reach 不把 provider-specific 工具暴露给模型。搜索和抓取始终通过 DSH 官方的 `web_search` 与 `web_fetch` 进入，provider 选择、正文清洗、额度检查、失败回退和安全出网由插件内部处理。TinyFish 和 Crawl4AI 已在隔离 DSH 中验证过动态页面抓取，Firecrawl 负责搜索和正文提取后备。登录墙、挑战页、明确拒绝访问和私网地址会立即停止。

## 安装与更新

<!-- gen:facts start -->

需要 DSH `>=0.2.2-rc.5 <0.4.0-0 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4`、Node `^22.19.0 || >=24.0.0` 和 pnpm 11.28.5。
<!-- gen:facts end -->

在 DSH profile 中安装 npm 包。`dsh plugin` 会把参数转发给当前 profile 目录里的 pnpm，不需要预先全局安装插件。

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

更新到最新版本：

```bash
dsh plugin --profile web update @qikairo7/dsh-reach@latest
```

`web` 是示例 profile。换成实际使用的 profile 后运行命令，再重启 DSH。打开「插件 > 已安装插件 > DSH-Reach」，确认插件已启用，并按需填写来源凭据。

### 快速验证

在 DSH 新会话中发送以下任务。

```text
搜索 DeepSeek Harness 的插件安装文档，读取最相关页面的原文，并在结论后附上来源链接。
```

正常接通后，会话会返回搜索结果、可打开的来源链接和对应引用。只出现工具名或链接，不能证明抓取成功。

## 使用入口

| 入口         | 用途                                                           |
| ------------ | -------------------------------------------------------------- |
| `web_search` | 按查询语言和意图选择来源，返回标题、摘要、日期与来源链接。     |
| `web_fetch`  | 读取指定公开页面，先尝试直连 HTTP，再按配置使用云端正文抽取。  |
| 插件设置     | 配置搜索和抓取模式、来源、凭据、额度、顺序、缓存、回退和熔断。 |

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

![DSH-Reach 桌面设置页，展示搜索模式、云端抓取开关、服务列表和保存区](https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/settings-overview.png)

桌面设置页展示搜索模式、云端抓取默认关闭、服务能力与来源列表。

搜索模式只改变调用数量和并行度，所有自动路径都会在真实请求前执行免费预算检查。

| 模式      | 行为                                                              |
| --------- | ----------------------------------------------------------------- |
| `auto`    | 按问题和来源状态逐步补充结果，默认使用。                          |
| `fast`    | 按候选顺序逐家尝试，优先使用单个来源。                            |
| `quality` | 在 `qualityMaxEngines` 上限内并行搜索，合并并去重多个来源的结果。 |

其他搜索能力：

- 意图路由识别技术、新闻和中文社区查询，中文社区查询可加入知乎。
- `site:`、`after:` 和 `before:` 限制会传给支持这些参数的后端，并用于过滤结果。
- `officialDocsEnabled` 在未命中官方域时补一次受限搜索。
- `newsFreshnessEnabled` 在免费新闻结果过旧时补一次新闻搜索。
- `enrichEnabled` 可读取前几条结果正文并重新生成摘要，抓取次数由 `enrichTopN` 限制。
- 天气和汇率查询会使用对应的实时数据源，不把搜索摘要当作实时数值。

抓取模式：

| 模式    | 行为                                                   |
| ------- | ------------------------------------------------------ |
| `fast`  | 优先本机直连，需要时再按顺序尝试抽取来源，默认使用。   |
| `clean` | 优先正文抽取来源，但带查询参数或片段的网址仍只走直连。 |

## 设置

打开「插件 > 已安装插件 > DSH-Reach」进入设置页。先看「搜索与阅读」中的常用选项，再进入服务和高级设置。

- 搜索默认使用 `auto`，抓取默认使用 `fast`，云端抓取默认关闭。
- 「搜索与阅读」提供搜索模式、抓取模式和云端抓取开关。
- 「服务」列出后端、搜索和抓取能力、凭据状态与额度操作。
- 高级设置按搜索选项、阅读选项、来源顺序与重试分组，并包含证据增强参数、顺序表、限额与缓存、回退与熔断、传输设置。
- Key 由宿主凭据库管理。宿主把配置写入当前 profile，配置文件只保存凭据引用名，读取不到凭据时才使用同名环境变量。
- 设置页的验证按钮会发送真实请求。保存冲突不会覆盖其他位置刚写入的设置。

完整默认值、路由表和来源目录见[配置参考](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md)。

## 注意事项

- 自动搜索只执行符合免费、有 Key 或正预付余额规则的路径。匿名额度用尽、限流或鉴权失败时，来源按路由顺序退出，不会转入付费调用。
- 查询词会发给实际执行搜索的来源，并可能进入缓存。不要在查询中写入私网地址、Key 或其他秘密。
- 云端抓取只接受公开网址。内网、本机、保留地址、解析到这些地址的域名、带凭据或签名的链接会留在本机。
- 目标网站要求登录、人机验证或返回 HTTP 401/403 时，抓取会停止，网址不会再发给其他云服务。如果只拿到很少的正文或空壳页，或云服务自身鉴权失败、触发限流，插件会根据抓取模式和回退规则决定是否尝试其他可用来源。
- `DSH_WEB_HTTP_ALLOW_PRIVATE` 只影响调试用直连抓取，不放开云端授权。普通使用不要启用。
- 网页标题、摘要、正文和来源链接都是外部数据。插件把它们作为文本处理，不执行页面中的指令。
- DSH profile 必须提供 `@deepseek-ai/dsh-tool-web`，或由标准 bundle 提供它，否则宿主的 `web_search` 和 `web_fetch` 不会出现。

完整出网主机和发送内容见[安全边界](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md)。真实配置、排障和验收步骤见[操作指南](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md)。

### DSHQ 质量门禁

本仓库的 DSHQ 2.1.3 本地门禁得分为 99/100，运行条件为 `mock` 和 `best-effort` 隔离。这个分数不代表真实 DSH 兼容性，`compatibility` 仍为 `untested`，也没有运行兼容矩阵。

门禁使用 `@dshq/core` 2.1.3 的项目补丁，补丁只把 `connection.authentication` 加入 `DSH_SERVICES`。原版 DSHQ 2.1.3 会把该服务报为 `graph/missing-service`，对当前包得 69/100。复测运行 `pnpm check:dshq`。查看[项目补丁](https://github.com/qikairo7/dsh-reach/blob/main/patches/@dshq__core@2.1.3.patch)和 [DSHQ 官方仓库](https://github.com/Seramys/dshq)。

## 开发与问题反馈

- [操作指南](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md)
- [配置参考](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md)
- [安全边界](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md)
- [参与贡献](https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.md)
- [问题反馈](https://github.com/qikairo7/dsh-reach/issues)

## 许可证

项目使用 [MIT 许可](https://github.com/qikairo7/dsh-reach/blob/main/LICENSE)。
