# 配置

本文只说明配置入口和生成事实。字段默认值、来源目录与角色顺序都由代码生成，手改会漂移。

## 插件详情页的设置区

打开“插件 > 已安装插件 > DSH-Reach”。设置项位于插件详情页的设置区。

设置页首页的「搜索与阅读」直接提供搜索模式与抓取模式，并在抓取模式旁显示提示「需要时，已启用的抓取服务会收到公开网址。带查询参数或片段的链接只在本机读取。」

保存后由宿主写进当前 profile。配置文件只保存凭据引用名，Key 本体进入宿主凭据库。

## 来源

<!-- gen:backends start -->

| 后端 id      | 显示名       | 能力       | 要 Key 吗 | 凭据与计费                                                                     | 官网                                                         | 注册                                                        |
| ------------ | ------------ | ---------- | --------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------ | ----------------------------------------------------------- |
| `anysearch`  | AnySearch    | 搜索、抓取 | 可选      | 有 Key 时使用账户，未配置时走公开通道。限额由 AnySearch 决定                   | [anysearch.com/pricing](https://anysearch.com/pricing)       | [注册](https://www.anysearch.com/login?mode=signUp)         |
| `keenable`   | Keenable     | 搜索、抓取 | 可选      | 有 Key 时使用账户，未配置时走公开通道。可手动查询余额                          | [keenable.ai/pricing](https://keenable.ai/pricing)           | [注册](https://app.keenable.ai/signup)                      |
| `tavily`     | Tavily       | 搜索、抓取 | 可选      | 有 Key 时使用账户，未配置时走公开通道。可手动查询用量                          | [tavily.com/pricing](https://www.tavily.com/pricing)         | [注册](https://app.tavily.com)                              |
| `firecrawl`  | Firecrawl    | 搜索、抓取 | 可选      | 有 Key 时使用账户，未配置时匿名访问并受 IP 限流。可手动查询积分                | [firecrawl.dev/pricing](https://www.firecrawl.dev/pricing)   | [推荐链接](https://www.firecrawl.dev/referral?rid=WUS6B3V8) |
| `tinyfish`   | TinyFish     | 搜索、抓取 | 必需      | 需要 Key。可手动查询钱包余额，实际扣费取决于套餐                               | [agent.tinyfish.ai/wallet](https://agent.tinyfish.ai/wallet) | [获取 Key](https://agent.tinyfish.ai/api-keys)              |
| `crawl4ai`   | Crawl4AI     | 搜索、抓取 | 必需      | 需要 Key；服务端余额与限流响应决定调用是否可用，插件记录响应余额并在失败后回退 | [crawl4ai.com/pricing](https://crawl4ai.com/pricing)         | [推荐链接](https://crawl4ai.com/r/qhyqhy-aaf3)              |
| `zhihu`      | 知乎全网搜索 | 搜索       | 必需      | 需要 Key。可分别查询全网搜索和站内搜索的当日剩余额度                           | [developer.zhihu.com/docs](https://developer.zhihu.com/docs) | [注册](https://developer.zhihu.com)                         |
| `zhihu-site` | 知乎站内搜索 | 搜索       | 必需      | 使用知乎的 Key 和站内搜索额度                                                  | [developer.zhihu.com/docs](https://developer.zhihu.com/docs) | [注册](https://developer.zhihu.com)                         |
| `exa`        | Exa          | 搜索、抓取 | 可选      | 有 Key 时调用官方 Search 和 Contents API，未配置时使用公共 MCP 通道            | [exa.ai/pricing](https://exa.ai/pricing)                     | [注册](https://dashboard.exa.ai)                            |
| `http`       | 直连 HTTP    | 抓取       | 不需要    | 从本机直连，不消耗第三方抓取额度                                               | 无                                                           | 不需要                                                      |

<!-- gen:backends end -->

表由来源目录生成。七家支持云端抓取：AnySearch、Keenable、Exa、Tavily、Firecrawl、TinyFish 和 Crawl4AI；知乎只参与搜索。

启用且具备对应能力的来源配置 Key 后，插件直接调用对应官方账户业务端点，不做免费资格、钱包或按量确认预检；账户 Key 交给官方业务地址，实际额度与扣费由服务商套餐决定。已有 Key 升级后可能开始按服务商套餐扣费，升级前请在服务商后台确认套餐与计费设置。未配置 Key 时，支持匿名接口的来源仍使用官方公开或匿名接口；需要 Key 的来源会跳过。

插件只向对应服务的官方 HTTPS 地址发送已保存的 Key。官方域名不区分大小写，显式写上默认端口 `:443` 也可以。改成自定义地址会停用该服务的账户请求。TinyFish 的搜索和抓取地址都要保留为官方地址。

云端抓取没有单独总开关，由每个服务的启用开关、该服务的抓取开关和抓取顺序决定；旧配置中的 `cloudFetchEnabled: false` 已被忽略，不再阻止已启用的抓取服务。

AnySearch、Keenable、Tavily、Firecrawl 未配置 Key 时使用公开或匿名接口，仍受服务商额度或限流约束；配置 Key 后使用账户业务端点，AnySearch 与 Firecrawl 会把已配置的 Key 发送到官方业务请求。Exa 配置 Key 时使用官方 Search 和 Contents API（`api.exa.ai`），未配置时使用公共 MCP 通道（`mcp.exa.ai/mcp`）。TinyFish 与 Crawl4AI 需要 Key，没有公开通道；知乎需要 Access Secret，只参与搜索，全网与站内搜索额度分开计算。

Keenable、Tavily、Firecrawl、TinyFish 和知乎在用户点查已保存凭据槽的额度时，只发送官方只读额度或余额请求；无法取得数值时显示已连接，余额未确认。AnySearch、Exa 和 Crawl4AI 不提供设置页额度查询，Crawl4AI 的余额在服务商后台查看，插件记录响应返回的余额并在失败后回退。额度查询不会发起搜索或抓取，也不会放行或阻止业务请求，读数不代表免费资格。同一账号的多个槽位可能共享额度，逐槽读数不能相加。

## 凭据

字段表中以 `ApiKeyEnv` 结尾的项是宿主凭据引用名。读取顺序是先查宿主凭据库，再读同名环境变量。需要 Key 的来源在服务详情直接填写；AnySearch、Keenable、Exa、Tavily、Firecrawl 的可选 Key 在对应服务详情展开「Key 与服务参数」后填写。同一引用支持多个凭据槽，使用时跳过空槽并保留真实槽号；鉴权失败会轮换到下一个可用槽，配额或限流错误不会通过换 Key 绕过。Key 只发送到对应官方业务端点，保存后的 Key 不回显，也不写入配置、缓存键或日志。

## 路由

下表列出多来源模式的并行后端。前缀列是快速模式开头试的几家。标「沿用设置层顺序」的行表示该意图不指定前缀。

<!-- gen:roles start -->

| 语言 | 意图              | 质量模式并行集合                                            | 快速模式前缀                |
| ---- | ----------------- | ----------------------------------------------------------- | --------------------------- |
| 中文 | 通用              | `anysearch,keenable,exa`                                    | 沿用设置层顺序              |
| 中文 | 技术              | `anysearch,keenable,exa,firecrawl,crawl4ai,tavily,tinyfish` | `anysearch,keenable,exa`    |
| 中文 | 新闻              | `anysearch,keenable,tavily,firecrawl,exa,tinyfish`          | `anysearch,keenable,tavily` |
| 中文 | AI 新闻           | `anysearch,keenable,tavily,firecrawl,exa,tinyfish`          | `anysearch,keenable,tavily` |
| 中文 | Chinese-community | `anysearch,keenable,zhihu,exa`                              | `anysearch,keenable,zhihu`  |
| 英文 | 通用              | `anysearch,keenable,exa`                                    | 沿用设置层顺序              |
| 英文 | 技术              | `anysearch,keenable,exa,firecrawl,crawl4ai,tavily,tinyfish` | `anysearch,keenable,exa`    |
| 英文 | 新闻              | `anysearch,keenable,tavily,firecrawl,exa,tinyfish`          | `anysearch,keenable,tavily` |
| 英文 | AI 新闻           | `anysearch,keenable,tavily,firecrawl,exa,tinyfish`          | `anysearch,keenable,tavily` |
| 英文 | Chinese-community | `anysearch,keenable,zhihu,exa`                              | `anysearch,keenable,zhihu`  |

<!-- gen:roles end -->

角色表是候选顺序。来源关闭、缺少必要凭据、不可用或 URL 不满足云端条件时，实际路由会跳过该来源。`fastPrimaryProvider` 只在快速模式生效；`fastMaxFallbacks` 的 0 表示不回退，1～5 都表示最多再试 1 个来源。`auto` 逐步补充，最多尝试 3 个来源；`quality` 在 `qualityMaxEngines` 上限内并行。三种模式都允许已配置 Key 的可用账户参与，参与候选不等于每次都会被调用。未配置 Key 时，支持匿名接口的来源按官方公开接口参与；TinyFish、Crawl4AI 和知乎需要 Key。AnySearch、Keenable、Tavily、Firecrawl 配置 Key 后使用账户凭据，Exa 配置 Key 后改走官方 REST；账户 Key 只交给官方业务地址，可能计费。

## 字段

字段表按插件详情页的设置区顺序生成。「说明」来自当前界面文案。

<!-- gen:fields start -->

| 字段                       | 默认值                                                            | 取值范围                                                                | 说明                                                                                                                                 |
| -------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `searchMode`               | `auto`                                                            | `auto`、`fast`、`quality`                                               | 自动选择来源，按顺序快速查找，或综合多方结果。                                                                                       |
| `fetchMode`                | `fast`                                                            | `fast`、`clean`                                                         | 两种模式都先尝试已启用的直连。需要云端后备时，干净模式优先用正文提取服务。带查询参数或片段的网址只走直连。                           |
| `qualityMaxEngines`        | 4                                                                 | 1～8                                                                    | 首轮并行搜索的来源数（1–8）。补搜和抓取另计。                                                                                        |
| `qualityExcludedProviders` | 空                                                                | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，例如 tavily,firecrawl；留空不排除。                                                                               |
| `fastPrimaryProvider`      | 空                                                                | 字符串                                                                  | 仅在快速模式下优先使用所选来源。留空时按搜索顺序选择。                                                                               |
| `fastMaxFallbacks`         | 5                                                                 | 0～5                                                                    | 快速模式下，0 表示不回退，1～5 都表示最多再试一个来源。                                                                              |
| `cleanExtractProviders`    | `keenable,anysearch,exa`                                          | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，按优先顺序。                                                                                                      |
| `intentRouting`            | `true`                                                            | `true`、`false`                                                         | 命中技术、新闻或中文社区路由时改用角色表顺序。                                                                                       |
| `languageRouting`          | `true`                                                            | `true`、`false`                                                         | 检测查询语言并传给 Tavily 与 AnySearch。                                                                                             |
| `fetchViaHostProxy`        | `false`                                                           | `true`、`false`                                                         | 关：把校验过的地址钉到连接上，装好的企业代理接管不了这条连接。开：请求交给宿主的 fetch，代理策略生效，DNS 重绑定的防护改由宿主负责。 |
| `officialDocsEnabled`      | `true`                                                            | `true`、`false`                                                         | 结果未命中官方域时补一次受限搜索。                                                                                                   |
| `newsFreshnessEnabled`     | `true`                                                            | `true`、`false`                                                         | 新闻结果过旧时再搜索一次。                                                                                                           |
| `chineseSearchOrder`       | `anysearch,keenable,zhihu,exa,tavily,firecrawl,crawl4ai,tinyfish` | 逗号分隔的后端 id                                                       | 快速和自动模式按此顺序搜索含汉字的问题。识别到特定意图时，优先使用匹配的来源。                                                       |
| `defaultSearchOrder`       | `anysearch,keenable,exa,tavily,firecrawl,crawl4ai,tinyfish`       | 逗号分隔的后端 id                                                       | 快速和自动模式按此顺序搜索其他问题。识别到特定意图时，优先使用匹配的来源。                                                           |
| `fetchOrder`               | `http,anysearch,keenable,exa,tavily,firecrawl,crawl4ai,tinyfish`  | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，按回退顺序。                                                                                                      |
| `cleanFetchOrder`          | `http,keenable,anysearch,exa,tavily,firecrawl,crawl4ai,tinyfish`  | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，按回退顺序。                                                                                                      |
| `anysearchEnabled`         | `true`                                                            | `true`、`false`                                                         | 用 AnySearch 搜索和提取网页正文。                                                                                                    |
| `anysearchApiKeyEnv`       | `ANYSEARCH_API_KEY`                                               | 环境变量名                                                              | 例如 ANYSEARCH_API_KEY。Key 本体写在下面的密钥框里。                                                                                 |
| `anysearchBaseURL`         | `https://api.anysearch.com`                                       | 字符串                                                                  | 请使用官方地址。自定义地址会停用账户请求。                                                                                           |
| `anysearchSearchEnabled`   | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `anysearchFetchEnabled`    | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `anysearchTag`             | 空                                                                | 字符串                                                                  | 留空走通用搜索。                                                                                                                     |
| `anysearchZone`            | `auto`                                                            | `auto`、`cn`、`intl`                                                    | 自动由服务端判断；另外两个把区域钉死。                                                                                               |
| `anysearchCleanContent`    | `true`                                                            | `true`、`false`                                                         | 抓取时是否清洗返回的正文。                                                                                                           |
| `keenableEnabled`          | `true`                                                            | `true`、`false`                                                         | 用 Keenable 搜索和读取网页。                                                                                                         |
| `keenableApiKeyEnv`        | `KEENABLE_API_KEY`                                                | 环境变量名                                                              | 例如 KEENABLE_API_KEY。Key 本体写在下面的密钥框里。                                                                                  |
| `keenableBaseURL`          | `https://api.keenable.ai`                                         | 字符串                                                                  | 请使用官方地址。自定义地址会停用账户请求。                                                                                           |
| `keenableSearchEnabled`    | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `keenableFetchEnabled`     | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `exaEnabled`               | `true`                                                            | `true`、`false`                                                         | 用 Exa 搜索和读取网页。                                                                                                              |
| `exaApiKeyEnv`             | `EXA_API_KEY`                                                     | 环境变量名                                                              | 例如 EXA_API_KEY。Key 本体写在下面的密钥框里。                                                                                       |
| `exaBaseURL`               | `https://api.exa.ai`                                              | 字符串                                                                  | 请使用官方地址。自定义地址会停用账户请求。                                                                                           |
| `exaSearchEnabled`         | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `exaFetchEnabled`          | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `tavilyEnabled`            | `true`                                                            | `true`、`false`                                                         | 用 Tavily 搜索和提取网页正文。                                                                                                       |
| `tavilyApiKeyEnv`          | `TAVILY_API_KEY`                                                  | 环境变量名                                                              | 例如 TAVILY_API_KEY。Key 本体写在下面的密钥框里。                                                                                    |
| `tavilyBaseURL`            | `https://api.tavily.com`                                          | 字符串                                                                  | 请使用官方地址。自定义地址会停用账户请求。                                                                                           |
| `tavilySearchEnabled`      | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `tavilyFetchEnabled`       | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `tavilyIncludeAnswer`      | `true`                                                            | `true`、`false`                                                         | 把 Tavily 的答案并进 web_search 正文。                                                                                               |
| `firecrawlEnabled`         | `true`                                                            | `true`、`false`                                                         | 用 Firecrawl 搜索和提取网页正文。                                                                                                    |
| `firecrawlApiKeyEnv`       | `FIRECRAWL_API_KEY`                                               | 环境变量名                                                              | 保存 Key 后，搜索、抓取和查额度都会使用该账户。未配置时匿名访问。                                                                    |
| `firecrawlBaseURL`         | `https://api.firecrawl.dev`                                       | 字符串                                                                  | 请使用官方地址。自定义地址会停用账户请求。                                                                                           |
| `firecrawlSearchEnabled`   | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `firecrawlFetchEnabled`    | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `tinyfishEnabled`          | `true`                                                            | `true`、`false`                                                         | 配置 Key 后即可搜索和抓取。需要时可单独查询钱包余额。                                                                                |
| `tinyfishApiKeyEnv`        | `TINYFISH_API_KEY`                                                | 环境变量名                                                              | 例如 TINYFISH_API_KEY。Key 本体写在下面的密钥框里。                                                                                  |
| `tinyfishBaseURL`          | `https://api.search.tinyfish.ai`                                  | 字符串                                                                  | 搜索和抓取都要用官方地址。任一地址改为自定义地址都会停用账户请求。                                                                   |
| `tinyfishFetchBaseURL`     | `https://api.fetch.tinyfish.ai`                                   | 字符串                                                                  | 搜索和抓取都要用官方地址。任一地址改为自定义地址都会停用账户请求。                                                                   |
| `tinyfishSearchEnabled`    | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `tinyfishFetchEnabled`     | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `crawl4aiEnabled`          | `true`                                                            | `true`、`false`                                                         | 有 Key 即参与，余额在服务商后台查看。                                                                                                |
| `crawl4aiApiKeyEnv`        | `CRAWL4AI_API_KEY`                                                | 环境变量名                                                              | 例如 CRAWL4AI_API_KEY。Key 本体写在下面的密钥框里。                                                                                  |
| `crawl4aiBaseURL`          | `https://api.crawl4ai.com`                                        | 字符串                                                                  | 请使用官方地址。自定义地址会停用账户请求。                                                                                           |
| `crawl4aiSearchEnabled`    | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `crawl4aiFetchEnabled`     | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `zhihuEnabled`             | `true`                                                            | `true`、`false`                                                         | 通过开发者 API 搜索中文社区内容。                                                                                                    |
| `zhihuApiKeyEnv`           | `ZHIHU_API_KEY`                                                   | 环境变量名                                                              | 填 Access Secret 的引用名，例如 ZHIHU_API_KEY。Secret 本体写在下面的密钥框里。                                                       |
| `zhihuBaseURL`             | `https://developer.zhihu.com`                                     | 字符串                                                                  | 请使用官方地址。自定义地址会停用账户请求。                                                                                           |
| `zhihuSearchEnabled`       | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `zhihuSearchMode`          | `global`                                                          | `global`、`site`                                                        | 全网先搜网页，站内只搜知乎。两种额度分开计算。                                                                                       |
| `zhihuIncludeMetadata`     | `true`                                                            | `true`、`false`                                                         | 摘要里加作者、赞同与评论数。                                                                                                         |
| `httpEnabled`              | `true`                                                            | `true`、`false`                                                         | 不经第三方抽取器直接抓页面，不需要凭据。                                                                                             |
| `enrichEnabled`            | `true`                                                            | `true`、`false`                                                         | 抓取前几条结果正文并重新生成摘要。                                                                                                   |
| `enrichTopN`               | 1                                                                 | 0～10                                                                   | 考虑补读的前几条结果。部分查询会翻倍，设为 0 可关闭。                                                                                |
| `enrichSummaryMinChars`    | 800                                                               | 1 以上                                                                  | 增强摘要能写的最短长度。                                                                                                             |
| `enrichSummaryMaxChars`    | 1500                                                              | 1 以上                                                                  | 增强摘要能写的最长长度。                                                                                                             |
| `requestTimeoutMs`         | 30000                                                             | 1 以上                                                                  | 单次后端调用最多等多久。                                                                                                             |
| `maxFetchChars`            | 200000                                                            | 1 以上                                                                  | web_fetch 最多返回多少字符。                                                                                                         |
| `maxSnippetChars`          | 4000                                                              | 1 以上                                                                  | 每条搜索摘要最多多少字符。                                                                                                           |
| `minDirectHtmlChars`       | 2048                                                              | 1 以上                                                                  | 直连 HTML 短于这个字符数就当作应用空壳，不是正文页。                                                                                 |
| `searchCacheTtlMs`         | 300000                                                            | 1 以上                                                                  | 一条搜索答案缓存多久。                                                                                                               |
| `searchCacheMaxEntries`    | 200                                                               | 1 以上                                                                  | 缓存最多留几条搜索答案。                                                                                                             |
| `fetchCacheTtlMs`          | 600000                                                            | 1 以上                                                                  | 抓下来的页面缓存多久。                                                                                                               |
| `fetchCacheMaxEntries`     | 100                                                               | 1 以上                                                                  | 缓存最多留几个抓取的页面。                                                                                                           |
| `fallbackFailureClasses`   | `quota,auth,bot-wall,transient,invalid-response,unknown`          | `quota`、`auth`、`bot-wall`、`transient`、`invalid-response`、`unknown` | 全不选表示任何失败都直接中止，不换下一家。                                                                                           |
| `breakerFailureThreshold`  | 3                                                                 | 1 以上                                                                  | 连续失败多少次后开始冷却。                                                                                                           |
| `breakerCooldownMs`        | 300000                                                            | 1 以上                                                                  | 熔断后这个后端停多久。                                                                                                               |
| `anysearchNetworkMode`     | `auto`                                                            | `auto`、`direct`、`host`                                                | 自动沿用服务默认设置。应用直连跳过 HTTP 代理，仍可能经过系统 VPN 或 TUN。跟随宿主使用 DSH 的代理和 NO_PROXY 规则。                   |
| `keenableNetworkMode`      | `auto`                                                            | `auto`、`direct`、`host`                                                | 自动沿用服务默认设置。应用直连跳过 HTTP 代理，仍可能经过系统 VPN 或 TUN。跟随宿主使用 DSH 的代理和 NO_PROXY 规则。                   |
| `tavilyNetworkMode`        | `auto`                                                            | `auto`、`direct`、`host`                                                | 自动沿用服务默认设置。应用直连跳过 HTTP 代理，仍可能经过系统 VPN 或 TUN。跟随宿主使用 DSH 的代理和 NO_PROXY 规则。                   |
| `firecrawlNetworkMode`     | `auto`                                                            | `auto`、`direct`、`host`                                                | 自动沿用服务默认设置。应用直连跳过 HTTP 代理，仍可能经过系统 VPN 或 TUN。跟随宿主使用 DSH 的代理和 NO_PROXY 规则。                   |
| `tinyfishNetworkMode`      | `auto`                                                            | `auto`、`direct`、`host`                                                | 自动沿用服务默认设置。应用直连跳过 HTTP 代理，仍可能经过系统 VPN 或 TUN。跟随宿主使用 DSH 的代理和 NO_PROXY 规则。                   |
| `crawl4aiNetworkMode`      | `auto`                                                            | `auto`、`direct`、`host`                                                | 自动沿用服务默认设置。应用直连跳过 HTTP 代理，仍可能经过系统 VPN 或 TUN。跟随宿主使用 DSH 的代理和 NO_PROXY 规则。                   |
| `zhihuNetworkMode`         | `auto`                                                            | `auto`、`direct`、`host`                                                | 自动沿用服务默认设置。应用直连跳过 HTTP 代理，仍可能经过系统 VPN 或 TUN。跟随宿主使用 DSH 的代理和 NO_PROXY 规则。                   |
| `exaNetworkMode`           | `auto`                                                            | `auto`、`direct`、`host`                                                | 自动沿用服务默认设置。应用直连跳过 HTTP 代理，仍可能经过系统 VPN 或 TUN。跟随宿主使用 DSH 的代理和 NO_PROXY 规则。                   |

<!-- gen:fields end -->

## 按服务选择网络模式

八个外部服务各自支持 `networkMode`，默认 `auto`。该字段只改变对应服务的应用请求路径，不修改系统代理、系统路由或 DNS。网页直连 `http` 仍由 `fetchViaHostProxy` 控制，天气和汇率不读取该字段。

| 取值     | 行为                                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto`   | 默认，沿用服务原有路径。普通 API 和已配置 Key 的 Exa REST 使用宿主 `fetch`，无代理时直连；未配置 Key 的 Exa 公共 MCP 通道先做公开地址校验，再直接连接。 |
| `direct` | 应用直连。跳过应用 HTTP 代理，只连接公开目标地址。系统 VPN、TUN 或系统代理仍可能接管流量。                                                              |
| `host`   | 跟随宿主。使用 DSH 的宿主 `fetch` 与代理规则，并尊重 `NO_PROXY`。命中排除项或没有可用代理时可能直连。                                                   |

`NO_PROXY` 只在宿主代理策略生效时起作用。`host` 和 `auto` 中走宿主 `fetch` 的请求会按它排除代理，`direct` 不经过应用代理，也不读取该列表。应用直连不等于公网直出，系统 VPN、TUN 或系统代理仍可接管流量。网络模式不会在连接失败、限流或拒绝时自动切换出口重发。云端抓取不再有单独总开关，由服务启用开关、每家抓取开关与抓取顺序决定；旧 `cloudFetchEnabled: false` 配置会被忽略。私网、凭据、签名以及带查询参数或片段的网址边界不变。

例如，希望 AnySearch（默认 `api.anysearch.com`）和 Keenable（默认 `api.keenable.ai`）跳过应用代理，Firecrawl（默认 `api.firecrawl.dev`）和 Exa（未配置 Key 时 `mcp.exa.ai/mcp`，配置 Key 时 `api.exa.ai`）跟随宿主代理时，可分别把前两者设为 `direct`，后两者设为 `host`。这些选择需要按服务手动设置，插件不会按域名后缀或查询语言判断线路。要让某个服务真正经过宿主代理，还要确认该域名不在 `NO_PROXY` 中。

## 运行时边界

- 搜索模式 `auto`、`fast`、`quality` 只在调用数和并行度上不同；三种模式都允许可用账户参与，参与候选不等于每次都会被选中。`fastPrimaryProvider` 只在快速模式生效，`fastMaxFallbacks` 的 0 表示不回退，1～5 都表示最多再试 1 个来源。
- 抓取模式 `fast`、`clean` 都先尝试已启用的 HTTP 直连。关闭直连、遇到可回退的直连错误或只得到空正文时，插件按抓取顺序选择云端来源。`fast` 通常只试 1 个来源。只有 TinyFish 或 Crawl4AI 拒绝账户凭据（HTTP 401）时，才可能再试 1 个来源。余额不足（HTTP 402）或限流（HTTP 429）时，快速抓取停止。`clean` 优先使用 `cleanExtractProviders` 中的来源，最多试 3 个。
- 抓取没有单独云端总开关，由每个服务的启用开关、该服务的抓取开关和抓取顺序决定。旧 `cloudFetchEnabled: false` 被忽略。带查询参数或片段的网址只容许直连。
- 云端抓取拒绝私网、本机、保留地址、解析到这些地址的域名、带凭据或签名的链接以及受限路径；目标网站要求登录、人机验证或返回 HTTP 401/403 时停止抓取，不会切换另一家云端服务绕过。`DSH_WEB_HTTP_ALLOW_PRIVATE` 只影响直连调试，不放开云端边界。
- 只走直连时，关闭非 HTTP 服务的抓取开关，保留需要的搜索开关。只用某一家云端抓取时，关闭直连 HTTP，并关闭其他服务的抓取开关，只保留目标服务的抓取开关。
- 知乎只参与搜索，全网与站内是两组独立额度，插件不在调用前检查额度；额度耗尽或限流由服务端返回，用户可在设置页手动查询。
- 同一账户的多个凭据可能共享额度，逐槽读数不能相加。凭据槽跳过空槽并保留真实槽号；鉴权失败会轮换到下一个可用槽，配额或限流错误不会通过换 Key 绕过。
- 未配置 Key 时，支持匿名接口的来源只使用官方公开或匿名接口；配置 Key 后，启用且具备能力的来源直接调用官方账户业务端点，可能按服务商套餐计费。来源因额度、限流或鉴权失败退出时，路由按失败类别和回退规则尝试下一来源。

真实出网主机和发送内容见[安全边界](requirements/SAFETY.md)。按任务配置和验收见[操作指南](GUIDE.md)。
