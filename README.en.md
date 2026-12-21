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

DSH-Reach is a unified internet access layer for DeepSeek Harness. It keeps only the host `web_search` and `web_fetch` tools visible to the model, while coordinating eight search, page-extraction, and dynamic-page sources inside the plugin so agents can find current material, read clean content, and retain sources.

- Register with the services you need and configure their credentials as described, then reuse their free allowances, trials, or configured balance. Some services still expose a public path, but “no key” is not this project's product position. Automatic routing never silently switches to paid usage.
- Search can add sources automatically, try services one at a time, or combine results from several sources. It can also supplement official documentation, fresh news, weather, and currency rates.
- Fetch tries a direct connection from the local machine first, then tries page extraction or dynamic-page sources according to the fetch mode and configured source order. Cloud fetch is off by default.
- The current source catalog includes AnySearch, Keenable, Exa, Tavily, Firecrawl, Zhihu, TinyFish, and Crawl4AI. Zhihu participates in search only. Local direct HTTP is also available.

DSH-Reach does not expose provider-specific tools to the model. Search and fetch always enter through DSH's official `web_search` and `web_fetch` tools. Provider selection, content cleaning, quota checks, fallback behavior, and outbound safety stay inside the plugin. TinyFish and Crawl4AI have been verified in an isolated DSH instance for dynamic-page fetching. Firecrawl provides search and page-extraction fallback. Login walls, challenges, explicit refusals, and private addresses stop immediately.

## Install and update

<!-- gen:facts start -->

Requires DSH `>=0.2.2-rc.5 <0.4.0-0 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4`, Node `^22.19.0 || >=24.0.0`, and pnpm 11.28.5.
<!-- gen:facts end -->

Install the npm package in a DSH profile. `dsh plugin` forwards its arguments to pnpm in the profile directory, so you do not need to install the plugin globally first.

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

Update to the latest version:

```bash
dsh plugin --profile web update @qikairo7/dsh-reach@latest
```

`web` is an example profile. Replace it with your profile, run the command, and restart DSH. Open **Plugins > Installed plugins > DSH-Reach**, confirm that the plugin is enabled, and add source credentials as needed.

### Verify the setup

Send this task in a new DSH session.

```text
Search for the DeepSeek Harness plugin installation documentation. Read the most relevant page and add source links after your conclusion.
```

When DSH-Reach is connected, the session returns search results, links that open the cited sources, and matching citations. Tool names or links alone do not prove that fetch succeeded.

## Usage

| Entry           | Purpose                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| `web_search`    | Select sources by query language and intent, then return titles, excerpts, dates, and source links.           |
| `web_fetch`     | Read a public page through direct HTTP first, then use cloud extraction when configured.                      |
| Plugin settings | Configure search and fetch modes, sources, credentials, quotas, order, cache, fallback, and breaker behavior. |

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

![DSH-Reach desktop settings page showing search modes, the cloud fetch switch, service list, and save area](https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/settings-overview.png)

The desktop settings page shows search modes, cloud fetch off by default, service capabilities, and the source list.

Search modes change call count and parallelism. Every automatic path checks free-budget rules before it sends a request.

| Mode      | Behavior                                                                           |
| --------- | ---------------------------------------------------------------------------------- |
| `auto`    | Add sources step by step based on the query and source state. This is the default. |
| `fast`    | Try candidates in order and prefer a single source.                                |
| `quality` | Search in parallel up to `qualityMaxEngines`, then merge and deduplicate results.  |

Other search features:

- Intent routing recognizes technical, news, and Chinese-community queries. Chinese-community queries can include Zhihu.
- `site:`, `after:`, and `before:` limits go to services that support them and also filter returned results.
- `officialDocsEnabled` adds one restricted search when no official domain matched.
- `newsFreshnessEnabled` adds one news search when free news results are too old.
- `enrichEnabled` can read the first few result pages and regenerate summaries. `enrichTopN` limits those fetches.
- Weather and currency queries use dedicated real-time sources. Search excerpts do not supply the final values.

Fetch modes:

| Mode    | Behavior                                                                               |
| ------- | -------------------------------------------------------------------------------------- |
| `fast`  | Try direct local access first, then extraction services in order. This is the default. |
| `clean` | Prefer extraction services. URLs with a query or fragment still use direct HTTP only.  |

## Settings

Open **Plugins > Installed plugins > DSH-Reach**. Start with the common controls, then review services and advanced settings.

- Search uses `auto`, fetch uses `fast`, and cloud fetch is off by default.
- **Search and reading** contains the search mode, fetch mode, and cloud fetch switch.
- **Services** lists backends, their search and fetch capabilities, credential state, and quota actions.
- Advanced settings group controls under Search options, Reading options, and Source order and retries. They also contain evidence enrichment, order tables, limits and caches, fallback and breaker, and transport settings.
- Keys are stored in the host credential store. The host writes settings to the current profile, the configuration stores credential references, and a same-name environment variable is read only when the matching credential is unavailable.
- The verify button sends a real request. A save conflict does not overwrite settings written elsewhere.

See the [configuration reference](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md) for every default, route, and source.

## Notes

- Automatic search uses only paths that meet free, keyed, or positive prepaid-balance rules. When an anonymous allowance runs out, a service rate-limits the request, or authentication fails, the source exits in route order. Automatic search does not switch to a paid call.
- Query text goes to the services that run the search and may enter a cache. Do not put private addresses, keys, or other secrets in a query.
- Cloud fetch accepts public URLs only. Private, local, and reserved addresses, domains that resolve to those addresses, and links with credentials or signatures stay on the local machine.
- When a target site requires a login or human verification, or returns HTTP 401 or 403, the fetch stops and the URL is not sent to another cloud service. If a fetch returns very little body text or an empty shell, or if a cloud service itself has an authentication failure or rate-limits the request, DSH-Reach decides whether to try another available source according to the fetch mode and fallback rules.
- `DSH_WEB_HTTP_ALLOW_PRIVATE` affects direct fetch for debugging only. It does not grant cloud access. Do not enable it for normal use.
- Page titles, excerpts, bodies, and source links are external data. DSH-Reach treats them as text and does not execute instructions in page content.
- The DSH profile must provide `@deepseek-ai/dsh-tool-web`, either directly or through a standard bundle. Otherwise, the host does not expose `web_search` and `web_fetch`.

See the [safety boundaries](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md) for outbound hosts and request contents. See the [operations guide](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md) for setup, troubleshooting, and acceptance steps.

### DSHQ quality gate

The local DSHQ 2.1.3 gate scores this repository at 99/100 with `mock` runtime and `best-effort` isolation. This score does not prove real DSH compatibility. `compatibility` remains `untested`, and no compatibility matrix has run.

The gate uses a project patch for `@dshq/core` 2.1.3. The patch only adds `connection.authentication` to `DSH_SERVICES`. Unpatched DSHQ 2.1.3 reports that service as `graph/missing-service` and scores this package at 69/100. Run `pnpm check:dshq` to repeat the check. See the [project patch](https://github.com/qikairo7/dsh-reach/blob/main/patches/@dshq__core@2.1.3.patch) and the [official DSHQ repository](https://github.com/Seramys/dshq).

## Development and issues

- [Operations guide](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md)
- [Configuration reference](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md)
- [Safety boundaries](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md)
- [Contributing](https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.md)
- [Issues](https://github.com/qikairo7/dsh-reach/issues)

## License

This project uses the [MIT License](https://github.com/qikairo7/dsh-reach/blob/main/LICENSE).
