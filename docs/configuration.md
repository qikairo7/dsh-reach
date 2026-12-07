# 配置

[English](configuration.en.md) | 中文

这页写给已经装好插件的人：15 个后端，各家的配置字段、默认值与免费额度都在这里。字段表由 [scripts/gen-doc-tables.mjs](../scripts/gen-doc-tables.mjs) 从代码里的 `SETTINGS_SPEC` 生成，`pnpm docs:check` 守着两份 key 集合相等。

## 在哪里改

打开「插件 > 已安装插件 > DSH-Reach」。配置内嵌在这个详情页里，插件没有单独的设置页。页面分四张卡，依次是搜索、抓取、后端与凭据、路由顺序与回退，字段按卡分组，总数见下面的字段表。折叠的分组有搜索卡的「质量参数」、抓取卡的「证据增强参数」「传输」、路由顺序与回退卡的「顺序表」「限额与缓存」和「回退与熔断」。后端与凭据卡的 15 个后端行里，11 个有一层「高级设置」，`x`、`bilibili`、`xhs` 与 `http` 没有。多数字段落在后端与凭据卡的各后端行里。

保存后由宿主写进当前 profile（DSH 的一套插件与设置目录）的设置。凭据不在配置里：配置只存引用名，Key 本体进宿主的凭据库，见下一节。

## 后端

插件向宿主的 `ctx.web` 注册 15 个后端，另加两条 `auto` 路由（`searchProvider: auto`、`fetchProvider: auto`）。模型面的工具名 `web_search`、`web_fetch` 由宿主包定义，本插件不改。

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

`tavily` 与 `firecrawl` 是付费后端，分别在默认搜索顺序和默认抓取顺序的尾部兜底。两家没存 Key 时走官方 keyless 通路：Tavily 在 `/search` 与 `/extract` 上带 `X-Tavily-Access-Mode: keyless` 头，Firecrawl 的 `/v2/search` 与 `/v2/scrape` 匿名可用。这类请求都不带 `Authorization`，按 IP 限流，不消耗账号额度，所以「要 Key 吗」列写「可选」。`tavily` 另外承担官方文档补充与新闻时效补充用的那一次受限搜索。`bing` 的档位是 `keyless`，这一档只有它一家，默认顺序里排在 `exa` 之后、付费尾部之前。`github` 与 `aihot` 的档位是 `free`，也都不要 Key：`github` 匿名也能用（搜索 10 次/分，抓取 60 次/时），`aihot` 本来就不要。

### anysearch 这条路径上的大小上限

anysearch 客户端把单次响应体的上限单独定在 2,000,000 字节，不沿用全局的 10,000,000 字节。这条路径上还有几层上限，单位不同，别混着读：

- 客户端读响应体按字节计，累计超过 2,000,000 字节就中止。搜索路径报 `WEB_INVALID_RESPONSE`，抓取路径报 `WEB_FETCH_TOO_LARGE`；两类都属于可回退失败，自动路由据此换下一家后端。
- 搜索响应的正文预算按字符计：一次响应里全部 `results[].content` 合计 200,000 字符，与官方插件同值。额度用尽后，后面结果的 content 变空串，条目不丢。
- 抓取正文在清洗后按字符截到 `maxFetchChars`，默认 200,000 字符。anysearch 的服务端先截在 50,000 字符，所以这一层在 anysearch 路径上不会触发，触发的是别家后端。
- anysearch 客户端的 HTTP 超时取 55 秒与 `requestTimeoutMs` 中的较大者；默认配置下整条链的截止更早（搜索 23 秒、抓取 25 秒），这个 55 秒只在没有更紧截止时兜底。

### 不填 Key 时的真实可用面

一个 Key 都不配时插件照常能搜能抓，但真正答话的面比后端名单窄得多，别按 15 个后端去估：

