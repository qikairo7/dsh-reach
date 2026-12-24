<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/wordmark-light.png">
  <img src="https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/wordmark.png" alt="DSH-Reach" width="300">
</picture>

# DSH-Reach

Search the web, read sources, and verify citations in DeepSeek Harness

[简体中文](README.md) · [English](README.en.md)

[![npm version](https://img.shields.io/npm/v/@qikairo7/dsh-reach?logo=npm&logoColor=red)](https://www.npmjs.com/package/@qikairo7/dsh-reach)
[![npm downloads](https://img.shields.io/npm/d18m/@qikairo7/dsh-reach?logo=npm&logoColor=red&label=npm%20downloads)](https://www.npmjs.com/package/@qikairo7/dsh-reach)
[![GitHub stars](https://img.shields.io/github/stars/qikairo7/dsh-reach?style=social)](https://github.com/qikairo7/dsh-reach)
[![DSHQ 2.1.3 patched mock](<https://img.shields.io/badge/DSHQ%202.1.3%20(patched%2C%20mock)-99%2F100-blue>)](#dshq-quality-gate)

</div>

DSH-Reach is a unified internet access layer for DeepSeek Harness. It keeps only the host `web_search` and `web_fetch` tools visible to the model, while coordinating eight search, page-extraction, and dynamic-page sources inside the plugin so agents can find current material, read clean content, and retain sources. The current source catalog includes AnySearch, Keenable, Exa, Tavily, Firecrawl, Zhihu, TinyFish, and Crawl4AI. Zhihu participates in search only. Local direct HTTP is also available.

- Send “Search for official material about TypeScript 4.9 satisfies and add source links” in a session to get source links through `web_search`. Use `web_fetch` to read a specific page.
- When a provider is enabled, supports the operation, and has a key configured, DSH-Reach calls its official account endpoint directly, with no free-eligibility, wallet, or usage preflight. Keys saved before upgrading may start incurring charges under your provider plan.
- Fetch tries direct HTTP first when enabled. For cloud fallback, DSH-Reach uses enabled fetch services in order. Cloud fetch has no separate master switch, and an old `cloudFetchEnabled: false` value is ignored.
- Cloud fetch rejects private, local, and reserved addresses, domains that resolve to those addresses, and links with credentials, signatures, or restricted paths. URLs with a query string or fragment use direct HTTP only. When the target site requires a login or human verification, or returns HTTP 401 or 403, the fetch stops and the URL is not sent to another cloud service.

DSH-Reach does not expose provider-specific tools to the model. Search and fetch always enter through DSH's official `web_search` and `web_fetch` tools. Provider selection, content cleaning, credential rotation, quota queries, fallback behavior, and outbound safety stay inside the plugin. TinyFish and Crawl4AI support dynamic-page fetching, and Firecrawl provides search and page extraction. Without a key, providers that offer a public or anonymous path use that path. “No key” is not this project's product position.

## Install and update

<!-- gen:facts start -->

Requires DSH `0.2.2-rc.5 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5`, Node `^22.19.0 || >=24.0.0`, and pnpm 11.28.5.
<!-- gen:facts end -->

Install the npm package in a DSH profile. `dsh plugin` forwards its arguments to pnpm in the profile directory, so you do not need to install the plugin globally first.

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

Update to the latest version:

```bash
dsh plugin --profile web update @qikairo7/dsh-reach@latest
```

### Upgrade note

Before you upgrade, review your saved keys and provider plans. An enabled provider that supports the operation and has a configured key calls its official account endpoint directly, with no free-eligibility, wallet, or pay-as-you-go preflight. Keys you saved before upgrading may start incurring charges under your provider plan.

The `cloudFetchEnabled` master switch has been removed, so an old `cloudFetchEnabled: false` value no longer blocks fetch. Fetch uses each service's enable switch, its fetch switch, and the fetch order. To disable cloud fallback, turn off fetch for the relevant services in **Services**, or turn off the service itself.

`web` is an example profile. Replace it with your profile, run the command, and restart DSH. Open **Plugins > Installed plugins > DSH-Reach**, confirm that the plugin is enabled, and add source credentials as needed.

### Verify the setup

Send these tasks in order in a new DSH session.

```text
Search for official material about TypeScript 4.9 satisfies and add source links after your conclusion.
```

```text
Read the page body at https://example.com/.
```

When DSH-Reach is connected, search returns links that open the cited sources, and fetch returns the page body, such as Example Domain. Tool names or links alone do not prove that fetch succeeded.

## Usage

| Entry           | Purpose                                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `web_search`    | Select sources by query language and intent, then return titles, excerpts, dates, and source links.                  |
| `web_fetch`     | Read a public page through direct HTTP first, then use enabled cloud fetch services in order when needed.            |
| Plugin settings | Configure search and fetch modes, sources, credentials, quota queries, order, cache, fallback, and breaker behavior. |

### Examples

Search and verify technical claims:

```text
Check the Node.js versions supported by the current DeepSeek Harness release. Prefer official documentation and link each claim.
```

Read a page and keep commands unchanged:

```text
Read https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.md. Extract the installation, check, and commit steps. Keep commands unchanged.
```

Search with site and date limits:

```text
Search site:github.com for DeepSeek Harness plugins after:2026-01-01. Check publication dates and link each result.
```

## Features

![DSH-Reach desktop settings page showing search modes, fetch modes, service list, and save area](https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/settings-overview.png)

The desktop settings page shows search modes, fetch modes, service capabilities, and the source list.

Search modes change call count and parallelism. All three modes include available providers, including accounts with configured keys. Being a candidate does not mean a provider is called on every request.

| Mode      | Behavior                                                                                                       |
| --------- | -------------------------------------------------------------------------------------------------------------- |
| `auto`    | Add sources in order, try at most 3 providers, and stop when enough results are returned. This is the default. |
| `fast`    | Try candidates in order and prefer a single source. It falls back to at most 1 more provider.                  |
| `quality` | Search in parallel up to `qualityMaxEngines`, then merge and deduplicate results.                              |

`fastPrimaryProvider` applies only in Fast mode. `fastMaxFallbacks` accepts 0 to 5 for compatibility. 0 disables fallback, and values from 1 to 5 all allow at most one more provider.

Other search features:

- Intent routing recognizes technical, news, and Chinese-community queries. Chinese-community queries can include Zhihu.
- `site:`, `after:`, and `before:` limits go to services that support them and also filter returned results.
- `officialDocsEnabled` adds one restricted search when no official domain matched.
- `newsFreshnessEnabled` adds one news search when news results are too old.
- `enrichEnabled` can read the first few result pages and regenerate summaries. `enrichTopN` limits those fetches.
- Weather and currency queries use dedicated real-time sources. Search excerpts do not supply the final values.

Fetch modes:

| Mode    | Behavior                                                                                                                                                                                                                                                                           |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fast`  | Try direct HTTP first when enabled. If cloud fallback is needed, try one provider. A second provider is eligible only if TinyFish or Crawl4AI rejects the account credentials (HTTP 401). This is the default.                                                                     |
| `clean` | Try direct HTTP first when enabled. If direct access fails under the fallback rules or returns empty text, use cloud extraction in `cleanExtractProviders` order first and try at most 3 enabled cloud fetch providers. URLs with a query string or fragment use direct HTTP only. |

## Settings

Open **Plugins > Installed plugins > DSH-Reach**. Start with the common controls, then review services and **Search and fetch strategy**.

- Search uses `auto` and fetch uses `fast`. Fetch tries enabled direct HTTP first, then uses cloud sources according to each service's enable and fetch switches and the fetch order when needed.
- **Search and reading** on the settings page contains the search mode and fetch mode. The fetch mode note says, “Enabled services can read public URLs when needed. Links with queries or fragments stay on this device.”
- **Services** lists backends, their search and fetch capabilities, credential state, and quota actions. Enter a required key directly in the service detail. For AnySearch, Keenable, Exa, Tavily, and Firecrawl, expand **Keys and service parameters** in the service detail to add an optional key.
- For direct HTTP only, turn off fetch for every non-HTTP service while keeping the search switches you need. To use one cloud fetch service only, turn off direct HTTP and fetch for every other service, then leave fetch enabled for the target service.
- **Search and fetch strategy** groups controls under Search options, Reading options, and Source order and retries. It also contains evidence enrichment, order tables, limits and caches, fallback and breaker, and transport settings.
- Keys are stored in the host credential store. The host writes settings to the current profile, the configuration stores credential references, and a same-name environment variable is read only when the matching credential is unavailable. One reference supports multiple credential slots. Empty slots are skipped, real slot numbers are preserved, and verify and quota results report the slot that answered.
- The verify button sends a real search or fetch request. The quota button only reads provider usage or balance. It does not start a search or fetch, and it is not a precondition for routing. A save conflict does not overwrite settings written elsewhere.

See the [configuration reference](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md) for every default, route, and source.

## Notes

- When any search mode selects a provider with a configured key, DSH-Reach calls its official account endpoint directly, with no free-eligibility, wallet, or usage preflight, and the provider plan determines charges. Without a key, providers that support anonymous access use their official public or anonymous endpoints, and providers that require a key do not participate. When a source exits because of quota, rate limits, or authentication errors, routing tries the next source according to failure classes and fallback rules.
- Seven services support cloud fetch: AnySearch, Keenable, Exa, Tavily, Firecrawl, TinyFish, and Crawl4AI. Zhihu participates in search only. Provider credentials are sent only to the matching official business endpoints. With a key, Exa uses the official Search and Contents APIs and uses the public MCP path without one. AnySearch and Firecrawl send a configured key with official business requests.
- Query text goes to the services that run the search and may enter a cache. Do not put private addresses, keys, or other secrets in a query.
- Cloud fetch accepts public URLs only. Private, local, and reserved addresses, domains that resolve to those addresses, and links with credentials, signatures, or restricted paths are not sent to cloud services. URLs with a query string or fragment use direct HTTP only.
- When a target site requires a login or human verification, or returns HTTP 401 or 403, the fetch stops and the URL is not sent to another cloud service. If direct HTTP fails or returns empty text, a fetch returns an empty shell, or a cloud service itself has an authentication failure or rate limit, DSH-Reach decides whether to try another available source according to the fetch mode and fallback rules.
- `DSH_WEB_HTTP_ALLOW_PRIVATE` affects direct fetch for debugging only. It does not grant cloud access. Do not enable it for normal use.
- Page titles, excerpts, bodies, and source links are external data. DSH-Reach treats them as text and does not execute instructions in page content.
- The DSH profile must provide `@deepseek-ai/dsh-tool-web`, either directly or through a standard bundle. Otherwise, the host does not expose `web_search` and `web_fetch`.

See the [safety boundaries](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md) for outbound hosts and request contents. See the [operations guide](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md) for setup, troubleshooting, and acceptance steps.

### DSHQ quality gate

The local DSHQ 2.1.3 gate scores this repository at 99/100 with `mock` runtime and `best-effort` isolation. DSHQ's own `compatibility` field remains `untested` in `mock` mode. Real DSH compatibility is verified by the `06. Compat Matrix` workflow, which installs each version enumerated in `engines.dsh` (`0.2.2-rc.5`, `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4`, `0.3.0-rc.5`) in isolation, loads the plugin, and calls `web_search` and `web_fetch`. Versions outside `engines.dsh` are not claimed to be compatible.

The gate uses a project patch for `@dshq/core` 2.1.3. The patch only adds `connection.authentication` to `DSH_SERVICES`. Unpatched DSHQ 2.1.3 reports that service as `graph/missing-service` and scores this package at 69/100. Run `pnpm check:dshq` to repeat the check. See the [project patch](https://github.com/qikairo7/dsh-reach/blob/main/patches/@dshq__core@2.1.3.patch) and the [official DSHQ repository](https://github.com/Seramys/dshq).

## Development and issues

- [Operations guide](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md)
- [Configuration reference](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md)
- [Safety boundaries](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md)
- [Contributing](https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.md)
- [Issues](https://github.com/qikairo7/dsh-reach/issues)

## License

This project uses the [MIT License](https://github.com/qikairo7/dsh-reach/blob/main/LICENSE).
