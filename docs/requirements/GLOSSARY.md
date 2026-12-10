# 领域术语表

给智能体碰遗留代码之前先读的词汇表。每个术语一句话定义，从使用者角度写它是什么、什么时候轮到它，不提实现。

代码落点一列给文件与导出符号，脚本逐条核对它真的存在且真的导出。定义与代码不一致时以代码为准，并回头改本表。

约束编号一列指向钉住这条语义的检查。编号改名或被删时，这里立刻变红。

与[代码地图](../../CODE-MAP.md)互指：那份按 import 关系回答文件在哪、谁依赖谁，本表回答词是什么意思、落在哪、被哪几条检查约束。

## 术语清单

共 27 条。

| #   | 术语                                                | 定义（使用者角度）                                                                                                  | 代码落点（文件 · 导出符号）                                                                                                                          | 相关术语                                       | 约束编号                                                        |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------- |
| 1   | 宿主工具 / Host tool                                | 你在对话里用的搜索与抓取入口，名字和入参保持不变，背后换成哪些来源你看不出来。                                      | src/index.ts · apply、Config；src/providers/router.ts · AutoSearchProvider、AutoFetchProvider                                                        | 后端、搜索模式、抓取模式                       | A23                                                             |
| 2   | 后端 / Provider                                     | 真正去问的那一家来源，一次搜索或抓取可能轮到它。                                                                    | src/catalog.ts · PROVIDER_CATALOG、PROVIDER_IDS、providerEntry；src/index.ts · createProviders                                                       | 能力、档位、凭据引用                           | A22、C88、C97、D5、C139、C140                                   |
| 3   | 能力 / Capability                                   | 这一家能干什么，只能搜索、只能抓取或两样都能，站内补充另算一种。                                                    | src/catalog.ts · ProviderCapability、providersWithCapability；src/providerRunner.ts · ProviderRunner                                                 | 后端、档位                                     | D12、C139                                                       |
| 4   | 档位 / Tier                                         | 这一家要不要花钱或填密钥才能稳定用，分免费、付费、免密钥三档。                                                      | src/catalog.ts · PROVIDER_CATALOG                                                                                                                    | 零 Key 可用面、凭据引用、扇出                  | C97、C82、C85                                                   |
| 5   | 搜索模式 / Search mode                              | 搜索是先把几家一起问完再挑好答案，还是问一家答一家就走。                                                            | src/settings.ts · SETTINGS_SPEC；src/providers/router.ts · AutoSearchProvider                                                                        | 抓取模式、扇出、废结果与快速回退               | C82、C83、C84、C85、C86、C87、C88、C192                         |
| 6   | 抓取模式 / Fetch mode                               | 抓页是直接读原文，还是先找一份干净的正文抽取再读。                                                                  | src/settings.ts · SETTINGS_SPEC；src/providers/router.ts · AutoFetchProvider                                                                         | 搜索模式、私网拦截、内部期限                   | C189、D34                                                       |
| 7   | 预置组合 / Preset                                   | 设置页一键套上的整组参数，调的还是上面两种模式及其参数，不引入第三种模式。                                          | src/client/catalog.ts · PRESETS、BACKENDS                                                                                                            | 搜索模式、抓取模式                             | C100、C101、C102、C103、C104                                    |
| 8   | 路由事实 / Routing facts                            | 一次提问开头就定下的几件事：问的是什么类型、要什么语言、带没带限定条件。                                            | src/routing.ts · RoutingFacts、routingFacts、resolveRouting                                                                                          | 意图、语言路由、查询算子                       | C90                                                             |
| 9   | 意图 / Intent                                       | 这次提问大概是哪类：新闻、技术、中文社区闲聊式提问或通用问题。AI 新闻不单列一档，是新闻意图带 AI 词时的角色表特行。 | src/intent.ts · SearchIntent、classifyIntent、isAiQuery；src/technical.ts · isTechnicalQuery                                                         | 路由事实、角色表、语言路由                     | C91、C52、D28                                                   |
| 10  | 角色表 / Search role                                | 按语言和意图预先排好的先问哪几家名单，质量模式与快速模式各取一份。                                                  | src/roles.ts · SEARCH_ROLES、searchRole、DEFAULT_SEARCH_ORDERS                                                                                       | 意图、语言路由、扇出                           | C82、C83、C86、C87                                              |
| 11  | 语言路由 / Language routing                         | 按提问是中文还是英文挑名单，中文提问默认带上中文社区那一家。                                                        | src/routing.ts · RoutingFacts；src/text.ts · detectLanguage、hasHan                                                                                  | 路由事实、角色表                               | C83、C90                                                        |
| 12  | 查询算子 / Query operator                           | 提问里 `site:`、`lang:`、`after:`、`before:` 这类写在词里的限定条件。                                               | src/query.ts · QuerySyntax、parseQuerySyntax；src/providers/shared.ts · operatorNote、queryWithoutOperators                                          | 路由事实、站点后端                             | C41、C42、C43、C44、C45、C46                                    |
| 13  | 站点后端 / Site backend                             | 只有带了对应站点限定才轮得到、且要用你自己登录态的那几家站内来源。                                                  | src/query.ts · SITE_BACKENDS、wantsX、wantsBilibili、wantsXhs                                                                                        | 查询算子、登录态来源                           | C42、C47、C189                                                  |
| 14  | 登录态来源 / Login-state source                     | 用你浏览器导出的登录 Cookie 去问站内内容的那条路，默认关着。                                                        | src/settings.ts · DEFAULT_SETTINGS；src/providers/x.ts · XProvider；src/providers/bilibili.ts · BilibiliProvider；src/providers/xhs.ts · XhsProvider | 站点后端、凭据引用                             | C47                                                             |
| 15  | 凭据引用 / Credential reference                     | 配置里存的只是去哪拿密钥的名字，真密钥不落在配置文件里。                                                            | src/settings.ts · SETTINGS_SPEC；src/credentials.ts · KeyResolver、createKeyResolver                                                                 | 后端、登录态来源、多 Key 轮换                  | C9、C10、C11、C92、D6、D7、D8、D9、D10、D11、L1、L2、L3、L4、L5 |
| 16  | 多 Key 轮换 / Multi-key rotation                    | 同一家配了好几个密钥时轮着用，一个失效不连累整条链。                                                                | src/keyring.ts · createMultiKeyProvider、resolveKeyCandidates、shouldRotateKey；src/settings.ts · MAX_KEY_REFS                                       | 凭据引用                                       | C92、D10、D11                                                   |
| 17  | 零 Key 可用面 / Zero-key surface                    | 什么都不填密钥也能搜出东西的那部分能力，靠免密钥和自带额度的来源撑着。                                              | src/catalog.ts · keylessSearchFallback、paidSearchFallback；src/roles.ts · SEARCH_ROLES                                                              | 档位、扇出、废结果与快速回退                   | C82、C85、D5                                                    |
| 18  | 扇出 / Fan-out                                      | 质量模式下同时问好几家再把答案拼起来，一家不答不拖累整趟。                                                          | src/quality.ts · QualityEngine、normalizeUrl；src/intent.ts · qualityPair                                                                            | 搜索模式、角色表、补充搜索、语义去重、证据增强 | C48、C49、C55、C88                                              |
| 19  | 废结果与快速回退 / Weak result and fast fallback    | 快速模式里答得太空的那一家不算数，换下一家试，但不为它空转。                                                        | src/providers/router.ts · AutoFetchProvider、AutoSearchProvider；src/providerRunner.ts · ProviderRunner                                              | 搜索模式、失败分类与可恢复、熔断冷却           | C23、C24、C25、C187、C191                                       |
| 20  | 失败分类与可恢复 / Failure class and recoverability | 出错分成额度、鉴权、人机墙、暂时故障、回包不对、未知六类，只有可恢复且在名单里的才换下一家。                        | src/errors.ts · FailureClass、FAILURE_CLASSES、classifyFailure、isRecoverable、webError；src/settings.ts · DEFAULT_SETTINGS                          | 废结果与快速回退、熔断冷却                     | A8、A11、A12、A13、A14、A15、C13、C27、C30、C32、C33            |
| 21  | 熔断冷却 / Breaker cooldown                         | 一家连着坏几次就先晾一阵，过段时间再试，不必每次都等它超时。                                                        | src/providerRunner.ts · ProviderHealth.blocked、ProviderHealth.exhausted、ProviderHealth.success；src/settings.ts · DEFAULT_SETTINGS                 | 失败分类与可恢复、凭据引用                     | C33                                                             |
| 22  | 实时直答 / Realtime answer                          | 天气、汇率这类有现成答案的问题不去搜网页，直接给数。                                                                | src/realtime.ts · realtimeSearch、parseWeatherQuery、parseFxQuery                                                                                    | 路由事实、内部期限                             | C188                                                            |
| 23  | 证据增强 / Enrichment                               | 把排在前面的几条结果打开读正文，各附一小段摘要，方便你判断能不能用。                                                | src/enrich.ts · enrichSources、SourceFetcher；src/summarize.ts · summarizeContent                                                                    | 扇出、语义去重                                 | D23、D34                                                        |
| 24  | 补充搜索 / Supplement                               | 主问的结果缺官方文档或缺带日期的新鲜来源时，再定向补一趟。                                                          | src/quality.ts · QualityEngine；src/catalog.ts · PROVIDER_CATALOG                                                                                    | 扇出、意图                                     | C48、C49、C50                                                   |
| 25  | 语义去重 / Semantic dedup                           | 网址不一样但内容几乎一样的两条只留一条，省得你重复读。                                                              | src/quality.ts · QualityEngine；src/embeddings.ts · SiliconFlowEmbeddings；src/settings.ts · SETTINGS_SPEC                                           | 扇出、凭据引用                                 | C34                                                             |
| 26  | 内部期限 / Internal deadline                        | 插件自己定的整趟最长耗时，到了就停在这里交差，不是你手动取消。                                                      | src/deadline.ts · internalDeadlineMs、fetchDeadlineMs、remainingMs、HOST_TOOL_DEADLINE_MS；src/cache.ts · ResultCache                                | 失败分类与可恢复、实时直答                     | C34、C35、C35B、C36、C37、D15、C186、C187                       |
| 27  | 私网拦截 / Private-network block                    | 直连抓取时地址落在内网或本机就直接拒绝，不换下一家交棒。                                                            | src/host.ts · assertPublicLiteralHost、assertPublicHttpUrl、isPrivateAddress、BLOCKED_IPV4_RANGES；src/pinnedFetch.ts · fetchPinned                  | 抓取模式、内部期限                             | B1、B2、B3、B4、B5、B6、B7、C15、C17、C22、Q03                  |