- 质量模式（默认）每次只扇出三家：`zhihu`、`keenable`、`anysearch`。`zhihu` 没有 Key 直接不可用，`anysearch` 的匿名额度用尽后回 HTTP 402，这一家随即熔断，于是稳定的只剩 `keenable` 一家；AI 新闻类查询多一家 `aihot`。
- `bing` 与 `github` 不进默认扇出：`bing` 是免 Key 地板，排在默认顺序的 `exa` 之后；`github` 只在快速模式的技术查询前缀里，质量模式要查询里出现 GitHub 引用才会把它加进扇出。
- 抓取侧不额外要 Key：`keenable` 的匿名抓取能跑通，`http` 直连也在抓取顺序里。
- `tavily` 与 `firecrawl` 没 Key 时走官方 keyless 通路，位置不变，仍在搜索与抓取的付费尾部兜底；前面的免费栈答话时轮不到它们。

## 凭据怎么给

字段表里所有名字以 `ApiKeyEnv` 结尾的项（X 是 `xToolsCookieRef`）都只是引用名，默认值就是环境变量名，例如 `ANYSEARCH_API_KEY`。真正的 Key 填在设置页凭据区的密钥框里，通过宿主的凭据接口写进凭据库，不进配置文件。

解析顺序是固定的：先查宿主凭据库（`ctx.credentials.resolve`），拿不到或为空再读同名进程环境变量。所以 CI 里可以直接给环境变量，界面里填过的 Key 优先。

已存的 Key 不回显，密钥框总是空的；重填就覆盖。用 Key 的后端最多 8 个 Key 框，引用名按主引用加 `_2`、`_3` 编号（例如 `ANYSEARCH_API_KEY_2`），解析时按顺序取，遇到第一个缺失就停。`x` 只有 1 个 Cookie 框，Bing、AIHOT 与直连 HTTP 没有凭据框。

`x`、`bilibili` 与 `xhs` 的 Cookie 框粘浏览器导出的整段 Cookie，形如 `k1=v1; k2=v2`。中间的分号和空格照原样保留，整段放在一行里；只粘其中一个值会认证失败。

凭据区的按钮按后端能力出现，出网清单见 [安全边界](SAFETY.md)。搜索行写「验证搜索」，发一次固定查询，带着你的 Key；`http` 只做抓取，按钮写「验证抓取」，改抓一次 `example.com` 体检；`github` 的抓取探针抓它自己声明的公开仓库页（`https://github.com/octocat/Hello-World`），因为它的 `fetch()` 认仓库页、issue 页、PR 页与 releases 页；`x` 用 Cookie 跑最小搜索。一次验证只跑一条腿，所以行状态也只写验过的那条：「搜索已验证」或「抓取已验证」。多 Key 时验证回包带上这次答话的槽位，结果注明「用的是第 N 把 Key」：第 1 把填错、第 2 把兜底答话时，不会再看着像刚填的那把是对的。知乎行按存着的 `zhihuSearchMode` 选探针：`global` 打知乎全网搜索（`zhihu`），`site` 打知乎站内搜索（`zhihu-site`），用户不用知道有两个 provider。直接调接口打当前模式不跑的那个知乎 provider 时，回的是模式不匹配的话（说清当前是哪种模式），不是 `provider is disabled`。「查额度」只出现在 GitHub、Tavily、Firecrawl、知乎、Keenable、Crawl4AI 与 SiliconFlow 这几行。前四家查各自的额度端点，Keenable 跑一次搜索读剩余额度，Crawl4AI 读每次回复里 `x-c4-balance` 的最后一个读数（它没有独立额度端点），SiliconFlow 没有公开余额接口，只提示去控制台。名单外的后端（`anysearch`、`exa`、`bing`、`aihot`、`http`、`x`、`bilibili`、`xhs`）直接回「没有额度接口」，不看有没有 Key。

