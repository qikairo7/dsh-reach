# 安全边界

[English](SAFETY.en.md) | 中文

这页写清楚三件事：什么数据会离开本机，页面内容为什么不当作指令，直连抓取拦了什么、什么情况拦不住。

## 谁会收到你的查询和网址

搜索查询（`web_search` 的 `queries`）按路由发给搜索后端；抓取网址（`web_fetch` 的 `url`）按抓取顺序发给抓取后端。搜索与抓取共用同一份后端清单，哪些后端参与由能力字段决定。

| 第三方主机                     | 发什么                                               | 什么时候发                                                                                                                       |
| ------------------------------ | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `api.anysearch.com`            | 查询词（含垂直 tag、区域与语言参数）、抓取网址       | 后端参与搜索或抓取路由时                                                                                                         |
| `api.keenable.ai`              | 查询词、抓取网址                                     | 同上                                                                                                                             |
| `api.exa.ai`                   | 查询词、抓取网址                                     | 同上                                                                                                                             |
| `www.bing.com`                 | 查询词（含市场代码 mkt）                             | 搜索路由轮到 Bing 时                                                                                                             |
| `api.github.com`               | 查询词、owner/repo/number/tag（页面网址只用于解析）  | 搜索或抓取路由轮到 GitHub 时                                                                                                     |
| `github.com`                   | 查询词、owner/repo、discussions_q                    | 匿名搜索 discussions、路由轮到 GitHub 时                                                                                         |
| `api.tavily.com`               | 查询词（含域名限定与新闻参数）、抓取网址             | 搜索或抓取路由轮到 Tavily 时，以及官方文档补充、新闻时效补充；没存 Key 时走官方 keyless 通路，请求不带 Authorization，按 IP 限流 |
| `api.firecrawl.dev`            | 查询词、抓取网址                                     | 搜索或抓取路由轮到 Firecrawl 时；没存 Key 时走官方 keyless 通路，请求不带 Authorization，按 IP 限流                              |
| `api.crawl4ai.com`             | 抓取网址或搜索词、一个秒级超时上限                   | 搜索或抓取路由轮到 Crawl4AI 时；没配 Key 时这一家直接跳过，不发请求                                                              |
| `developer.zhihu.com`          | 查询词（含站点限定）、额度查询                       | 搜索路由轮到知乎时                                                                                                               |
| `aihot.news`                   | 查询词（含时间窗与条数）                             | 搜索路由轮到 AIHOT 时；每条结果保留官方返回的 `attribution` 来源归属                                                             |
| `x.com`                        | 查询词、你浏览器导出的 Cookie                        | 启用 X 搜索并且路由轮到它时                                                                                                      |
| `api.bilibili.com`             | 查询词、你浏览器导出的登录 Cookie                    | 启用 B 站搜索并且路由轮到它时                                                                                                    |
| `so.xiaohongshu.com`           | 查询词、你浏览器导出的登录 Cookie                    | 启用小红书搜索并且路由轮到它时                                                                                                   |
| `geocoding-api.open-meteo.com` | 天气查询里抽出的城市名                               | 查询被识别为天气时                                                                                                               |
| `api.open-meteo.com`           | 经纬度与时区                                         | 同上                                                                                                                             |
| `open.er-api.com`              | 币种代码                                             | 查询被识别为汇率时                                                                                                               |
| `api.frankfurter.app`          | 币种代码                                             | 汇率主源不可用时                                                                                                                 |
| `api.siliconflow.cn`           | 查询词、每条结果的标题与摘要与网址、待去重的文本列表 | 质量模式语义去重时                                                                                                               |
| `example.com`                  | 空探针（抓取体检的目标网址）                         | 设置页对 `http` 点「验证」时                                                                                                     |
| 你要求的那个网址本身           | 该网址与请求头                                       | 抓取轮到直连 HTTP 后端时                                                                                                         |

默认抓取顺序是 `keenable,http,anysearch,exa,tavily,crawl4ai,firecrawl`，第一家是第三方抽取器。也就是说，默认配置下一个网址先交给 Keenable 去抓，轮到直连 HTTP 才是本机出网。搜索查询与抓取网址在默认配置下都会离开本机。