缓存与设置规格这两条常被顺带用到，但不单独立词：一句不提实现的使用者定义写不出来。

缓存落在 `src/cache.ts` 与 `src/cacheKey.ts`，编号 C6、C7、C26、C53、D16。

设置规格落在 `src/settings.ts` 的 `SETTINGS_SPEC` 与 `DEFAULT_SETTINGS`，编号 A16、A17、A19、C54、C135、D1、D2、D3、D4、D17、D25。

## 关系

术语之间的关系只分三种：包含、依赖、特例。

| 关系 | 表述                                                                                                                                         |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 包含 | 宿主工具包含两条路：`web_search` 走搜索模式，`web_fetch` 走抓取模式。后端清单按能力与档位两个维度切。                                        |
| 包含 | 扇出包含三步：并行问几家、合并去重（含语义去重）、证据增强。问完还缺料时由补充搜索接棒。                                                     |
| 依赖 | 路由事实依赖意图、语言路由、查询算子先算出来。角色表依赖路由事实选行，扇出与快速回退都依赖角色表给名单。                                     |
| 依赖 | 失败分类依赖凭据引用判缺密钥这一类，熔断冷却依赖失败分类决定要不要记账。快速回退依赖熔断状态跳过晾着的那家。                                 |
| 依赖 | 登录态来源依赖站点后端点名，也依赖你已打开开关。多 Key 轮换依赖凭据引用给名字。                                                              |
| 特例 | 补充搜索是扇出的特例，靠后端目录的 `domainSearch` 能力与 `newsSupplement` 字段点名。实时直答是 `web_search` 的特例，天气与汇率不进任何后端。 |
| 特例 | 零 Key 可用面是档位概念选出来的子集：Bing 与 GitHub 默认不进扇出，只留回退，由角色表与回退名单共同决定。                                     |
| 特例 | AI 新闻是一种角色表特行，不是第五种意图：意图判为新闻后，带 AI 词时由内部派生出来，`SearchIntent` 类型里没有这一档。                         |

