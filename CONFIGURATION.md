# 配置

[English](CONFIGURATION.en.md) | 中文

这页写给已经装好插件的人：15 个后端，各家的配置字段、默认值与免费额度都在这里。

## 在哪里改

打开「插件 > 已安装插件 > DSH-Reach」。配置内嵌在这个详情页里，插件没有单独的设置页。

保存后由宿主写进当前 profile（DSH 的一套插件与设置目录）。凭据不在配置里：配置只存引用名，Key 本体进宿主凭据库，见下一节。

## 后端

插件向宿主注册 15 个后端，另有两条自动路由。模型面的工具名由宿主定义，本插件不改。

<!-- gen:backends start -->

| 后端 id      | 显示名       | 能力       | 档位    | 要 Key 吗      | 额度                                                                                                                                       | 官网                                                                        | 注册                                                        |
| ------------ | ------------ | ---------- | ------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `anysearch`  | AnySearch    | 搜索、抓取 | free    | 可选           | 1,000 次/日，按账号共享，00:00 UTC 重置                                                                                                    | [anysearch.com/pricing](https://anysearch.com/pricing)                      | [注册](https://www.anysearch.com/login?mode=signUp)         |
| `keenable`   | Keenable     | 搜索、抓取 | free    | 可选           | 100,000 次/月，每月在组织创建日重置                                                                                                        | [keenable.ai/pricing](https://keenable.ai/pricing)                          | [注册](https://app.keenable.ai/signup)                      |
| `tavily`     | Tavily       | 搜索、抓取 | paid    | 可选           | 1,000 credits/月，每月 1 日重置                                                                                                            | [tavily.com/pricing](https://www.tavily.com/pricing)                        | [注册](https://app.tavily.com)                              |
| `firecrawl`  | Firecrawl    | 搜索、抓取 | paid    | 可选           | 1,000 credits/月（Search 2 credits/10 条≈5,000 条，Scrape 1 credit/页），不用卡；用推荐链接注册多送 20,000 credits，3 个月有效，每用户一次 | [firecrawl.dev/pricing](https://www.firecrawl.dev/pricing)                  | [推荐链接](https://www.firecrawl.dev/referral?rid=WUS6B3V8) |
| `crawl4ai`   | Crawl4AI     | 搜索、抓取 | paid    | 必需           | 1,000 credits/月，每月 1 日重置（免费档 10 次/分、2 并发，1 credit = $0.001，缓存命中半价）；搜索 1.1 credit/次                            | [crawl4ai.com/pricing](https://crawl4ai.com/pricing)                        | [推荐链接](https://crawl4ai.com/r/qhyqhy-aaf3)              |
| `zhihu`      | 知乎全网搜索 | 搜索       | free    | 必需           | 知乎搜索 5,000 次/天（开放平台「各接口限免额度」）；限免额度以开放平台页面为准                                                             | [developer.zhihu.com/docs](https://developer.zhihu.com/docs)                | [注册](https://developer.zhihu.com)                         |
| `zhihu-site` | 知乎站内搜索 | 搜索       | free    | 必需           | 各接口 5,000 次/天，与全网搜索分开计                                                                                                       | [developer.zhihu.com/docs](https://developer.zhihu.com/docs)                | [注册](https://developer.zhihu.com)                         |
| `aihot`      | AIHOT        | 搜索       | free    | 不需要         | 无需 Key；robots.txt 写明限流 60 次/分                                                                                                     | [aihot.news](https://aihot.news)                                            | [API 页](https://aihot.news/agent?tab=api)                  |
| `exa`        | Exa          | 搜索、抓取 | free    | 必需           | 每月 $10 + 完成注册一次性 $10（不过期），每月 1 日重置不累积；10 QPS；本插件用 auto 档非 Lite，$10 约 1,400 次                             | [exa.ai/pricing](https://exa.ai/pricing)                                    | [注册](https://dashboard.exa.ai)                            |
| `bing`       | Bing         | 搜索       | keyless | 不需要         | 未核实，官网没有对第三方抓取的配额页                                                                                                       | [bing.com](https://www.bing.com)                                            | 不需要                                                      |
| `github`     | GitHub       | 搜索、抓取 | free    | 可选           | 搜索 10 次/分（Token 30 次/分）；抓取 60 次/时（Token 5,000 次/时）                                                                        | [GitHub 搜索限流](https://docs.github.com/en/rest/search/search#rate-limit) | [建 Token](https://github.com/settings/tokens)              |
| `x`          | X 搜索       | 搜索       | free    | 必需（Cookie） | 用你自己的 X 登录 cookie 走网页端，无额度概念，受 X 网页限流；官方 API 另计费与本插件无关                                                  | [x.com](https://x.com)                                                      | [登录](https://x.com)                                       |
| `bilibili`   | B 站         | 搜索、抓取 | free    | 必需（Cookie） | 用你自己的 B 站登录 cookie 走网页端，受网页限流                                                                                            | [bilibili.com](https://www.bilibili.com)                                    | [登录](https://www.bilibili.com)                            |
| `xhs`        | 小红书       | 搜索       | free    | 必需（Cookie） | 用你自己的小红书登录 cookie 走网页端，风控最严，受网页限流                                                                                 | [xiaohongshu.com](https://www.xiaohongshu.com)                              | [登录](https://www.xiaohongshu.com)                         |
| `http`       | 直连 HTTP    | 抓取       | free    | 不需要         | 你的机器直接出网，没有第三方额度                                                                                                           | 无                                                                          | 不需要                                                      |

<!-- gen:backends end -->

额度是 2026-12-02 从各家官网抄的原文口径，随时会变，以官网为准。Bing 没有对第三方抓取的公开配额页，只写定性的话。

SiliconFlow 不是搜索或抓取 provider，不在上表：它是质量模式语义去重用的模型服务，`BAAI/bge-m3` 向量模型免费，注册即用（[邀请链接](https://cloud.siliconflow.cn/i/E3nhNFP4)）。

`tavily` 与 `firecrawl` 是付费后端，排在默认搜索顺序和默认抓取顺序的尾部兜底。没存 Key 时两家走官方 keyless 通路：不带鉴权头，按 IP 限流，不消耗账号额度，所以「要 Key 吗」一列写「可选」。`tavily` 还承担官方文档补充与新闻时效补充的那一次受限搜索。`bing` 是唯一的免 Key 档位，排在免费栈之后、付费尾部之前。`github` 与 `aihot` 不要 Key 也能用。

### anysearch 这条路径上的大小上限

anysearch 这一路有自己更严的大小与超时上限。超限按可回退失败处理，自动换下一家。具体数值由代码负责，本页不重复抄写。

### 不填 Key 时的真实可用面

一个 Key 都不配时插件照常能搜能抓，但真正答话的面比后端名单窄得多，别按 15 个后端估：

- 质量模式下没 Key 时：知乎不可用，匿名额度用尽的后端随即退出，稳定答话的基本只剩一两家。AI 新闻类多一家 AIHOT。
- `bing` 与 `github` 不进默认并行集合，什么时候轮到见角色表与默认顺序。
- 抓取侧不额外要 Key。`tavily` 与 `firecrawl` 没 Key 时走 keyless 通路，位置仍在付费尾部，免费栈答话时轮不到。

## 凭据怎么给

字段表里所有名字以 `ApiKeyEnv` 结尾的项都只是引用名，默认值就是环境变量名。真正的 Key 填在设置页凭据区的密钥框里，通过宿主的凭据接口写进凭据库，不进配置文件。

解析顺序是固定的：先查宿主凭据库，拿不到或为空再读同名进程环境变量。界面里填过的 Key 优先；CI 里可以直接给环境变量。

已存的 Key 不回显，密钥框总是空的；重填就覆盖。多把 Key 的引用名在主名后加编号，按顺序取，遇到第一个缺失即停。`x` 只有一个 Cookie 框，Bing、AIHOT 与直连 HTTP 没有凭据框。

`x`、`bilibili` 与 `xhs` 的 Cookie 框粘浏览器导出的整段 Cookie，形如 `k1=v1; k2=v2`。中间的分号和空格照原样保留，整段放在一行里；只粘其中一个值会认证失败。

凭据区的按钮按后端能力出现：能搜索的行验证搜索，只做抓取的行验证抓取。发往哪些主机见[安全边界](docs/requirements/SAFETY.md)。

保存被拒绝时页面给出错误提示，能区分的情况写明是哪一种，分不清时只提示检查填写的值。整数项填错小数会当场标无效，保存按钮禁用。提示只属于当前这次打开的页面，关掉即消失，被宿主重读配置清不掉，改动字段或保存成功才清。调试用的环境变量 `DSH_WEB_HTTP_ALLOW_PRIVATE` 置 `1`、`true`、`yes` 或 `on` 时，直连抓取整体跳过地址校验，没有别的开关能松开它。

## 默认顺序与意图路由

四个顺序字段管路由。顺序里写后端 id，用逗号分隔。

| 字段                 | 默认顺序                                                      |
| -------------------- | ------------------------------------------------------------- |
| `chineseSearchOrder` | `zhihu,keenable,anysearch,exa,bing,tavily,crawl4ai,firecrawl` |
| `defaultSearchOrder` | `keenable,anysearch,exa,bing,tavily,crawl4ai,firecrawl`       |
| `fetchOrder`         | `keenable,http,anysearch,exa,tavily,crawl4ai,firecrawl`       |
| `cleanFetchOrder`    | `keenable,anysearch,exa,http,tavily,crawl4ai,firecrawl`       |

上表是默认值。何时被读到见下一段。

搜索取名单分三种情况。质量模式取角色表的并行集合。快速模式且意图路由开着时取角色表的前缀，前缀为空的通用意图回落到设置链。快速模式且意图路由关掉时按设置链走，含汉字的查询走中文顺序，其余查询走默认顺序。抓取不受意图路由影响，按快速或干净顺序逐家回退；两个顺序里直连 HTTP 的位置不同，快速模式先试直连，干净模式把直连放到抽取引擎之后。

快速模式串行回退。第一个就绪的后端只等单次超时的一半就换下一家，后面的后端用完整超时。整条链的真实尝试家数有上限，没配 Key 被跳过的后端不占名额。首选后端非空时先把它提到首位。一个不答的首位因此不会拖住整条链。

下表是角色表。并行集合列是质量模式一次并行问的后端；前缀列是快速模式开头试的几家。标「沿用设置层顺序」的行表示该意图不指定前缀。

<!-- gen:roles start -->

| 语言 | 意图    | 质量模式并行集合                 | 快速模式前缀                          |
| ---- | ------- | -------------------------------- | ------------------------------------- |
| 中文 | 通用    | `zhihu,keenable,anysearch`       | 沿用设置层顺序                        |
| 中文 | 技术    | `zhihu,keenable,anysearch`       | `keenable,anysearch,zhihu,github,exa` |
| 中文 | 新闻    | `zhihu,keenable,anysearch`       | `zhihu,keenable,anysearch,exa`        |
| 中文 | AI 新闻 | `aihot,keenable,anysearch,zhihu` | `aihot,zhihu,keenable,anysearch,exa`  |
| 英文 | 通用    | `keenable,anysearch`             | 沿用设置层顺序                        |
| 英文 | 技术    | `keenable,anysearch`             | `keenable,anysearch,github,exa`       |
| 英文 | 新闻    | `keenable,anysearch`             | `keenable,anysearch,exa`              |
| 英文 | AI 新闻 | `aihot,keenable,anysearch`       | `aihot,keenable,anysearch,exa`        |

<!-- gen:roles end -->

`x` 不在上面这张表里，也不在任何默认顺序里。只有算子能把它叫进来：查询带 `site:x.com`（含子域）且 X 开关打开时，它排在并行集合与快速链的首位。不带算子的查询轮不到 X，X 关着时带算子也不生效。

## 配置字段

字段按设置页顺序排列。「取值范围」一列写枚举值或上下限；「说明」一列写这一项的作用。

<!-- gen:fields start -->

| 字段                           | 默认值                                                        | 取值范围                                                                | 说明                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `searchMode`                   | `quality`                                                     | `fast`、`quality`                                                       | 质量模式合并免费源后排序，并增强前五条证据；快速模式单后端按顺序。                                                                   |
| `fetchMode`                    | `fast`                                                        | `fast`、`clean`                                                         | 快速优先直连 HTTP；干净优先正文抽取引擎。                                                                                            |
| `qualityMaxEngines`            | 4                                                             | 1～8                                                                    | 质量模式一次并行查询几个引擎（1-8）。                                                                                                |
| `qualityExcludedProviders`     | 空                                                            | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，例如 tavily,firecrawl；留空不排除。                                                                               |
| `fastPrimaryProvider`          | 空                                                            | 字符串                                                                  | 后端 id，例如 keenable；留空按角色表顺序，关掉意图路由时按默认顺序。                                                                 |
| `fastMaxFallbacks`             | 5                                                             | 0～5                                                                    | 首选失败后再试几家（0-5）；默认 5 表示把快速前缀试完，没配 Key 被跳过的后端不占名额。                                                |
| `cleanExtractProviders`        | `keenable,anysearch,exa`                                      | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，按优先顺序。                                                                                                      |
| `intentRouting`                | `true`                                                        | `true`、`false`                                                         | 命中技术、新闻或中文社区路由时改用角色表顺序。                                                                                       |
| `languageRouting`              | `true`                                                        | `true`、`false`                                                         | 检测查询语言并传给 Tavily 与 AnySearch。                                                                                             |
| `fetchViaHostProxy`            | `false`                                                       | `true`、`false`                                                         | 关：把校验过的地址钉到连接上，装好的企业代理接管不了这条连接。开：请求交给宿主的 fetch，代理策略生效，DNS 重绑定的防护改由宿主负责。 |
| `officialDocsEnabled`          | `true`                                                        | `true`、`false`                                                         | 结果未命中官方域时补一次受限搜索。                                                                                                   |
| `newsFreshnessEnabled`         | `true`                                                        | `true`、`false`                                                         | 新闻查询的免费结果太旧时补一次新闻搜索。                                                                                             |
| `chineseSearchOrder`           | `zhihu,keenable,anysearch,exa,bing,tavily,crawl4ai,firecrawl` | 逗号分隔的后端 id                                                       | 只在快速模式且关掉意图路由时用于含汉字的查询；开着时按角色表顺序。                                                                   |
| `defaultSearchOrder`           | `keenable,anysearch,exa,bing,tavily,crawl4ai,firecrawl`       | 逗号分隔的后端 id                                                       | 只在快速模式且关掉意图路由时用于其余查询；开着时按角色表顺序。                                                                       |
| `fetchOrder`                   | `keenable,http,anysearch,exa,tavily,crawl4ai,firecrawl`       | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，按回退顺序。                                                                                                      |
| `cleanFetchOrder`              | `keenable,anysearch,exa,http,tavily,crawl4ai,firecrawl`       | 逗号分隔的后端 id                                                       | 逗号分隔的后端 id，按回退顺序。                                                                                                      |
| `anysearchEnabled`             | `true`                                                        | `true`、`false`                                                         | 免费额度池，搜索与抓取都能用。                                                                                                       |
| `anysearchApiKeyEnv`           | `ANYSEARCH_API_KEY`                                           | 环境变量名                                                              | 例如 ANYSEARCH_API_KEY。Key 本体写在下面的密钥框里。                                                                                 |
| `anysearchBaseURL`             | `https://api.anysearch.com`                                   | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `anysearchSearchEnabled`       | `true`                                                        | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `anysearchFetchEnabled`        | `true`                                                        | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `anysearchTag`                 | 空                                                            | 字符串                                                                  | 留空走通用搜索。                                                                                                                     |
| `anysearchZone`                | `auto`                                                        | `auto`、`cn`、`intl`                                                    | 自动由服务端判断；另外两个把区域钉死。                                                                                               |
| `anysearchCleanContent`        | `true`                                                        | `true`、`false`                                                         | 抓取时是否清洗返回的正文。                                                                                                           |
| `keenableEnabled`              | `true`                                                        | `true`、`false`                                                         | 带月度额度的免费池。                                                                                                                 |
| `keenableApiKeyEnv`            | `KEENABLE_API_KEY`                                            | 环境变量名                                                              | 例如 KEENABLE_API_KEY。Key 本体写在下面的密钥框里。                                                                                  |
| `keenableBaseURL`              | `https://api.keenable.ai`                                     | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `keenableSearchEnabled`        | `true`                                                        | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `keenableFetchEnabled`         | `true`                                                        | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `exaEnabled`                   | `true`                                                        | `true`、`false`                                                         | 神经搜索加自带 reader。                                                                                                              |
| `exaApiKeyEnv`                 | `EXA_API_KEY`                                                 | 环境变量名                                                              | 例如 EXA_API_KEY。Key 本体写在下面的密钥框里。                                                                                       |
| `exaBaseURL`                   | `https://api.exa.ai`                                          | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `exaSearchEnabled`             | `true`                                                        | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `exaFetchEnabled`              | `true`                                                        | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `bingEnabled`                  | `true`                                                        | `true`、`false`                                                         | 免 Key 的搜索保底，不需要任何凭据。抓的是搜索结果页，条款风险见安全边界。                                                            |
| `bingBaseURL`                  | `https://www.bing.com`                                        | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `bingMarket`                   | 空                                                            | 字符串                                                                  | 非空时作为 mkt 发送；留空由 Bing 自行本地化。                                                                                        |
| `githubEnabled`                | `true`                                                        | `true`、`false`                                                         | 通过官方 API 搜索代码与 issue。                                                                                                      |
| `githubApiKeyEnv`              | `GITHUB_TOKEN`                                                | 环境变量名                                                              | 可选，匿名请求也能用。Token 本体写在下面的密钥框里。                                                                                 |
| `githubBaseURL`                | `https://api.github.com`                                      | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `githubSearchEnabled`          | `true`                                                        | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `githubFetchEnabled`           | `true`                                                        | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `tavilyEnabled`                | `true`                                                        | `true`、`false`                                                         | 付费后端，作为搜索的最后一层兜底；没 Key 时走官方 keyless 通路。                                                                     |
| `tavilyApiKeyEnv`              | `TAVILY_API_KEY`                                              | 环境变量名                                                              | 例如 TAVILY_API_KEY。Key 本体写在下面的密钥框里。                                                                                    |
| `tavilyBaseURL`                | `https://api.tavily.com`                                      | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `tavilySearchEnabled`          | `true`                                                        | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `tavilyFetchEnabled`           | `true`                                                        | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `tavilyIncludeAnswer`          | `true`                                                        | `true`、`false`                                                         | 把 Tavily 的答案并进 web_search 正文。                                                                                               |
| `firecrawlEnabled`             | `true`                                                        | `true`、`false`                                                         | 付费后端，作为抓取的最后一层兜底；没 Key 时走官方 keyless 通路。                                                                     |
| `firecrawlApiKeyEnv`           | `FIRECRAWL_API_KEY`                                           | 环境变量名                                                              | 例如 FIRECRAWL_API_KEY。Key 本体写在下面的密钥框里。                                                                                 |
| `firecrawlBaseURL`             | `https://api.firecrawl.dev`                                   | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `firecrawlSearchEnabled`       | `true`                                                        | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `firecrawlFetchEnabled`        | `true`                                                        | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `crawl4aiEnabled`              | `true`                                                        | `true`、`false`                                                         | 第二层反爬抓取兜底，排在 Tavily 之后；没配 Key 时由它自动退出链路。                                                                  |
| `crawl4aiApiKeyEnv`            | `CRAWL4AI_API_KEY`                                            | 环境变量名                                                              | 例如 CRAWL4AI_API_KEY。Key 本体写在下面的密钥框里。                                                                                  |
| `crawl4aiBaseURL`              | `https://api.crawl4ai.com`                                    | 字符串                                                                  | 清空后这一家不参与抓取。                                                                                                             |
| `crawl4aiSearchEnabled`        | `true`                                                        | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `crawl4aiFetchEnabled`         | `true`                                                        | `true`、`false`                                                         | 关掉后不参与抓取路由。                                                                                                               |
| `zhihuEnabled`                 | `true`                                                        | `true`、`false`                                                         | 通过开发者 API 搜索中文社区内容。                                                                                                    |
| `zhihuApiKeyEnv`               | `ZHIHU_API_KEY`                                               | 环境变量名                                                              | 填 Access Secret 的引用名，例如 ZHIHU_API_KEY。Secret 本体写在下面的密钥框里。                                                       |
| `zhihuBaseURL`                 | `https://developer.zhihu.com`                                 | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `zhihuSearchEnabled`           | `true`                                                        | `true`、`false`                                                         | 关掉后不参与搜索路由。                                                                                                               |
| `zhihuSearchMode`              | `global`                                                      | `global`、`site`                                                        | 全网搜整个知乎；站内只搜查询自带的站点。                                                                                             |
| `zhihuIncludeMetadata`         | `true`                                                        | `true`、`false`                                                         | 摘要里加作者、赞同与评论数。                                                                                                         |
| `httpEnabled`                  | `true`                                                        | `true`、`false`                                                         | 不经第三方抽取器直接抓页面，不需要凭据。                                                                                             |
| `aihotEnabled`                 | `true`                                                        | `true`、`false`                                                         | AI 新闻源，不需要凭据。                                                                                                              |
| `aihotBaseURL`                 | `https://aihot.news`                                          | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `xToolsEnabled`                | `false`                                                       | `true`、`false`                                                         | 只读推文搜索，默认关闭。用你导出的 Cookie 走网页端接口，不是官方 API，风险自负。打开后只对带 site:x.com 的查询生效。                 |
| `xToolsCookieRef`              | `X_COOKIE`                                                    | 环境变量名                                                              | 填浏览器导出的 Cookie 引用名，例如 X_COOKIE。Cookie 本体写在下面的密钥框里。                                                         |
| `bilibiliToolsEnabled`         | `false`                                                       | `true`、`false`                                                         | 开着时把带 site:bilibili.com 的查询交给它。默认关闭，需要你自己的登录 cookie。                                                       |
| `bilibiliToolsCookieRef`       | `BILIBILI_COOKIE`                                             | 环境变量名                                                              | 填浏览器导出的 Cookie 引用名，例如 BILIBILI_COOKIE。Cookie 本体写在下面的密钥框里。                                                  |
| `xhsToolsEnabled`              | `false`                                                       | `true`、`false`                                                         | 开着时把带 site:xiaohongshu.com 的查询交给它。默认关闭，需要你自己的登录 cookie，风控最严。                                          |
| `xhsToolsCookieRef`            | `XIAOHONGSHU_COOKIE`                                          | 环境变量名                                                              | 填浏览器导出的 Cookie 引用名，例如 XIAOHONGSHU_COOKIE。Cookie 本体写在下面的密钥框里。                                               |
| `siliconflowEnabled`           | `true`                                                        | `true`、`false`                                                         | 质量模式语义去重的 BGE 向量。                                                                                                        |
| `siliconflowApiKeyEnv`         | `SILICONFLOW_API_KEY`                                         | 环境变量名                                                              | 例如 SILICONFLOW_API_KEY。Key 本体写在下面的密钥框里。                                                                               |
| `siliconflowBaseURL`           | `https://api.siliconflow.cn/v1`                               | 字符串                                                                  | 留空用默认地址。                                                                                                                     |
| `siliconflowEmbeddingsEnabled` | `true`                                                        | `true`、`false`                                                         | 用向量把近乎重复的结果去掉。要 SiliconFlow Key，缺 Key 时开关开着也不跑。                                                            |
| `siliconflowEmbeddingModel`    | `BAAI/bge-m3`                                                 | 字符串                                                                  | 语义去重用的模型 id。                                                                                                                |
| `semanticDedupThreshold`       | 0.95                                                          | 0～1                                                                    | 余弦相似度超过这条线算重复（0-1），越大留得越多。                                                                                    |
| `enrichEnabled`                | `true`                                                        | `true`、`false`                                                         | 抓取前几条结果正文并重新生成摘要。                                                                                                   |
| `enrichTopN`                   | 5                                                             | 0～10                                                                   | 参与增强的前几条结果（0-10）。                                                                                                       |
| `enrichSummaryMinChars`        | 800                                                           | 1 以上                                                                  | 增强摘要能写的最短长度。                                                                                                             |
| `enrichSummaryMaxChars`        | 1500                                                          | 1 以上                                                                  | 增强摘要能写的最长长度。                                                                                                             |
| `requestTimeoutMs`             | 30000                                                         | 1 以上                                                                  | 单次后端调用最多等多久。                                                                                                             |
| `maxFetchChars`                | 200000                                                        | 1 以上                                                                  | web_fetch 最多返回多少字符。                                                                                                         |
| `maxSnippetChars`              | 4000                                                          | 1 以上                                                                  | 每条搜索摘要最多多少字符。                                                                                                           |
| `minDirectHtmlChars`           | 2048                                                          | 1 以上                                                                  | 直连 HTML 短于这个字符数就当作应用空壳，不是正文页。                                                                                 |
| `searchCacheTtlMs`             | 300000                                                        | 1 以上                                                                  | 一条搜索答案缓存多久。                                                                                                               |
| `searchCacheMaxEntries`        | 200                                                           | 1 以上                                                                  | 缓存最多留几条搜索答案。                                                                                                             |
| `fetchCacheTtlMs`              | 600000                                                        | 1 以上                                                                  | 抓下来的页面缓存多久。                                                                                                               |
| `fetchCacheMaxEntries`         | 100                                                           | 1 以上                                                                  | 缓存最多留几个抓取的页面。                                                                                                           |
| `fallbackFailureClasses`       | `quota,auth,bot-wall,transient,invalid-response,unknown`      | `quota`、`auth`、`bot-wall`、`transient`、`invalid-response`、`unknown` | 全不选表示任何失败都直接中止，不换下一家。                                                                                           |
| `breakerFailureThreshold`      | 3                                                             | 1 以上                                                                  | 连续失败多少次后开始冷却。                                                                                                           |
| `breakerCooldownMs`            | 300000                                                        | 1 以上                                                                  | 熔断后这个后端停多久。                                                                                                               |

<!-- gen:fields end -->

## 提高 web_search 摘要上限

`web_search` 每条摘要的上限归宿主包 `dsh-tool-web` 的 `searchSummaryMaxChars`，默认 800 字符，以宿主文档为准。同包的 `fetchMaxOutputChars` 默认 200,000，与摘要上限是两件事。本插件设置页里的 `maxSnippetChars` 管插件喂给结果的摘要长度，改不了工具输出上限。

这一项写在 agent preset（一份 agent 的插件与工具清单）`preset-standard` 的 `tool-web` 行里。那一行只声明 `fetch: true` 与 `searchTimeoutMs: 60000`，没有 `searchSummaryMaxChars`。本插件的 bundle patch 改不了 preset 自己的 config。

改法是在你自己的 patch 层（覆盖 profile 配置的一层 YAML）里按 id 覆盖 `preset-standard`。按 id 打补丁是整键替换：给这个条目写 `config` 时，`plugins` 这一整段会被换成你写的版本，旧子项先卸载，不做逐项深合并。所以要把 preset 的 `plugins` 列表整段抄过去，只在 `tool-web` 那一段加上上限。

`<profile>` 是 profile 名，本仓库的示例用 `web`。拿现成的清单用 `dsh <profile> --dump-config`，输出里找 `- id: preset-standard`。把它的 `plugins` 整段复制进 profile 的 `cordis.patch.yml`，或复制进 `--patch` 指定的覆盖文件。然后把 `tool-web` 的 `config` 改成下面这样，2000 是你要的上限：

```yaml
- id: preset-standard
  config:
    plugins:
      # Copy the rest from --dump-config; only the tool-web entry is shown here.
      - id: tool-web
        name: '@deepseek-ai/dsh-tool-web'
        config:
          fetch: true
          searchTimeoutMs: 60000
          searchSummaryMaxChars: 2000
```

覆盖层的合成顺序是：各 bundle 的 patch，然后 profile 自己的 `cordis.patch.yml`。之后是 `$DSH_HOME/cordis.patch.yml`（机器级，压过 profile 层，`$DSH_HOME` 默认是 `~/.dsh`），最后是命令行 `--patch` 按参数顺序叠加。放在后面的一层赢。

核对用 `--dump-config`，不启动实例：

```sh
dsh web --patch ./cordis.patch.yml --dump-config
```

输出里 `- id: preset-standard` 段的 `tool-web` 应出现 `searchSummaryMaxChars: 2000`。改完重启实例才生效。

## web_search 的条数是下界

质量管线的最终结果按条数上限截一次。看到上限条数且截断标记置位时，读作至少该条数，真实候选数不外传。