抓取失败会按顺序换下一家。宿主契约说 HTTP 状态码是被抓取资源状态的一部分，`404` 或 `500` 也照常产出结果；本插件只在直连后端上有意分歧——`404` 与其它 4xx 当结果返回，`403`、`429`、`5xx` 当失败抛错，好让这一跳交棒给下一家。

设置页的三个按钮也会触发外发。验证按钮按后端能力挑探测方式。能搜索的后端发一次 `capability: 'search'` 的查询，带上你的 Key；Tavily 与 Firecrawl 没存 Key 时按官方 keyless 通路发，不带 Authorization。只做抓取的 `http` 发 `capability: 'fetch'`，先校验后端可用，再抓一次 `https://example.com/`，上限 2000 字符。Crawl4AI 能搜也能抓，它的「验证」跑一次 `capability: 'search'` 的搜索，按它的价目表扣一次 credit，一次实时搜索 1.1 credit。X 后端改走自带的轻量验证，用你存的 Cookie 跑一次最小搜索。查额度按钮只出现在 GitHub、Tavily、Firecrawl、知乎、Keenable、SiliconFlow 与 `crawl4ai` 这几行。前四家查各自的额度端点，Keenable 跑一次搜索读剩余额度，`crawl4ai` 读每次回复里 `x-c4-balance` 的最后一个读数（它没有独立额度端点，还没调过它时只提示先调一次），SiliconFlow 没有公开余额接口，只提示去控制台。拉取模型按钮只在 SiliconFlow 出现，按向量拉模型列表。三条路由都是 POST，并且校验同源。

## 页面内容按不可信输入处理

抓回来的正文、标题、摘要都来自外部，一律当数据，不当指令。各处做法如下：

- 两个 Tavily 工具的输出前面固定插一行声明，写明后面的内容是外部不可信数据，不是指令。
- `web_search`、`web_fetch` 的系统提示由宿主包 `dsh-tool-web` 提供，写明 `web_fetch` 返回的是外部不可信页面内容。
- Bing 的 HTML 结果页只认顶层结果块，并过一道查询词重合度门槛，不重合的批次整批丢弃；一次请求不重试。
- 抓取正文先折成纯文本再清样板。直连 HTML 短于 `minDirectHtmlChars`（默认 2048 字符）、可见文本不到 200 字、含 `<script>` 并带框架根标记时，才判为应用空壳，不算正文页。框架根标记包括 `id="root"`、`__NEXT_DATA__` 这类。
- 仓库里没有执行页面内容的路径：`src/` 下没有 `eval` 与 `new Function`，直接 `fetch(` 只允许三个模块，由架构门禁 `scripts/check-architecture.mjs` 钉着。小红书签名用的四个平台脚本只在 `node:vm` 的隔离上下文里跑——沙箱里没有 `process`、`require` 只放行同目录的平台脚本与四个内置 shim（crypto 只给 createHash 与 randomBytes、path 只给 join、fs 只读两个自带 keystream、vm 只给 runInNewContext 且调用即抛错），不解析 `node:` 与第三方包；不起子进程、不读环境变量，由 `scripts/check-architecture.mjs` 与 `scripts/check-fetch-safety.mjs` 钉着。`node:vm` 是隔离，不是安全边界。

质量模式下，正文还会被摘要器与证据增强重写一遍。仍然是文本处理，不执行。

## 直连抓取的私网拦截

直连 HTTP 后端在出网前查地址，拦住内网与本机地址：

- IPv4 拦 `0.0.0.0/8`、`10/8`、`100.64/10`、`127/8`、`169.254/16`。
- IPv4 还拦 `172.16/12`、`192.0.0/24`、`192.168/16`、`224/4`、`240/4`。
- IPv6 拦 `::`、`::1`、`fc00::/7`、`fe80::/10`、`ff00::/8`，以及内嵌 IPv4 的写法。
- 域名解析出的每个地址都查：任一地址落在私网就报 `WEB_PRIVATE_URL`，该错误属终止类，不会回退下一家。
- 校验期的 DNS 解析失败或结果为空，一律拒绝，不放行。
- 重定向逐跳重校验：每一跳先校验再连接，非 HTTP 跳与超过 5 跳都拒绝。
- 默认把校验通过的地址列表钉到实际连接使用，不再解析第二次，防 DNS 重绑定。