保存被拒绝时页面自己画一行错误色的提示，写清是哪一种：配置已在别处改动、宿主拒绝了这次保存、连不上宿主、或 Key 没有写进去。页面拿不到宿主给出的具体拒绝原因；分不清原因的拒收只提示检查填写的值。15 个整数档位在输入时就按整数校验，填 2.5 这类小数当场标无效、保存按钮禁用，走不到宿主那一关。这一行只属于当前这次打开的设置页，关掉再打开就没了；同一次打开里它不随宿主重读配置消失，直到你改动某个字段或保存成功才清掉。

## 默认顺序与意图路由

四个顺序字段管路由。顺序里写后端 id，用逗号分隔。`scripts/check-order-sync.mjs` 会把这四条链与 `src/roles.ts` 的 `DEFAULT_SEARCH_ORDERS` 逐字比对。文档、patch 与代码任何一处漂移都会红。

| 字段                 | 默认顺序                                                      |
| -------------------- | ------------------------------------------------------------- |
| `chineseSearchOrder` | `zhihu,keenable,anysearch,exa,bing,tavily,crawl4ai,firecrawl` |
| `defaultSearchOrder` | `keenable,anysearch,exa,bing,tavily,crawl4ai,firecrawl`       |
| `fetchOrder`         | `keenable,http,anysearch,exa,tavily,crawl4ai,firecrawl`       |
| `cleanFetchOrder`    | `keenable,anysearch,exa,http,tavily,crawl4ai,firecrawl`       |

上表是默认值。何时被读到见下一段。

搜索取名单分三种情况：质量模式取角色表的 `quality` 集合，不读设置链；快速模式且 `intentRouting` 打开时取角色表的 `fast` 前缀，只有 `fast` 为空的通用意图回落到设置链；快速模式且 `intentRouting` 关掉时才完整按 `chineseSearchOrder` 的顺序走含汉字的查询，按 `defaultSearchOrder` 走其余查询。抓取不受这两项影响，按 `fetchOrder`（快速模式）或 `cleanFetchOrder`（干净模式）逐家回退；两个顺序里 `http` 的位置不同，快速模式先试直连，干净模式把直连放到抽取引擎之后。

快速模式是串行回退：首位只等 `requestTimeoutMs` 的一半（默认 15 秒）就换下一家，第二位起仍用完整超时。一个不答的首位因此不会再拖住整条链。

下表是角色表：`quality` 列是质量模式的并行集合，`fast` 列是快速模式的开头几家，快速模式按前缀逐个试，标「沿用设置层顺序」的行表示该意图不指定前缀。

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

`x` 不在上面这张表里，也不在任何默认顺序里，只有算子能把它叫进来：查询带上 `site:x.com`（含子域）且 `xToolsEnabled` 打开时，它排在质量模式扇出集合的首位、快速模式链的首位；不带算子的查询轮不到 X，X 关着时带算子也不生效。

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
| `fastMaxFallbacks`             | 1                                                             | 0～5                                                                    | 首选失败后再试几家（0-5）。                                                                                                          |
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

`fallbackFailureClasses` 默认六类全开：`quota`、`auth`、`bot-wall`、`transient`、`invalid-response`、`unknown`。

## 提高 web_search 摘要上限

`web_search` 每条摘要的上限不归本插件管，归宿主包 `dsh-tool-web` 的 `searchSummaryMaxChars`，默认 800 字符。同包的 `fetchMaxOutputChars` 默认 200,000，与摘要上限是两件事。本插件设置页里的 `maxSnippetChars`（默认 4000）管的是插件喂给结果的摘要长度，也改不了工具输出上限。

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

质量管线的最终结果按 `maxResults` 截一次，默认 10，候选更多时 `truncated` 置真，回包里的条数就是这个上限。真实候选数不外传：宿主的结果形状只有 `content`、`sources`、`truncated` 三格。所以看到 10 条且 `truncated: true`，要读成「至少 10 条」，实际候选更多。
