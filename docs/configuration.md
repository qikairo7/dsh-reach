# 配置字段

[English](./configuration.en.md) · [配置指南](https://github.com/qikairo7/dsh-reach/wiki/Configuration) · [返回首页](../README.md)

按设置页名称、配置键或取值范围查配置时阅读本文。在 DSH profile 中使用表中的扁平键名。`""` 表示空字符串，`[]` 表示空列表。

凭据字段只填引用名。请在设置页保存密钥。

[搜索选项](#搜索选项) · [阅读选项](#阅读选项) · [搜索与阅读服务](#搜索与阅读服务) · [来源顺序与重试](#来源顺序与重试) · [仅限配置文件](#仅限配置文件)

[AnySearch](#anysearch) · [Keenable](#keenable) · [Exa](#exa) · [Tavily](#tavily) · [Firecrawl](#firecrawl) · [TinyFish](#tinyfish) · [Crawl4AI](#crawl4ai) · [知乎](#知乎) · [直连 HTTP](#直连-http)

## 通用设置

### 搜索选项

`fastMaxFallbacks` — 快速模式下，0 表示不回退，1～5 都表示最多再试一个来源。

| 设置                 | 配置键                     | 默认值 | 取值                      |
| -------------------- | -------------------------- | ------ | ------------------------- |
| 搜索模式             | `searchMode`               | `auto` | `auto`, `fast`, `quality` |
| 并行引擎数           | `qualityMaxEngines`        | `4`    | 整数 1–8                  |
| 多来源模式排除的后端 | `qualityExcludedProviders` | `[]`   | 来源 ID 列表              |
| 快速模式首选后端     | `fastPrimaryProvider`      | `""`   | 文本                      |
| 快速模式回退家数     | `fastMaxFallbacks`         | `5`    | 整数 0–5                  |
| 意图路由             | `intentRouting`            | `true` | `true`, `false`           |
| 官方文档补充         | `officialDocsEnabled`      | `true` | `true`, `false`           |
| 新闻时效补充         | `newsFreshnessEnabled`     | `true` | `true`, `false`           |

### 阅读选项

| 设置               | 配置键                  | 默认值                         | 取值            |
| ------------------ | ----------------------- | ------------------------------ | --------------- |
| 抓取模式           | `fetchMode`             | `fast`                         | `fast`, `clean` |
| 干净抓取抽取引擎   | `cleanExtractProviders` | `keenable`, `anysearch`, `exa` | 来源 ID 列表    |
| 语言路由           | `languageRouting`       | `true`                         | `true`, `false` |
| 直连抓取走宿主代理 | `fetchViaHostProxy`     | `false`                        | `true`, `false` |
| 匿名错误上报       | `sentryEnabled`         | `false`                        | `true`, `false` |
| 证据增强           | `enrichEnabled`         | `true`                         | `true`, `false` |
| 增强条数           | `enrichTopN`            | `1`                            | 整数 0–10       |
| 摘要最小字符数     | `enrichSummaryMinChars` | `800`                          | 整数 ≥ 1        |
| 摘要最大字符数     | `enrichSummaryMaxChars` | `1500`                         | 整数 ≥ 1        |

### 搜索与阅读服务

| 设置                         | 配置键            | 默认值  | 取值            |
| ---------------------------- | ----------------- | ------- | --------------- |
| 通过 FxEmbed 读取 X 公开帖子 | `fxEmbedEnabled`  | `false` | `true`, `false` |
| X 代理地址                   | `xProxyUrl`       | `""`    | 文本            |
| 使用 X 登录态                | `xSessionEnabled` | `false` | `true`, `false` |

### 来源顺序与重试

| 设置                 | 配置键                    | 默认值                                                                                 | 取值                                                                    |
| -------------------- | ------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 含中文查询的搜索顺序 | `chineseSearchOrder`      | `anysearch`, `keenable`, `zhihu`, `exa`, `tavily`, `firecrawl`, `crawl4ai`, `tinyfish` | 来源 ID 列表                                                            |
| 默认搜索顺序         | `defaultSearchOrder`      | `anysearch`, `keenable`, `exa`, `tavily`, `firecrawl`, `crawl4ai`, `tinyfish`          | 来源 ID 列表                                                            |
| 快速抓取顺序         | `fetchOrder`              | `http`, `anysearch`, `keenable`, `exa`, `tavily`, `firecrawl`, `crawl4ai`, `tinyfish`  | 来源 ID 列表                                                            |
| 干净抓取顺序         | `cleanFetchOrder`         | `http`, `keenable`, `anysearch`, `exa`, `tavily`, `firecrawl`, `crawl4ai`, `tinyfish`  | 来源 ID 列表                                                            |
| 请求超时（毫秒）     | `requestTimeoutMs`        | `30000`                                                                                | 整数 ≥ 1                                                                |
| 抓取正文上限         | `maxFetchChars`           | `200000`                                                                               | 整数 ≥ 1                                                                |
| 摘要上限             | `maxSnippetChars`         | `4000`                                                                                 | 整数 ≥ 1                                                                |
| SPA 空壳阈值         | `minDirectHtmlChars`      | `2048`                                                                                 | 整数 ≥ 1                                                                |
| 搜索缓存 TTL（毫秒） | `searchCacheTtlMs`        | `300000`                                                                               | 整数 ≥ 1                                                                |
| 搜索缓存条数         | `searchCacheMaxEntries`   | `200`                                                                                  | 整数 ≥ 1                                                                |
| 抓取缓存 TTL（毫秒） | `fetchCacheTtlMs`         | `600000`                                                                               | 整数 ≥ 1                                                                |
| 抓取缓存条数         | `fetchCacheMaxEntries`    | `100`                                                                                  | 整数 ≥ 1                                                                |
| 允许回退的失败类别   | `fallbackFailureClasses`  | `quota`, `auth`, `bot-wall`, `transient`, `invalid-response`, `unknown`                | `quota`, `auth`, `bot-wall`, `transient`, `invalid-response`, `unknown` |
| 熔断阈值             | `breakerFailureThreshold` | `3`                                                                                    | 整数 ≥ 1                                                                |
| 冷却时长（毫秒）     | `breakerCooldownMs`       | `300000`                                                                               | 整数 ≥ 1                                                                |

### 仅限配置文件

| 设置       | 配置键                   | 默认值 | 取值     |
| ---------- | ------------------------ | ------ | -------- |
| 无界面标签 | `semanticDedupThreshold` | `0.95` | 数值 0–1 |

## 按服务查找

### AnySearch

| 设置           | 配置键                   | 默认值                      | 取值                     |
| -------------- | ------------------------ | --------------------------- | ------------------------ |
| 启用 AnySearch | `anysearchEnabled`       | `true`                      | `true`, `false`          |
| 凭据引用名     | `anysearchApiKeyEnv`     | `ANYSEARCH_API_KEY`         | 凭据引用名               |
| API 地址       | `anysearchBaseURL`       | `https://api.anysearch.com` | 文本                     |
| AnySearch 搜索 | `anysearchSearchEnabled` | `true`                      | `true`, `false`          |
| AnySearch 抓取 | `anysearchFetchEnabled`  | `true`                      | `true`, `false`          |
| 垂直领域 tag   | `anysearchTag`           | `""`                        | 文本                     |
| 搜索区域       | `anysearchZone`          | `auto`                      | `auto`, `cn`, `intl`     |
| 正文清洗       | `anysearchCleanContent`  | `true`                      | `true`, `false`          |
| 网络模式       | `anysearchNetworkMode`   | `auto`                      | `auto`, `direct`, `host` |

### Keenable

| 设置          | 配置键                  | 默认值                    | 取值                     |
| ------------- | ----------------------- | ------------------------- | ------------------------ |
| 启用 Keenable | `keenableEnabled`       | `true`                    | `true`, `false`          |
| 凭据引用名    | `keenableApiKeyEnv`     | `KEENABLE_API_KEY`        | 凭据引用名               |
| API 地址      | `keenableBaseURL`       | `https://api.keenable.ai` | 文本                     |
| Keenable 搜索 | `keenableSearchEnabled` | `true`                    | `true`, `false`          |
| Keenable 抓取 | `keenableFetchEnabled`  | `true`                    | `true`, `false`          |
| 网络模式      | `keenableNetworkMode`   | `auto`                    | `auto`, `direct`, `host` |

### Exa

| 设置       | 配置键             | 默认值               | 取值                     |
| ---------- | ------------------ | -------------------- | ------------------------ |
| 启用 Exa   | `exaEnabled`       | `true`               | `true`, `false`          |
| 凭据引用名 | `exaApiKeyEnv`     | `EXA_API_KEY`        | 凭据引用名               |
| API 地址   | `exaBaseURL`       | `https://api.exa.ai` | 文本                     |
| Exa 搜索   | `exaSearchEnabled` | `true`               | `true`, `false`          |
| Exa 抓取   | `exaFetchEnabled`  | `true`               | `true`, `false`          |
| 网络模式   | `exaNetworkMode`   | `auto`               | `auto`, `direct`, `host` |

### Tavily

| 设置             | 配置键                | 默认值                   | 取值                     |
| ---------------- | --------------------- | ------------------------ | ------------------------ |
| 启用 Tavily      | `tavilyEnabled`       | `true`                   | `true`, `false`          |
| 凭据引用名       | `tavilyApiKeyEnv`     | `TAVILY_API_KEY`         | 凭据引用名               |
| API 地址         | `tavilyBaseURL`       | `https://api.tavily.com` | 文本                     |
| Tavily 搜索      | `tavilySearchEnabled` | `true`                   | `true`, `false`          |
| Tavily 抓取      | `tavilyFetchEnabled`  | `true`                   | `true`, `false`          |
| 并入 Tavily 答案 | `tavilyIncludeAnswer` | `true`                   | `true`, `false`          |
| 网络模式         | `tavilyNetworkMode`   | `auto`                   | `auto`, `direct`, `host` |

### Firecrawl

| 设置               | 配置键                   | 默认值                      | 取值                     |
| ------------------ | ------------------------ | --------------------------- | ------------------------ |
| 启用 Firecrawl     | `firecrawlEnabled`       | `true`                      | `true`, `false`          |
| 凭据引用名（可选） | `firecrawlApiKeyEnv`     | `FIRECRAWL_API_KEY`         | 凭据引用名               |
| API 地址           | `firecrawlBaseURL`       | `https://api.firecrawl.dev` | 文本                     |
| Firecrawl 搜索     | `firecrawlSearchEnabled` | `true`                      | `true`, `false`          |
| Firecrawl 抓取     | `firecrawlFetchEnabled`  | `true`                      | `true`, `false`          |
| 网络模式           | `firecrawlNetworkMode`   | `auto`                      | `auto`, `direct`, `host` |

### TinyFish

| 设置          | 配置键                  | 默认值                           | 取值                     |
| ------------- | ----------------------- | -------------------------------- | ------------------------ |
| 启用 TinyFish | `tinyfishEnabled`       | `true`                           | `true`, `false`          |
| 凭据引用名    | `tinyfishApiKeyEnv`     | `TINYFISH_API_KEY`               | 凭据引用名               |
| 搜索 API 地址 | `tinyfishBaseURL`       | `https://api.search.tinyfish.ai` | 文本                     |
| 抓取 API 地址 | `tinyfishFetchBaseURL`  | `https://api.fetch.tinyfish.ai`  | 文本                     |
| TinyFish 搜索 | `tinyfishSearchEnabled` | `true`                           | `true`, `false`          |
| TinyFish 抓取 | `tinyfishFetchEnabled`  | `true`                           | `true`, `false`          |
| 网络模式      | `tinyfishNetworkMode`   | `auto`                           | `auto`, `direct`, `host` |

### Crawl4AI

| 设置          | 配置键                  | 默认值                     | 取值                     |
| ------------- | ----------------------- | -------------------------- | ------------------------ |
| 启用 Crawl4AI | `crawl4aiEnabled`       | `true`                     | `true`, `false`          |
| 凭据引用名    | `crawl4aiApiKeyEnv`     | `CRAWL4AI_API_KEY`         | 凭据引用名               |
| API 地址      | `crawl4aiBaseURL`       | `https://api.crawl4ai.com` | 文本                     |
| Crawl4AI 搜索 | `crawl4aiSearchEnabled` | `true`                     | `true`, `false`          |
| Crawl4AI 抓取 | `crawl4aiFetchEnabled`  | `true`                     | `true`, `false`          |
| 网络模式      | `crawl4aiNetworkMode`   | `auto`                     | `auto`, `direct`, `host` |

### 知乎

| 设置       | 配置键                 | 默认值                        | 取值                     |
| ---------- | ---------------------- | ----------------------------- | ------------------------ |
| 启用知乎   | `zhihuEnabled`         | `true`                        | `true`, `false`          |
| 凭据引用名 | `zhihuApiKeyEnv`       | `ZHIHU_API_KEY`               | 凭据引用名               |
| API 地址   | `zhihuBaseURL`         | `https://developer.zhihu.com` | 文本                     |
| 知乎搜索   | `zhihuSearchEnabled`   | `true`                        | `true`, `false`          |
| 搜索范围   | `zhihuSearchMode`      | `global`                      | `global`, `site`         |
| 带元数据   | `zhihuIncludeMetadata` | `true`                        | `true`, `false`          |
| 网络模式   | `zhihuNetworkMode`     | `auto`                        | `auto`, `direct`, `host` |

### 直连 HTTP

| 设置               | 配置键        | 默认值 | 取值            |
| ------------------ | ------------- | ------ | --------------- |
| 启用直连 HTTP 抓取 | `httpEnabled` | `true` | `true`, `false` |

本页根据[设置定义](../src/settings.ts)、[设置分组](../src/client/catalog.ts)和[界面文案](../src/client/locale.ts)生成。