## 读的时候注意

- 意图里最容易读错的是 AI 新闻：它不在 `SearchIntent` 类型里，是 `classifyIntent` 判为新闻后再由内部 roleKey 与 `isAiQuery` 派生出的一行角色表，翻类型定义找不到。
- 补充搜索没有导出的符号名，两个补充函数是 `src/quality.ts` 文件内的私有函数，点名靠后端目录里的 `domainSearch` 能力与 `newsSupplement` 字段，所以这一条只落到 `QualityEngine` 这一层。
- 私网拦截跨三个文件：字面量判定与解析后判定在 `src/host.ts`，钉住地址直连在 `src/pinnedFetch.ts`。走宿主代理时最后一步不成立，那段留白归宿主，[安全边界](SAFETY.md)里已写明。

## 代码出口一览

由 `scripts/gen-glossary.mjs` 按术语清单的代码落点一列生成，不要手改。改完术语表跑 `pnpm docs:gen` 重新生成，校验命令是 `pnpm docs:check`。

<!-- gen:terms start -->

共 27 条术语，落在 28 个代码文件上。

| 代码文件                  | 术语                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------- |
| src/cache.ts              | 内部期限                                                                                    |
| src/catalog.ts            | 后端、能力、档位、零 Key 可用面、补充搜索                                                   |
| src/client/catalog.ts     | 预置组合                                                                                    |
| src/credentials.ts        | 凭据引用                                                                                    |
| src/deadline.ts           | 内部期限                                                                                    |
| src/embeddings.ts         | 语义去重                                                                                    |
| src/enrich.ts             | 证据增强                                                                                    |
| src/errors.ts             | 失败分类与可恢复                                                                            |
| src/host.ts               | 私网拦截                                                                                    |
| src/index.ts              | 宿主工具、后端                                                                              |
| src/intent.ts             | 意图、扇出                                                                                  |
| src/keyring.ts            | 多 Key 轮换                                                                                 |
| src/pinnedFetch.ts        | 私网拦截                                                                                    |
| src/providerRunner.ts     | 能力、废结果与快速回退、熔断冷却                                                            |
| src/providers/bilibili.ts | 登录态来源                                                                                  |
| src/providers/router.ts   | 宿主工具、搜索模式、抓取模式、废结果与快速回退                                              |
| src/providers/shared.ts   | 查询算子                                                                                    |
| src/providers/x.ts        | 登录态来源                                                                                  |
| src/providers/xhs.ts      | 登录态来源                                                                                  |
| src/quality.ts            | 扇出、补充搜索、语义去重                                                                    |
| src/query.ts              | 查询算子、站点后端                                                                          |
| src/realtime.ts           | 实时直答                                                                                    |
| src/roles.ts              | 角色表、零 Key 可用面                                                                       |
| src/routing.ts            | 路由事实、语言路由                                                                          |
| src/settings.ts           | 搜索模式、抓取模式、登录态来源、凭据引用、多 Key 轮换、失败分类与可恢复、熔断冷却、语义去重 |
| src/summarize.ts          | 证据增强                                                                                    |
| src/technical.ts          | 意图                                                                                        |
| src/text.ts               | 语言路由                                                                                    |

<!-- gen:terms end -->
