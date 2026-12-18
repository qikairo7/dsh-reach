# 配置

本文只说明配置入口和生成事实。字段默认值、来源目录与角色顺序都由代码生成，手改会漂移。

## 插件详情页的设置区

打开“插件 > 已安装插件 > DSH-Reach”。设置项位于插件详情页的设置区。

保存后由宿主写进当前 profile。配置文件只保存凭据引用名，Key 本体进入宿主凭据库。

## 来源

<!-- gen:backends start -->

| 后端 id      | 显示名       | 能力       | 要 Key 吗 | 免费边界                                                                             | 官网                                                         | 注册                                                        |
| ------------ | ------------ | ---------- | --------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ----------------------------------------------------------- |
| `anysearch`  | AnySearch    | 搜索、抓取 | 可选      | 免密钥匿名通道每日免费额度；达到额度即停止，不读取账号 Key 或 Pro 余额               | [anysearch.com/pricing](https://anysearch.com/pricing)       | [注册](https://www.anysearch.com/login?mode=signUp)         |
| `keenable`   | Keenable     | 搜索、抓取 | 可选      | 官方月度免费额度确认充足时优先使用，条件不足走免密钥通道；不使用预付积分             | [keenable.ai/pricing](https://keenable.ai/pricing)           | [注册](https://app.keenable.ai/signup)                      |
| `tavily`     | Tavily       | 搜索、抓取 | 可选      | 能确认免费的账户额度优先，条件不足走免密钥通路，按服务端限流                         | [tavily.com/pricing](https://www.tavily.com/pricing)         | [注册](https://app.tavily.com)                              |
| `firecrawl`  | Firecrawl    | 搜索、抓取 | 可选      | 免密钥搜索与抓取，由服务端按 IP 限流；不读取账号 Key，不消耗账户积分                 | [firecrawl.dev/pricing](https://www.firecrawl.dev/pricing)   | [推荐链接](https://www.firecrawl.dev/referral?rid=WUS6B3V8) |
| `tinyfish`   | TinyFish     | 搜索、抓取 | 必需      | 有 Key 时先查官方钱包余额，余额大于 0 才参与自动搜索与抓取；余额归零或查询失败时跳过 | [agent.tinyfish.ai/wallet](https://agent.tinyfish.ai/wallet) | [获取 Key](https://agent.tinyfish.ai/api-keys)              |
| `crawl4ai`   | Crawl4AI     | 搜索、抓取 | 必需      | 有 Key 即参与自动搜索与抓取，余额在服务商后台查看；余额归零时服务端拒绝后跳过        | [crawl4ai.com/pricing](https://crawl4ai.com/pricing)         | [推荐链接](https://crawl4ai.com/r/qhyqhy-aaf3)              |
| `zhihu`      | 知乎全网搜索 | 搜索       | 必需      | 全网与站内分别使用自然日免费额度；额度不足即停止，不使用付费余额                     | [developer.zhihu.com/docs](https://developer.zhihu.com/docs) | [注册](https://developer.zhihu.com)                         |
| `zhihu-site` | 知乎站内搜索 | 搜索       | 必需      | 站内使用自然日免费额度；额度不足即停止，不使用付费余额                               | [developer.zhihu.com/docs](https://developer.zhihu.com/docs) | [注册](https://developer.zhihu.com)                         |
| `exa`        | Exa          | 搜索、抓取 | 不需要    | 免密钥 MCP 通道，按服务端限流；不读取账号 Key 或赠送额度                             | [exa.ai/pricing](https://exa.ai/pricing)                     | [注册](https://dashboard.exa.ai)                            |
| `http`       | 直连 HTTP    | 抓取       | 不需要    | 从本机直连，不消耗第三方抓取额度                                                     | 无                                                           | 不需要                                                      |

<!-- gen:backends end -->

表由来源目录生成。表中的账户档位描述服务商账户，不代表自动路由会消费付费余额。自动路由只执行经免费预算确认的路径、有 Key 即可用的 keyed 路径，以及存有 Key 且官方预付余额大于 0 的 prepaid 路径。

AnySearch、Firecrawl 和 Exa 的自动搜索与抓取使用匿名访问。免 Key 只表示调用不读取账号 Key，仍受每日免费额度或服务端限流约束。Tavily 存有 Key 时会先查官方 usage，只有能确认免费账户额度时才用该额度发送，条件不足回落免密钥通路。要使用账户额度，你先在 Tavily 服务商后台关闭按量付费，再在设置页逐槽启用“已在服务商关闭按量付费”确认项，默认关闭。换 Key 或引用后确认自动撤销，重新验证后才能再次生效。确认项只代表服务商状态，不等同实际账单。Keenable 存有 Key 时会先查官方 usage 与 billing，只有 UTC 当月免费额度确认充足时才用该额度发送，预付余额不作证明，条件不足回落公开路径。额度上限 100,000 单位，插件保守保留 1,000 单位安全余量，多槽共享同一额度池。插件不阻止其他工具或进程消耗同一账号额度。注册账号或填写 Key 不会扩大其它自动路径的免费额度。Keenable 的逐槽额度点查只展示混合余额，不能证明免费。`Crawl4AI` 存有 Key 即参与自动搜索与抓取，余额归零时服务端拒绝后跳过；设置页不查询余额，余额在服务商后台查看。TinyFish 存有 Key 时先查官方钱包余额，余额大于 0 才参与自动搜索与抓取，余额归零或查询失败时跳过。Keenable、Tavily、Firecrawl、TinyFish 和知乎在用户点查对应槽额度时，插件只发官方只读余额请求；无法取得数值时只显示已连接。知乎需要 Access Secret。

## 凭据

字段表中以 `ApiKeyEnv` 结尾的项是宿主凭据引用名。读取顺序是先查宿主凭据库，再读同名环境变量。保存后的 Key 不回显，也不写入配置、缓存键或日志。

## 路由

下表列出多来源模式的并行后端。前缀列是快速模式开头试的几家。标“沿用设置层顺序”的行表示该意图不指定前缀。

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

角色表是候选顺序。来源关闭、缺少必要凭据、额度不能确认或 URL 不满足云端条件时，实际路由会跳过该来源。`Crawl4AI` 和 TinyFish 也在候选顺序中；`Crawl4AI` 有 Key 即放行，余额归零时服务端拒绝后跳过，余额在服务商后台查看；TinyFish 有 Key 时先查官方余额，余额大于 0 才放行，余额归零或查询失败时跳过。

## 字段

字段表按插件详情页的设置区顺序生成。“说明”来自当前界面文案。

<!-- gen:fields start -->

| 字段                       | 默认值                                                            | 取值范围                                                                | 说明                                                                                                                                 |
| -------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `searchMode`               | `auto`                                                            | `auto`、`fast`、`quality`                                               | 自动选择来源，按顺序快速查找，或综合多方结果。                                                                                       |
| `fetchMode`                | `fast`                                                            | `fast`、`clean`                                                         | 快速优先直连，干净优先抽取正文。带查询参数或片段的网址只走直连。                                                                     |
| `qualityMaxEngines`        | 4                                                                 | 1～8                                                                    | 首轮并行搜索的来源数（1–8）。补搜和抓取另计。                                                                                        |
| `qualityExcludedProviders` | 空                                                                | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，例如 tavily,firecrawl；留空不排除。                                                                               |
| `fastPrimaryProvider`      | 空                                                                | 字符串                                                                  | 后端 id，例如 keenable；留空按角色表顺序，关掉意图路由时按默认顺序。                                                                 |
| `fastMaxFallbacks`         | 5                                                                 | 0～5                                                                    | 首选失败后再试几家（0-5）；默认 5 表示把快速前缀试完，没配 Key 被跳过的后端不占名额。                                                |
| `cleanExtractProviders`    | `keenable,anysearch,exa`                                          | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，按优先顺序。                                                                                                      |
| `intentRouting`            | `true`                                                            | `true`、`false`                                                         | 命中技术、新闻或中文社区路由时改用角色表顺序。                                                                                       |
| `languageRouting`          | `true`                                                            | `true`、`false`                                                         | 检测查询语言并传给 Tavily 与 AnySearch。                                                                                             |
| `fetchViaHostProxy`        | `false`                                                           | `true`、`false`                                                         | 关：把校验过的地址钉到连接上，装好的企业代理接管不了这条连接。开：请求交给宿主的 fetch，代理策略生效，DNS 重绑定的防护改由宿主负责。 |
| `cloudFetchEnabled`        | `false`                                                           | `true`、`false`                                                         | 仅允许启用的服务接收公开网址。                                                                                                       |
| `officialDocsEnabled`      | `true`                                                            | `true`、`false`                                                         | 结果未命中官方域时补一次受限搜索。                                                                                                   |
| `newsFreshnessEnabled`     | `true`                                                            | `true`、`false`                                                         | 新闻查询的免费结果太旧时补一次新闻搜索。                                                                                             |
| `chineseSearchOrder`       | `anysearch,keenable,zhihu,exa,tavily,firecrawl,crawl4ai,tinyfish` | 逗号分隔的后端 id                                                       | 只在快速模式且关掉意图路由时用于含汉字的查询；开着时按角色表顺序。                                                                   |
| `defaultSearchOrder`       | `anysearch,keenable,exa,tavily,firecrawl,crawl4ai,tinyfish`       | 逗号分隔的后端 id                                                       | 只在快速模式且关掉意图路由时用于其余查询；开着时按角色表顺序。                                                                       |
| `fetchOrder`               | `http,anysearch,keenable,exa,tavily,firecrawl,crawl4ai,tinyfish`  | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，按回退顺序。                                                                                                      |
| `cleanFetchOrder`          | `http,keenable,anysearch,exa,tavily,firecrawl,crawl4ai,tinyfish`  | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，按回退顺序。                                                                                                      |
| `anysearchEnabled`         | `true`                                                            | `true`、`false`                                                         | 免费额度池，搜索与抓取都能用。                                                                                                       |
| `anysearchApiKeyEnv`       | `ANYSEARCH_API_KEY`                                               | 环境变量名                                                              | 例如 ANYSEARCH_API_KEY。Key 本体写在下面的密钥框里。                                                                                 |
| `anysearchBaseURL`         | `https://api.anysearch.com`                                       | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `anysearchSearchEnabled`   | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `anysearchFetchEnabled`    | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `anysearchTag`             | 空                                                                | 字符串                                                                  | 留空走通用搜索。                                                                                                                     |
| `anysearchZone`            | `auto`                                                            | `auto`、`cn`、`intl`                                                    | 自动由服务端判断；另外两个把区域钉死。                                                                                               |
| `anysearchCleanContent`    | `true`                                                            | `true`、`false`                                                         | 抓取时是否清洗返回的正文。                                                                                                           |
| `keenableEnabled`          | `true`                                                            | `true`、`false`                                                         | 带月度额度的免费池。                                                                                                                 |
| `keenableApiKeyEnv`        | `KEENABLE_API_KEY`                                                | 环境变量名                                                              | 例如 KEENABLE_API_KEY。Key 本体写在下面的密钥框里。                                                                                  |
| `keenableBaseURL`          | `https://api.keenable.ai`                                         | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `keenableSearchEnabled`    | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `keenableFetchEnabled`     | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `exaEnabled`               | `true`                                                            | `true`、`false`                                                         | 神经搜索加自带 reader。                                                                                                              |
| `exaApiKeyEnv`             | `EXA_API_KEY`                                                     | 环境变量名                                                              | 例如 EXA_API_KEY。Key 本体写在下面的密钥框里。                                                                                       |
| `exaBaseURL`               | `https://api.exa.ai`                                              | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `exaSearchEnabled`         | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `exaFetchEnabled`          | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `tavilyEnabled`            | `true`                                                            | `true`、`false`                                                         | 允许在能确认免费的情况下使用 Tavily。                                                                                                |
| `tavilyApiKeyEnv`          | `TAVILY_API_KEY`                                                  | 环境变量名                                                              | 例如 TAVILY_API_KEY。Key 本体写在下面的密钥框里。                                                                                    |
| `tavilyBaseURL`            | `https://api.tavily.com`                                          | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `tavilySearchEnabled`      | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `tavilyFetchEnabled`       | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `tavilyIncludeAnswer`      | `true`                                                            | `true`、`false`                                                         | 把 Tavily 的答案并进 web_search 正文。                                                                                               |
| `firecrawlEnabled`         | `true`                                                            | `true`、`false`                                                         | 允许在能确认免费的情况下使用 Firecrawl。                                                                                             |
| `firecrawlApiKeyEnv`       | `FIRECRAWL_API_KEY`                                               | 环境变量名                                                              | 例如 FIRECRAWL_API_KEY。Key 本体写在下面的密钥框里。                                                                                 |
| `firecrawlBaseURL`         | `https://api.firecrawl.dev`                                       | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `firecrawlSearchEnabled`   | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `firecrawlFetchEnabled`    | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `tinyfishEnabled`          | `true`                                                            | `true`、`false`                                                         | 有 Key 时先查官方预付余额，余额大于 0 才参与自动搜索与抓取；余额归零或查询失败时跳过。                                               |
| `tinyfishApiKeyEnv`        | `TINYFISH_API_KEY`                                                | 环境变量名                                                              | 例如 TINYFISH_API_KEY。Key 本体写在下面的密钥框里。                                                                                  |
| `tinyfishBaseURL`          | `https://api.search.tinyfish.ai`                                  | 字符串                                                                  | 留空用默认搜索地址。                                                                                                                 |
| `tinyfishFetchBaseURL`     | `https://api.fetch.tinyfish.ai`                                   | 字符串                                                                  | 留空用默认抓取地址。                                                                                                                 |
| `tinyfishSearchEnabled`    | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `tinyfishFetchEnabled`     | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `crawl4aiEnabled`          | `true`                                                            | `true`、`false`                                                         | 有 Key 即参与，余额在服务商后台查看。                                                                                                |
| `crawl4aiApiKeyEnv`        | `CRAWL4AI_API_KEY`                                                | 环境变量名                                                              | 例如 CRAWL4AI_API_KEY。Key 本体写在下面的密钥框里。                                                                                  |
| `crawl4aiBaseURL`          | `https://api.crawl4ai.com`                                        | 字符串                                                                  | 清空后这一家不参与抓取。                                                                                                             |
| `crawl4aiSearchEnabled`    | `true`                                                            | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `crawl4aiFetchEnabled`     | `true`                                                            | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `zhihuEnabled`             | `true`                                                            | `true`、`false`                                                         | 通过开发者 API 搜索中文社区内容。                                                                                                    |
| `zhihuApiKeyEnv`           | `ZHIHU_API_KEY`                                                   | 环境变量名                                                              | 填 Access Secret 的引用名，例如 ZHIHU_API_KEY。Secret 本体写在下面的密钥框里。                                                       |
| `zhihuBaseURL`             | `https://developer.zhihu.com`                                     | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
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

| 取值     | 行为                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------- |
| `auto`   | 默认，沿用服务原有路径。普通 API 使用宿主 `fetch`，无代理时直连；Exa 保留原有公开地址校验后的直连路径。 |
| `direct` | 应用直连。跳过应用 HTTP 代理，只连接公开目标地址。系统 VPN、TUN 或系统代理仍可能接管流量。              |
| `host`   | 跟随宿主。使用 DSH 的宿主 `fetch` 与代理规则，并尊重 `NO_PROXY`。命中排除项或没有可用代理时可能直连。   |

`NO_PROXY` 只在宿主代理策略生效时起作用。`host` 和 `auto` 中走宿主 `fetch` 的请求会按它排除代理，`direct` 不经过应用代理，也不读取该列表。应用直连不等于公网直出，系统 VPN、TUN 或系统代理仍可接管流量。网络模式不会在连接失败、限流或拒绝时自动切换出口重发。云端抓取仍由 `cloudFetchEnabled` 显式开启，私网、凭据与签名边界不变。

例如，希望 AnySearch（默认 `api.anysearch.com`）和 Keenable（默认 `api.keenable.ai`）跳过应用代理，Firecrawl（默认 `api.firecrawl.dev`）和 Exa（实际 MCP 地址 `mcp.exa.ai/mcp`）跟随宿主代理时，可分别把前两者设为 `direct`，后两者设为 `host`。这些选择需要按服务手动设置，插件不会按域名后缀或查询语言判断线路。要让某个服务真正经过宿主代理，还要确认该域名不在 `NO_PROXY` 中。

## 运行时边界

- 搜索模式 `auto`、`fast`、`quality` 只在调用数和并行度上不同，免费预算都在真实调用前执行。
- 抓取模式 `fast`、`clean` 都先尝试 HTTP 直连。云端来源只由 `cloudFetchEnabled` 放行，默认关闭。
- 云端抓取拒绝私网地址、凭据参数、签名链接和片段。挑战页、登录墙与空壳不会被当作正文。
- 知乎的全网与站内是两组独立自然日额度。中文查询需要两组额度都可用，否则自动路由跳过知乎。
- 同一账户的多个凭据可能共享额度。逐槽读数不能相加。共享额度在当天扣减后，新探测返回更高值也不会恢复已扣减的余量。
- 自动路由没有付费兜底。匿名额度用尽、限流或鉴权失败时，来源按路由顺序退出。

真实出网主机和发送内容见[安全边界](requirements/SAFETY.md)。按任务配置和验收见[操作指南](GUIDE.md)。
