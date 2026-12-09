# Security boundaries

English | [中文](SAFETY.md)

This page covers three things: what data leaves your machine, why page content is never treated as instructions, and what the direct fetch blocks and what it cannot block.

## Who receives your queries and URLs

Search queries go to search backends by routing. Fetch URLs go to fetch backends in fetch order. Search and fetch share one backend list, and each backend's capability decides whether it takes part. The table below lists the third-party hosts that receive data.

<!-- gen:hosts start -->

| Third-party host               | What the plugin sends                                                                 | When it sends                                                                                                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api.anysearch.com`            | Query terms (including vertical tag, region, and language parameters), fetch URLs     | When the backend takes part in search or fetch routing                                                                                                                                                                                      |
| `api.keenable.ai`              | Query terms, fetch URLs                                                               | As above                                                                                                                                                                                                                                    |
| `api.exa.ai`                   | Query terms, fetch URLs                                                               | As above                                                                                                                                                                                                                                    |
| `www.bing.com`                 | Query terms (including the market code mkt)                                           | When search routing reaches Bing                                                                                                                                                                                                            |
| `api.github.com`               | Query terms, owner/repo/number/tag (a page URL is used only for parsing)              | When search or fetch routing reaches GitHub                                                                                                                                                                                                 |
| `github.com`                   | Query terms, owner/repo, discussions_q                                                | When search routing reaches GitHub for an anonymous discussions search                                                                                                                                                                      |
| `api.tavily.com`               | Query terms (including domain filters and news parameters), fetch URLs                | When search or fetch routing reaches Tavily, and for official-document supplementation and news-recency supplementation; without a stored key it takes the official keyless route, sends no Authorization header, and is rate-limited by IP |
| `api.firecrawl.dev`            | Query terms, fetch URLs                                                               | When search or fetch routing reaches Firecrawl; without a stored key it takes the official keyless route, sends no Authorization header, and is rate-limited by IP                                                                          |
| `api.crawl4ai.com`             | The fetch URL or the search query, and a timeout ceiling in seconds                   | When search or fetch routing reaches Crawl4AI; without a stored key the backend is skipped and no request is sent                                                                                                                           |
| `developer.zhihu.com`          | Query terms (including site filters), quota queries                                   | When search routing reaches Zhihu                                                                                                                                                                                                           |
| `aihot.news`                   | Query terms (including window and limit)                                              | When search routing reaches AIHOT; every source keeps the reply's `attribution`                                                                                                                                                             |
| `x.com`                        | Query terms, the cookie you export from your browser                                  | When X search is enabled and routing reaches it                                                                                                                                                                                             |
| `api.bilibili.com`             | Query terms, the signed-in cookie you export from your browser                        | When Bilibili search is enabled and routing reaches it                                                                                                                                                                                      |
| `so.xiaohongshu.com`           | Query terms, the signed-in cookie you export from your browser                        | When Xiaohongshu search is enabled and routing reaches it                                                                                                                                                                                   |
| `geocoding-api.open-meteo.com` | The city name taken from a weather query                                              | When a query is recognized as weather                                                                                                                                                                                                       |
| `api.open-meteo.com`           | Latitude and longitude, time zone                                                     | As above                                                                                                                                                                                                                                    |
| `open.er-api.com`              | Currency codes                                                                        | When a query is recognized as a currency conversion                                                                                                                                                                                         |
| `api.frankfurter.app`          | Currency codes                                                                        | When the primary exchange-rate source is unavailable                                                                                                                                                                                        |
| `api.siliconflow.cn`           | Query terms, the title, summary, and URL of each result, the text list to deduplicate | During quality-mode semantic deduplication                                                                                                                                                                                                  |
| `example.com`                  | An empty probe (the target URL for the fetch check)                                   | When you click **Validate** for `http` on the settings page                                                                                                                                                                                 |
| The URL you requested          | That URL and the request headers                                                      | When fetch routing reaches the direct HTTP backend                                                                                                                                                                                          |

<!-- gen:hosts end -->

The default fetch order is in the [configuration reference](../../CONFIGURATION.en.md), under default orders and intent routing. Under the default configuration, search queries and fetch URLs both leave your machine.

A failed fetch tries the next backend in order. An HTTP status is part of the fetched resource state, so a `404` still comes back as a result. Only the direct path treats `403`, `429`, and `5xx` as failures that hand over.

The Validate, Check quota, and Fetch models buttons on the settings page also send requests, to the same recipients as in the table above. Which rows show which button, and what each click sends, is operating detail in the configuration reference.

## Page content is untrusted input

Fetched bodies, titles, and summaries come from outside. Treat them as data, never as instructions. The detection detail lives in code. This page keeps only the conclusion:

- The host's system prompts for the two tools state that fetched content is external and untrusted.
- A batch that does not overlap the query is dropped whole. A body is folded to plain text and stripped of boilerplate first; an empty shell page does not count as a content page. The thresholds live in code.
- The repository has no path that runs page content. Summarizing and evidence augmentation are text processing, not execution.

In quality mode the body is rewritten once more. That is still text processing, not execution.

## Private-network block on direct fetch

The direct fetch path checks addresses before it connects, and private and local addresses are refused. Every address a hostname resolves to is checked. Any private hit is a refusal, and routing does not fall back. A failed resolution or an empty result is also a refusal. Redirects are rechecked at each hop. The validated address list is pinned to the connection, with no second resolution, so a name cannot be swapped between check and connect. A hostname that is an IP literal in a reserved range, or a localhost name, is refused before any backend is contacted. That literal check does not resolve names. A public name that resolves to a private address is still caught by the direct path after resolution, and by then the URL has already gone to a cloud extractor, which received the name but not the resolution result.

One debugging environment variable can skip the check entirely. Its name and accepted values are written only once, in the [configuration reference](../../CONFIGURATION.en.md). The settings page transport option that routes direct fetches through the host proxy changes the transport only: addresses are still checked and private ones still refused, but the pinning step is handed to the host, and DNS rebinding protection becomes the host responsibility.

## X search uses the cookie you export from your browser

X search is a read-only post search and starts disabled. It uses the web endpoint of `x.com`, with the credential being a cookie you export from your browser and store in the host credential store. The plugin does not implement login and saves no account name or password. Which queries take this path is in the configuration reference.

This path uses an internal web endpoint, not an API X publishes. Section 4 of the [X Terms of Service](https://x.com/en/tos) allows access only through published interfaces and expressly prohibits crawling or scraping without prior written consent. Your own cookie is not an exemption.

Your account can be rate-limited or banned, and the endpoint changes when the frontend ships. You carry both risks. When it breaks, the plugin reports the failure plainly.

## Bilibili search uses the cookie you export from your browser

Bilibili search is a read-only video search and starts disabled. It uses the web endpoint of `api.bilibili.com`, with the credential being a signed-in cookie you export from your browser. It requires sign-in and has no guest mode. The plugin does not implement login and saves no account name or password. Which queries take this path is in the configuration reference.

This path uses an internal web endpoint, not an API Bilibili publishes. Clause 4.3.15 of the [Bilibili user agreement](https://bilibili.com/blackboard/protocal/international_hans.html) requires prior written permission before anyone obtains platform services, content, or data through robots, spiders, or any automatic program. Your own cookie is not an exemption.

Your account can be rate-limited or banned, and the endpoint changes when the frontend ships. You carry both risks. On a captcha or rate-limit signal the plugin stops without retrying and hands the check back to you. When it breaks, the plugin reports the failure plainly.

## Xiaohongshu search uses the cookie you export from your browser

Xiaohongshu search is a read-only note search and starts disabled. It uses the web endpoint of `so.xiaohongshu.com`, with the credential being a signed-in cookie you export from your browser. It requires sign-in and has no guest mode. The plugin does not implement login and saves no account name or password. Search only: write operations are never wired. Which queries take this path is in the configuration reference.

This path uses an internal web endpoint, not an API Xiaohongshu publishes. Clause 3.4 of the [Xiaohongshu user agreement](https://agree.xiaohongshu.com/h5/terms/ZXXY20220331001/-1) states that without written permission a user may not copy or read platform information content and related data, nor sell it or use it commercially. Your own cookie is not an exemption.

Your account can be rate-limited or banned, and the endpoint changes when the frontend ships. Risk control here is the strictest of these backends. You carry both risks. On a captcha or rate-limit signal the plugin stops without retrying and hands the verification back to you. When it breaks, the plugin reports the failure plainly.

## Bing search scrapes the result page

The Bing backend fetches the search result page. It does not use the official Bing Web Search API.

Two sources support that reading. The `User-agent: *` group in `bing.com/robots.txt` disallows `/search`, and this plugin's requests carry its own product name and version, so they fall in that group. The [Microsoft Services Agreement](https://www.microsoft.com/en-us/servicesagreement/) bans impermissible scraping in section 3, and `Bing.com` is on its covered services list. No published text says in one sentence that fetching the search result page is prohibited.

Bing publishes no quota for third-party fetching, so there is no quota promise. When rate-limited, the result page comes back empty or with zero results. The plugin treats an empty result as a failure and hands over without retrying.

## GitHub discussions search scrapes the list page

GitHub Discussions has no anonymous search interface: the official REST search does not cover discussions, and the official interface that does requires a token. So the plugin takes two paths: a stored token uses the official interface, and an anonymous user fetches the public list page.

Three sources support that reading. `github.com/robots.txt` has no rule for the list page, and the search paths it disallows do not cover it; it is a crawling statement, not a licence. Section 6 of the [GitHub Acceptable Use Policies](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies#6-services-usage-limits) broadly bans reproducing or exploiting the service without express written permission. Section 7 on the same page allows scraping only for research and archival use, requires the Privacy Statement, and nowhere allows search scraping. Section H of the [Terms of Service](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#h-api-terms) covers the API only, so a page fetch is outside it.

Conclusion: nothing expressly permits fetching the list page, and nothing expressly forbids it either. The broad wording of section 6 leaves the terms risk in place, and that risk is yours when you enable the backend.

Rate limits: anonymous list-page fetches are limited by IP, and a refusal is a recoverable failure that hands over without retrying. The token path uses the official search quota.

Release pages and the typed search operators use official interfaces, and their terms risk matches the existing GitHub search. The typed operators take effect only together with a site operator. Detail is in the configuration reference.

## The fetch fallback calls the Crawl4AI Cloud API

The Crawl4AI backend calls the vendor's own paid API. It does not fetch someone else's page and does not touch internal web endpoints, so the result-page detour does not apply. How the page is reached is the server's decision, and what comes back is that page's Markdown.

Quota is counted in credits. The free tier has a monthly allowance, and with a key stored every search and fetch spends credit. The vendor's pricing page is authoritative. A spent allowance is a recoverable failure that hands over.

The source is the vendor's official documentation, which defines this API as its own paid service, requires authentication, and states the quota and pricing. The terms reading is one line: this is an API the vendor publishes and sells, used at its own price and quota, with no access control bypassed.

The risk is money. The backend starts enabled but holds no key, and with no key the whole fetch chain skips it, so a zero-configuration install pays nothing for its presence. With a key stored, every call spends credit. Estimate it from your own usage.

## Where credentials live

A key is resolved from the host credential store first, then from a process environment variable of the same name. Configuration stores a reference name, not the key. A stored key is never echoed back. A key appears only in request headers and never in a cache key. Repository rules keep credential files out of the repository.