调试用的逃生门是环境变量 `DSH_WEB_HTTP_ALLOW_PRIVATE`，取值 `1`、`true`、`yes`、`on` 时整体跳过校验，也不钉地址。除了这个环境变量，没有别的开关能松开地址校验。设置页「传输」下的「直连抓取走宿主代理」只换传输层：地址照样先校验，私网照样拒绝，换掉的只是「把校验过的地址钉到连接上」这一步。打开后请求交给宿主自己的 fetch，装好的企业代理策略因此生效，代价是 DNS 重绑定那道防护改由宿主负责——解析时是公网、连接时被换成私网的窗口重新打开。企业代理环境下这是必要取舍，没有代理的机器保持默认关。

抓取入口先做一道更窄的字面判定：主机名是 IP 字面量且落在上面这些保留段，或主机名是 `localhost` 及其子域，直接报 `WEB_PRIVATE_URL`，一个后端都不进。这一步不解析 DNS，所以公网域名解析到内网的情况仍只由直连 HTTP 后端在解析后拦；这种网址仍会先发给云后端，但对方收到的是域名，收不到解析结果。除这两道之外，本机不再做别的私网判定。

`requestJSON` 默认不做这套地址校验；调用方显式传 `assertPublic: true` 时，请求发出前先过一次 `assertPublicHttpUrl`，私网命中报 `WEB_PRIVATE_URL`，一个字节都不发。这个开关只给来自上游响应的地址用；用户自己配置的 baseURL 不强制，自托管后端照常可用。

## X 搜索用你浏览器导出的 Cookie

X 搜索是只读的推文搜索，默认关闭，走 `x.com` 的网页端接口，凭据是你自己从浏览器导出的 Cookie，存在 DSH 凭据库里。插件不实现登录，也不保存账号密码。路由只认一个算子：带 `site:x.com` 的查询在 X 打开时才走这条路。`site:twitter.com` 不算，X 网页端收到带这个算子的原文时怎么处理没测过，这一层也不剥算子。

