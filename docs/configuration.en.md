# Configuration fields

[简体中文](./configuration.md) · [Configuration guide (Chinese)](https://github.com/qikairo7/dsh-reach/wiki/Configuration) · [Back to README](../README.en.md)

Read this page to look up a setting by label, key, or allowed values. Use the flat keys below in your DSH profile. `""` means an empty string and `[]` means an empty list.

Enter only a reference name in credential fields. Save the secret on the settings page.

[Search options](#search-options) · [Reading options](#reading-options) · [Search and reading services](#search-and-reading-services) · [Source order and retries](#source-order-and-retries) · [Profile only](#profile-only)

[AnySearch](#anysearch) · [Keenable](#keenable) · [Exa](#exa) · [Tavily](#tavily) · [Firecrawl](#firecrawl) · [TinyFish](#tinyfish) · [Crawl4AI](#crawl4ai) · [Zhihu](#zhihu) · [Direct HTTP](#direct-http)

## General

### Search options

`fastMaxFallbacks` — In Fast mode, 0 disables fallback. Values from 1 to 5 allow one more provider at most.

| Setting                        | Profile key                | Default | Values                    |
| ------------------------------ | -------------------------- | ------- | ------------------------- |
| Search mode                    | `searchMode`               | `auto`  | `auto`, `fast`, `quality` |
| Parallel engines               | `qualityMaxEngines`        | `4`     | Integer 1–8               |
| Excluded from multiple sources | `qualityExcludedProviders` | `[]`    | Provider IDs              |
| Fast primary backend           | `fastPrimaryProvider`      | `""`    | Text                      |
| Fast fallbacks                 | `fastMaxFallbacks`         | `5`     | Integer 0–5               |
| Intent routing                 | `intentRouting`            | `true`  | `true`, `false`           |
| Official docs supplement       | `officialDocsEnabled`      | `true`  | `true`, `false`           |
| News freshness supplement      | `newsFreshnessEnabled`     | `true`  | `true`, `false`           |

### Reading options

| Setting                     | Profile key             | Default                        | Values          |
| --------------------------- | ----------------------- | ------------------------------ | --------------- |
| Fetch mode                  | `fetchMode`             | `fast`                         | `fast`, `clean` |
| Clean extraction engines    | `cleanExtractProviders` | `keenable`, `anysearch`, `exa` | Provider IDs    |
| Language routing            | `languageRouting`       | `true`                         | `true`, `false` |
| Direct fetch via host proxy | `fetchViaHostProxy`     | `false`                        | `true`, `false` |
| Error reporting             | `sentryEnabled`         | `false`                        | `true`, `false` |
| Evidence enrichment         | `enrichEnabled`         | `true`                         | `true`, `false` |
| Enriched results            | `enrichTopN`            | `1`                            | Integer 0–10    |
| Minimum summary length      | `enrichSummaryMinChars` | `800`                          | Integer ≥ 1     |
| Maximum summary length      | `enrichSummaryMaxChars` | `1500`                         | Integer ≥ 1     |

### Search and reading services

| Setting                         | Profile key       | Default | Values          |
| ------------------------------- | ----------------- | ------- | --------------- |
| Read public X posts via FxEmbed | `fxEmbedEnabled`  | `false` | `true`, `false` |
| X proxy URL                     | `xProxyUrl`       | `""`    | Text            |
| Use an X session                | `xSessionEnabled` | `false` | `true`, `false` |

### Source order and retries

| Setting                        | Profile key               | Default                                                                                | Values                                                                  |
| ------------------------------ | ------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Chinese query order            | `chineseSearchOrder`      | `anysearch`, `keenable`, `zhihu`, `exa`, `tavily`, `firecrawl`, `crawl4ai`, `tinyfish` | Provider IDs                                                            |
| Default search order           | `defaultSearchOrder`      | `anysearch`, `keenable`, `exa`, `tavily`, `firecrawl`, `crawl4ai`, `tinyfish`          | Provider IDs                                                            |
| Fast fetch order               | `fetchOrder`              | `http`, `anysearch`, `keenable`, `exa`, `tavily`, `firecrawl`, `crawl4ai`, `tinyfish`  | Provider IDs                                                            |
| Clean fetch order              | `cleanFetchOrder`         | `http`, `keenable`, `anysearch`, `exa`, `tavily`, `firecrawl`, `crawl4ai`, `tinyfish`  | Provider IDs                                                            |
| Request timeout (ms)           | `requestTimeoutMs`        | `30000`                                                                                | Integer ≥ 1                                                             |
| Fetch body limit               | `maxFetchChars`           | `200000`                                                                               | Integer ≥ 1                                                             |
| Snippet limit                  | `maxSnippetChars`         | `4000`                                                                                 | Integer ≥ 1                                                             |
| SPA shell threshold            | `minDirectHtmlChars`      | `2048`                                                                                 | Integer ≥ 1                                                             |
| Search cache TTL (ms)          | `searchCacheTtlMs`        | `300000`                                                                               | Integer ≥ 1                                                             |
| Search cache entries           | `searchCacheMaxEntries`   | `200`                                                                                  | Integer ≥ 1                                                             |
| Fetch cache TTL (ms)           | `fetchCacheTtlMs`         | `600000`                                                                               | Integer ≥ 1                                                             |
| Fetch cache entries            | `fetchCacheMaxEntries`    | `100`                                                                                  | Integer ≥ 1                                                             |
| Failure classes that fall back | `fallbackFailureClasses`  | `quota`, `auth`, `bot-wall`, `transient`, `invalid-response`, `unknown`                | `quota`, `auth`, `bot-wall`, `transient`, `invalid-response`, `unknown` |
| Breaker threshold              | `breakerFailureThreshold` | `3`                                                                                    | Integer ≥ 1                                                             |
| Breaker cooldown (ms)          | `breakerCooldownMs`       | `300000`                                                                               | Integer ≥ 1                                                             |

### Profile only

| Setting     | Profile key              | Default | Values     |
| ----------- | ------------------------ | ------- | ---------- |
| No UI label | `semanticDedupThreshold` | `0.95`  | Number 0–1 |

## By service

### AnySearch

| Setting              | Profile key              | Default                     | Values                   |
| -------------------- | ------------------------ | --------------------------- | ------------------------ |
| Enable AnySearch     | `anysearchEnabled`       | `true`                      | `true`, `false`          |
| Credential reference | `anysearchApiKeyEnv`     | `ANYSEARCH_API_KEY`         | Credential reference     |
| API base URL         | `anysearchBaseURL`       | `https://api.anysearch.com` | Text                     |
| AnySearch search     | `anysearchSearchEnabled` | `true`                      | `true`, `false`          |
| AnySearch fetch      | `anysearchFetchEnabled`  | `true`                      | `true`, `false`          |
| Vertical tag         | `anysearchTag`           | `""`                        | Text                     |
| Search zone          | `anysearchZone`          | `auto`                      | `auto`, `cn`, `intl`     |
| Clean content        | `anysearchCleanContent`  | `true`                      | `true`, `false`          |
| Network mode         | `anysearchNetworkMode`   | `auto`                      | `auto`, `direct`, `host` |

### Keenable

| Setting              | Profile key             | Default                   | Values                   |
| -------------------- | ----------------------- | ------------------------- | ------------------------ |
| Enable Keenable      | `keenableEnabled`       | `true`                    | `true`, `false`          |
| Credential reference | `keenableApiKeyEnv`     | `KEENABLE_API_KEY`        | Credential reference     |
| API base URL         | `keenableBaseURL`       | `https://api.keenable.ai` | Text                     |
| Keenable search      | `keenableSearchEnabled` | `true`                    | `true`, `false`          |
| Keenable fetch       | `keenableFetchEnabled`  | `true`                    | `true`, `false`          |
| Network mode         | `keenableNetworkMode`   | `auto`                    | `auto`, `direct`, `host` |

### Exa

| Setting              | Profile key        | Default              | Values                   |
| -------------------- | ------------------ | -------------------- | ------------------------ |
| Enable Exa           | `exaEnabled`       | `true`               | `true`, `false`          |
| Credential reference | `exaApiKeyEnv`     | `EXA_API_KEY`        | Credential reference     |
| API base URL         | `exaBaseURL`       | `https://api.exa.ai` | Text                     |
| Exa search           | `exaSearchEnabled` | `true`               | `true`, `false`          |
| Exa fetch            | `exaFetchEnabled`  | `true`               | `true`, `false`          |
| Network mode         | `exaNetworkMode`   | `auto`               | `auto`, `direct`, `host` |

### Tavily

| Setting                   | Profile key           | Default                  | Values                   |
| ------------------------- | --------------------- | ------------------------ | ------------------------ |
| Enable Tavily             | `tavilyEnabled`       | `true`                   | `true`, `false`          |
| Credential reference      | `tavilyApiKeyEnv`     | `TAVILY_API_KEY`         | Credential reference     |
| API base URL              | `tavilyBaseURL`       | `https://api.tavily.com` | Text                     |
| Tavily search             | `tavilySearchEnabled` | `true`                   | `true`, `false`          |
| Tavily fetch              | `tavilyFetchEnabled`  | `true`                   | `true`, `false`          |
| Include the Tavily answer | `tavilyIncludeAnswer` | `true`                   | `true`, `false`          |
| Network mode              | `tavilyNetworkMode`   | `auto`                   | `auto`, `direct`, `host` |

### Firecrawl

| Setting                         | Profile key              | Default                     | Values                   |
| ------------------------------- | ------------------------ | --------------------------- | ------------------------ |
| Enable Firecrawl                | `firecrawlEnabled`       | `true`                      | `true`, `false`          |
| Credential reference (optional) | `firecrawlApiKeyEnv`     | `FIRECRAWL_API_KEY`         | Credential reference     |
| API base URL                    | `firecrawlBaseURL`       | `https://api.firecrawl.dev` | Text                     |
| Firecrawl search                | `firecrawlSearchEnabled` | `true`                      | `true`, `false`          |
| Firecrawl fetch                 | `firecrawlFetchEnabled`  | `true`                      | `true`, `false`          |
| Network mode                    | `firecrawlNetworkMode`   | `auto`                      | `auto`, `direct`, `host` |

### TinyFish

| Setting              | Profile key             | Default                          | Values                   |
| -------------------- | ----------------------- | -------------------------------- | ------------------------ |
| Enable TinyFish      | `tinyfishEnabled`       | `true`                           | `true`, `false`          |
| Credential reference | `tinyfishApiKeyEnv`     | `TINYFISH_API_KEY`               | Credential reference     |
| Search API base URL  | `tinyfishBaseURL`       | `https://api.search.tinyfish.ai` | Text                     |
| Fetch API base URL   | `tinyfishFetchBaseURL`  | `https://api.fetch.tinyfish.ai`  | Text                     |
| TinyFish search      | `tinyfishSearchEnabled` | `true`                           | `true`, `false`          |
| TinyFish fetch       | `tinyfishFetchEnabled`  | `true`                           | `true`, `false`          |
| Network mode         | `tinyfishNetworkMode`   | `auto`                           | `auto`, `direct`, `host` |

### Crawl4AI

| Setting              | Profile key             | Default                    | Values                   |
| -------------------- | ----------------------- | -------------------------- | ------------------------ |
| Enable Crawl4AI      | `crawl4aiEnabled`       | `true`                     | `true`, `false`          |
| Credential reference | `crawl4aiApiKeyEnv`     | `CRAWL4AI_API_KEY`         | Credential reference     |
| API base URL         | `crawl4aiBaseURL`       | `https://api.crawl4ai.com` | Text                     |
| Crawl4AI search      | `crawl4aiSearchEnabled` | `true`                     | `true`, `false`          |
| Crawl4AI fetch       | `crawl4aiFetchEnabled`  | `true`                     | `true`, `false`          |
| Network mode         | `crawl4aiNetworkMode`   | `auto`                     | `auto`, `direct`, `host` |

### Zhihu

| Setting              | Profile key            | Default                       | Values                   |
| -------------------- | ---------------------- | ----------------------------- | ------------------------ |
| Enable Zhihu         | `zhihuEnabled`         | `true`                        | `true`, `false`          |
| Credential reference | `zhihuApiKeyEnv`       | `ZHIHU_API_KEY`               | Credential reference     |
| API base URL         | `zhihuBaseURL`         | `https://developer.zhihu.com` | Text                     |
| Zhihu search         | `zhihuSearchEnabled`   | `true`                        | `true`, `false`          |
| Search scope         | `zhihuSearchMode`      | `global`                      | `global`, `site`         |
| Include metadata     | `zhihuIncludeMetadata` | `true`                        | `true`, `false`          |
| Network mode         | `zhihuNetworkMode`     | `auto`                        | `auto`, `direct`, `host` |

### Direct HTTP

| Setting                  | Profile key   | Default | Values          |
| ------------------------ | ------------- | ------- | --------------- |
| Enable direct HTTP fetch | `httpEnabled` | `true`  | `true`, `false` |

Generated from the [settings definitions](../src/settings.ts), [groups](../src/client/catalog.ts), and [UI labels](../src/client/locale.ts).