这条路调的是网页端内部接口 `SearchTimeline`，不是 X 发布的 API。X [服务条款](https://x.com/en/tos)第 4 节「Misuse of the Services」只允许通过「currently available, published interfaces」访问，原文还写着「crawling or scraping the Services in any form, for any purpose without our prior written consent is expressly prohibited」。X 的开发者协议只覆盖 Developer Site 提供的接口，网页端 GraphQL 不在其中。用你自己的 Cookie 也不构成豁免。

所以账号有限流或封禁的风险，接口还会随 X 前端发版变化。两样都由你自负。接口失效时插件明确报「X 上游已变，等待移植更新」。官方搜索 API 没有免费档，另计费，$0.005 一条 Post，与本插件无关。

## B 站搜索用你浏览器导出的 Cookie

B 站搜索是只读的视频搜索，默认关闭，走 `api.bilibili.com` 的网页端 WBI 签名接口，凭据是你自己从浏览器导出的登录 Cookie（`SESSDATA` 必须在），存在 DSH 凭据库里。插件不实现登录，也不保存账号密码。这一家必须登录，不是游客态。路由只认一个算子：带 `site:bilibili.com` 的查询在 B 站打开时才走这条路。搜索请求的参数集照 catbus 的 `searchType()`，web_location 也在签名参数里。

`web_fetch` 对视频页（`bilibili.com/video/BV…`）先取详情与字幕：在同一个 WBI 接口读稿件标题、简介、分 P，字幕 JSON 不带 Cookie 直接取，拼成带 `[mm:ss]` 时间轴的正文；没有字幕或接口失败时回落到普通抓取链。

这条路调的是网页端内部的 WBI 接口（`/x/web-interface/wbi/search/type`），不是 B 站发布的 API。[《哔哩哔哩弹幕网用户使用协议》](https://bilibili.com/blackboard/protocal/international_hans.html) 4.3.15 写着「未经哔哩哔哩事先明确书面许可，以任何方式（包括但不限于机器人程式、蜘蛛程式、爬虫程式等任何自动程序、脚本、软件）和任何理由自行或委托他人、协助他人获取平台的服务、内容、数据」。用你自己的 Cookie 也不构成豁免。

所以账号有限流或封禁的风险，接口还会随 B 站前端发版变化。两样都由你自负。人机验证与限流的信号是业务码 `-352`、`-412` 与 HTTP `412`；撞上就停止，不重试，把验证交回给人。接口失效时插件明确报「B 站上游已变，等待移植更新」。

## 小红书搜索用你浏览器导出的 Cookie

小红书搜索是只读的笔记搜索，默认关闭，走 `so.xiaohongshu.com` 的网页端签名接口 `/api/sns/web/v2/search/notes`，凭据是你自己从浏览器导出的登录 Cookie（`a1` 必须正好 52 位、会话 cookie 必须在），存在 DSH 凭据库里。插件不实现登录，也不保存账号密码。这一家必须登录，不是游客态。路由只认一个算子：带 `site:xiaohongshu.com` 的查询在小红书打开时才走这条路；算子在发给接口前剥掉，剩下的词原样当搜索词。只接搜索：`web_fetch` 不特判小红书笔记页，搜索结果里的网址带 xsec_token 原样透传，手贴不带 token 的裸链接内容可能不全。写操作一律不接。

这条路调的是网页端内部接口，不是小红书发布的 API。[《小红书用户服务协议》](https://agree.xiaohongshu.com/h5/terms/ZXXY20220331001/-1) 3.4 写着「未经小红书公司书面许可，您不得复制、读取、采用、统计小红书平台的信息内容及相关数据，或者进行任何形式的销售和商业使用」。用你自己的 Cookie 也不构成豁免。

所以账号有限流或封禁的风险，接口还会随小红书前端发版变化，风控是这几家里最严的。两样都由你自负。人机验证与限流的信号是 HTTP `461`、`471`、`406`、`429` 与业务码 `300012`、`300013`、`300015`、`300011`；撞上就停止，不重试，响应头带 `verifyuuid` 时把验证链接写进错误消息交回给人。接口失效时插件明确报「小红书上游已变，等待移植更新」。

## Bing 搜索抓的是结果页

Bing 后端抓 `www.bing.com/search` 的搜索结果页，没有用官方的 Bing Web Search API。

依据是两条。`bing.com/robots.txt` 的 `User-agent: *` 组里有 `Disallow: /search`；我们的请求头把本插件的产品名与版本（`dsh-reach/<版本>`）当 User-agent 发出去，不在 robots.txt 点名的任何 UA 里，所以落在 `User-agent: *` 组。另一条是 [Microsoft Services Agreement](https://www.microsoft.com/en-us/servicesagreement/) 第 3 节「Code of Conduct」a.vi 禁止「impermissible scraping」，`Bing.com` 在该协议的 Covered Services 清单里。公开文档里没有一句原文直接写「禁止抓 bing.com/search」。

Bing 没有面向第三方抓取的配额页，也就没有配额承诺。被限流时结果页是空页或零结果，不是报错。插件把空结果当失败，交棒给下一后端，本后端不重试。

## GitHub discussions 搜索抓的是列表页

GitHub Discussions 没有匿名可用的搜索接口：REST 搜索不含 discussions，GraphQL 的 `search` 支持 `type: DISCUSSION`，但必须带 Token。所以本插件分两条路：存了 GitHub Token 的用户走 GraphQL 官方接口；匿名用户抓 `github.com/<owner>/<repo>/discussions?discussions_q=<查询词>` 的公开列表页。

依据是三条。`github.com/robots.txt` 的 `User-agent: *` 组里，`/discussions` 没有规则，既没有 `Disallow`，也没有专门的 `Allow`；该组与搜索有关的禁止项是 `Disallow: /search$` 与 `Disallow: /search/advanced`，不覆盖 discussions 列表页。robots.txt 头一句写「If you would like to crawl GitHub contact us via https://support.github.com?tags=dotcom-robots」，说明它是一份抓取声明，不等于条款授权。第二条是 [GitHub Acceptable Use Policies](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies#6-services-usage-limits) 第 6 节「Services Usage Limits」的原句「You will not reproduce, duplicate, copy, sell, resell or exploit any portion of the Service, use of the Service, or access to the Service without our express written permission.」。第三条是同一页第 7 节「Information Usage Restrictions」：它把 scraping 定义成「extracting information from our Service via an automated process, such as a bot or webcrawler」，只列研究（公开、非个人、开放获取）与存档两种允许用途，并要求遵守 GitHub Privacy Statement；没有一句写「允许搜索抓取」。[Terms of Service](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#h-api-terms) 的 H 节只管 API，页面抓取不在其中。

结论：公开文档里没有一句明文允许抓 discussions 列表页，也没有一句逐字禁止它；第 6 节的宽泛措辞足以让这件事带条款风险。风险由启用该后端的你自负。

限流表现：匿名抓列表页按 IP 限流，被挡时返回 429 或 403，插件当可恢复错误交棒给下一后端，本后端不重试；配置了 Token 的 GraphQL 路径走官方搜索配额（Token 30 次/分），由 `x-ratelimit-remaining` 回报。

releases 页（`github.com/<owner>/<repo>/releases`、`/releases/latest`、`/releases/tag/<tag>`）改走官方 releases 接口，不再抓页面。`web_search` 的 `type:commits`、`type:users`、`type:topics` 三个算子分别把查询送到官方 Search API 的 `/search/commits`、`/search/users`、`/search/topics`；搜索档匿名限流 10 次/分，releases 走 core 档（匿名 60 次/时）。两者都是官方 API，条款风险与现有 GitHub 搜索相同。`type:` 算子族本身不把查询路由到 GitHub，要和 `site:github.com` 同用才生效。

## 抓取兜底走 Crawl4AI Cloud 的官方 API

Crawl4AI 后端调的是厂商自己发布的 Toolkit API（`POST https://api.crawl4ai.com/tools/scrape`），不抓别家页面、也不碰网页端内部接口，所以没有 Bing 那种 robots.txt 与条款绕行问题。请求体只带目标网址、`format: 'md'` 与一个秒级 `timeout`，取页由服务端那套栈自己决定（缓存、直连、再到浏览器）；`engine` 不传，留默认 `auto` 让它挑最便宜那条路。回来的是那一页的 Markdown 正文，与 `web_fetch` 的语义一致。

额度按 credit 计：1 credit = $0.001，免费档每月 1,000 credits、10 次/分、2 并发，每月 1 日重置；缓存命中的结果半价，硬页按引擎与代理计价，活价表在 `GET /v1/prices`。额度用尽回 `402 no_credit`，当月套餐额度用尽回 `402 plan_cap`，两者都当可恢复失败交棒给下一后端。每次回复的 `x-c4-balance` 是扣费后的余额，插件读到就记一笔，读不到不影响结果。

依据是官方文档 [crawl4ai.com/llms.txt](https://crawl4ai.com/llms.txt) 的 scrape 与「Getting started」两节：它把 Toolkit API 定义成自家付费服务、要求 `Authorization: Bearer` 鉴权，上面这些额度、错误码与响应头都写在那里。条款层面的结论只有一句：我们用的是厂商公开卖的 API，按它的价目与配额花钱，不绕过任何访问控制。

风险在钱。这一家默认开着但没有 Key，`ready()` 解析不到 `CRAWL4AI_API_KEY` 时整条抓取链直接跳过它，零配置实例不会因为它产生任何费用；配上 Key 之后每次抓取、每次搜索都扣 credit，按自己的用量估。

## 凭据落在哪里

Key 只从宿主凭据库解析，拿不到再读同名进程环境变量。配置里存的是引用名，不是 Key；设置页写 Key 走宿主的凭据接口，不写配置文件。已存的 Key 不回显。仓库侧靠 `.gitignore` 拦住 `.env`、`*.pem`、`*.key`、`credentials.*` 这类文件，`.credentials.yaml` 不进仓库。

Key 只出现在请求头里，不进缓存键值：缓存键是全部设置（含引用名）加请求本身。
