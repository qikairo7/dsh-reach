<div align="center">

<img src="./assets/icon.png" alt="DSH-Reach icon" width="72" />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/wordmark-light.png" />
  <img src="./assets/wordmark.png" alt="DSH-Reach" width="340" />
</picture>

# DSH-Reach

One web access layer for DeepSeek Harness. It exposes only the host `web_search` and `web_fetch` tools to the model, and handles provider selection, credential rotation, fallback, and outbound safety inside the plugin.

[简体中文](README.md) · [English](README.en.md)

[![CI](https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml/badge.svg)](https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml)
[![npm version](https://img.shields.io/npm/v/%40qikairo7%2Fdsh-reach?logo=npm&logoColor=white)](https://www.npmjs.com/package/@qikairo7/dsh-reach)
[![license](https://img.shields.io/npm/l/%40qikairo7%2Fdsh-reach)](./LICENSE)

</div>

Current version: v0.6.1

## What DSH-Reach does

DSH-Reach is a web search and fetch plugin for DeepSeek Harness (DSH). The model sees only `web_search` and `web_fetch`. The plugin picks providers, rotates keys, falls back after failures, and cleans page text internally.

- Two model tools only. DSH-Reach registers no provider-specific tools.
- Automatic selection and fallback. The router orders enabled providers by query language, intent, and order settings. It falls back to another provider on recoverable errors such as rate limits, auth failures, and timeouts.
- Works without keys out of the box. AnySearch, Keenable, and Tavily use public endpoints without a key. Firecrawl uses anonymous access (rate-limited by IP). Exa uses its public MCP service. Direct HTTP fetch needs no key.
- Multiple key slots with rotation. Each credential reference supports up to 8 slots. The plugin rotates keys on auth or quota failures and rests rate-limited keys temporarily.
- Keys go only to official endpoints. Keys stay in the host credential store or environment variables. A key is sent only to the official HTTPS endpoint of its provider. Setting a non-official `baseURL` disables account key requests for that service.
- Private-network and credential protection. Direct fetch blocks private, loopback, and reserved addresses, rejects URLs with user info, and checks every redirect hop. Cloud fetch blocks private targets, credential or signature parameters, query strings and fragments, and restricted paths. Fetch stops on login walls, human verification challenges, and HTTP 401 or 403 responses instead of forwarding the URL to another cloud provider.
- Live weather and exchange rates. Weather and currency queries call dedicated live data services rather than using search snippets. These calls send city names or currency codes to public endpoints such as `open-meteo.com`, `open.er-api.com`, and `frankfurter.app`.

### Provider catalog

This table reflects `PROVIDER_CATALOG` in [`src/catalog.ts`](./src/catalog.ts). Setting names follow `DEFAULT_SETTINGS` and `SETTINGS_SPEC` in [`src/settings.ts`](./src/settings.ts). With a key, requests use your provider account and can incur charges. Without a key, some providers offer public or anonymous endpoints.

| Provider (id)             | Capabilities                            | Catalog `tier` | Without a key                      | Default credential reference (env var) | Notes                                                               |
| ------------------------- | --------------------------------------- | -------------- | ---------------------------------- | -------------------------------------- | ------------------------------------------------------------------- |
| AnySearch (`anysearch`)   | Search, fetch                           | `free`         | Public endpoint                    | `ANYSEARCH_API_KEY`                    | Supports region, tag, and language parameters                       |
| Keenable (`keenable`)     | Search, fetch                           | `free`         | Public endpoint                    | `KEENABLE_API_KEY`                     | On-demand balance check                                             |
| Tavily (`tavily`)         | Search, fetch, domain-restricted search | `paid`         | Public endpoint                    | `TAVILY_API_KEY`                       | On-demand usage check; `tavilyIncludeAnswer` merges Tavily's answer |
| Firecrawl (`firecrawl`)   | Search, fetch                           | `paid`         | Anonymous access (IP rate-limited) | `FIRECRAWL_API_KEY`                    | On-demand credit check                                              |
| TinyFish (`tinyfish`)     | Search, fetch (dynamic pages)           | `paid`         | Does not participate               | `TINYFISH_API_KEY`                     | Key required; on-demand wallet balance check                        |
| Crawl4AI (`crawl4ai`)     | Search, fetch (dynamic pages)           | `paid`         | Does not participate               | `CRAWL4AI_API_KEY`                     | Key required; check balance in the provider dashboard               |
| Zhihu web (`zhihu`)       | Search only                             | `free`         | Does not participate               | `ZHIHU_API_KEY`                        | Requires a Zhihu Access Secret; uses the web search allowance       |
| Zhihu site (`zhihu-site`) | Search only                             | `free`         | Does not participate               | `ZHIHU_API_KEY` (shared with `zhihu`)  | Reuses the Zhihu key and the site search allowance                  |
| Exa (`exa`)               | Search, fetch                           | `free`         | Public MCP service                 | `EXA_API_KEY`                          | Uses official Search and Contents APIs with a key                   |
| Direct HTTP (`http`)      | Fetch only                              | `free`         | No key needed                      | None                                   | Fetches directly from your machine with no third-party credits      |

The catalog `tier` label does not guarantee that public access is free or that a configured key cannot incur charges. Billing follows each provider's account plan and official rules.

### Default search and fetch modes

Bundled defaults live in [`config/cordis.patch.yml`](./config/cordis.patch.yml), and resolved defaults live in `DEFAULT_SETTINGS` in `src/settings.ts`. `searchMode` defaults to `auto` and `fetchMode` defaults to `fast`. Intent routing, language routing, official-doc supplements, news freshness supplements, and content enrichment are enabled by default.

| Mode      | Scope            | Behavior                                                                                                                                                     |
| --------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auto`    | Search (default) | Adds providers in order, tries at most 3 providers, and stops once enough results arrive                                                                     |
| `fast`    | Search           | Prefers one provider. With `fastMaxFallbacks` set to `0`, tries 1 provider; with `1` to `5`, tries at most 1 additional provider                             |
| `quality` | Search           | Searches in parallel up to `qualityMaxEngines` (default `4`), merges and deduplicates results, and honors `qualityExcludedProviders`                         |
| `fast`    | Fetch (default)  | Tries enabled direct HTTP first, then cloud providers in order when fallback is allowed (normally 1 cloud attempt, relaxed to 2 on a specific 401 rejection) |
| `clean`   | Fetch            | Tries enabled direct HTTP first, then prefers content-extraction providers and `cleanFetchOrder` when direct fetch fails recoverably or returns empty text   |

You can change provider order, switches, timeouts, caches, and circuit breakers in settings. Exact defaults and ranges come from `src/settings.ts`. See [Configuration](https://github.com/qikairo7/dsh-reach/wiki/Configuration) on the Wiki.

## Requirements

Supported versions are defined by `engines` and `packageManager` in [`package.json`](./package.json). Run this command to read the current ranges:

```bash
node -p "require('./package.json').engines"
```

- DSH: the current range covers `0.2.2-rc.5` through `0.3.x` (including `0.3.0-rc.2` to `0.3.0-rc.4`). The project continuously tests DSH 0.3.x and 0.4.0-alpha.1. Official support for 0.4.0-alpha.1 applies when its range lands in `engines.dsh`.
- Node.js: currently `^22.19.0 || >=24.0.0`.
- pnpm: repository development pins the `packageManager` version (currently `11.28.5`). When you install the plugin, `dsh plugin` uses pnpm in the target profile directory.
- Host web tool package: the DSH profile must provide `@deepseek-ai/dsh-tool-web`, which standard bundles already include. Without it, the host does not provide `web_search` and `web_fetch`. The plugin logs a warning and does not install it for you.

## Install and update

`dsh plugin` forwards its arguments to pnpm in the profile directory, so no global plugin install is needed. These commands use the `web` profile, which `dsh web` uses by default. Replace `web` with another profile name if needed.

Install:

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

Update to the latest release:

```bash
dsh plugin --profile web update @qikairo7/dsh-reach@latest
```

Remove:

```bash
dsh plugin --profile web remove @qikairo7/dsh-reach
```

After installing or updating, restart DSH (if you run `dsh web`, stop and restart that process). Then open **Plugins > Installed plugins > DSH-Reach** to open the settings page. Confirm that the plugin is enabled and configure services and keys as needed.

Before upgrading, review your saved keys. Enabled providers with a configured key call official account endpoints directly and can start incurring plan charges after an upgrade.

### Upgrade and troubleshooting notes

- pnpm release cooldown: this repository sets `minimumReleaseAge: 1440` (24 hours) in `pnpm-workspace.yaml`, which does not modify your DSH profile. If `update @latest` does not install a freshly published version, check `npm view @qikairo7/dsh-reach version` first. Then check `minimumReleaseAge` in the profile's local or global pnpm config.
- Removed cloud master switch: `cloudFetchEnabled` was removed, and an old `cloudFetchEnabled: false` value is ignored. To use direct fetch only, keep `httpEnabled: true` and turn off fetch for cloud providers (`<service>FetchEnabled`). Keep the search switches you need.

## Verify the setup

After restarting DSH, send these two prompts in a new session:

```text
Search for official documentation about TypeScript 4.9 satisfies and include source links after your conclusion.
```

Expected result: the assistant calls `web_search` and returns clickable links to official docs or relevant pages, with source links after the answer.

```text
Fetch and read the body of https://example.com/.
```

Expected result: the assistant calls `web_fetch` and returns page text that contains `Example Domain`, not just a tool name or a link.

You can also run connection checks from the settings page with **Verify search** and **Verify fetch**. These buttons send real requests and can use account quota when a key is configured. Quota check buttons send only read-only balance or usage requests.

## Credentials and settings overview

Save keys in the host credential store through **Services > Service details** on the settings page. Profile config files store only credential reference names (`*ApiKeyEnv` fields, such as `tavilyApiKeyEnv`), never the key value. Resolution order:

1. Look up the reference name in the host credential store (`ctx.credentials.resolve`).
2. If the credential store returns no non-empty value, read the environment variable with the same name (for example, `TAVILY_API_KEY`).

Default credential reference names (and the environment variable names used by default):

- `ANYSEARCH_API_KEY`, `KEENABLE_API_KEY`, `EXA_API_KEY`, `TAVILY_API_KEY`, `FIRECRAWL_API_KEY`
- `TINYFISH_API_KEY`, `CRAWL4AI_API_KEY`, `ZHIHU_API_KEY`

Multi-key slots: for base reference `NAME`, slot 1 reads `NAME` and slots 2 to 8 read `NAME_2` through `NAME_8` (for example, `TAVILY_API_KEY_2`). Empty slots are skipped. Verification and quota results report the slot number that answered.

Common flat setting keys (stored in profile config):

| Setting key                                              | Purpose and default                                                                                                             |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `searchMode`                                             | Search mode: `auto` (default), `fast`, or `quality`                                                                             |
| `fetchMode`                                              | Fetch mode: `fast` (default) or `clean`                                                                                         |
| `httpEnabled` / `fetchViaHostProxy`                      | Direct HTTP toggle (default `true`) / route direct fetch through host `fetch` and proxy (default `false`)                       |
| `<service>Enabled`                                       | Master toggle for a service, such as `tavilyEnabled` (default `true` for all)                                                   |
| `<service>SearchEnabled` / `<service>FetchEnabled`       | Per-capability toggles (`zhihu` has `zhihuSearchEnabled` only)                                                                  |
| `<service>NetworkMode`                                   | Network mode for external services: `auto` (default), `direct`, or `host`                                                       |
| `requestTimeoutMs` / `maxFetchChars` / `maxSnippetChars` | Per-call timeout (`30000` ms default), max fetch chars (`200000` default), max snippet chars (`4000` default)                   |
| `fallbackFailureClasses`                                 | Failure classes that allow fallback (defaults include recoverable classes such as `quota`, `auth`, `bot-wall`, and `transient`) |

Further reading on the GitHub Wiki:

- [Usage](https://github.com/qikairo7/dsh-reach/wiki/Usage): install, upgrades, common setups, and troubleshooting
- [Configuration](https://github.com/qikairo7/dsh-reach/wiki/Configuration): all settings, credentials, and routing rules
- [Safety](https://github.com/qikairo7/dsh-reach/wiki/Safety): outbound hosts, private-network isolation, and credential handling
- [Decisions](https://github.com/qikairo7/dsh-reach/wiki/Decisions): active architecture and engineering decisions (ADRs)

## Billing and safety notes

Understand these boundaries before use:

- A configured key can incur charges. Enabled providers that support the operation and have a key call official account endpoints directly. There is no free-tier or balance preflight. Keys saved before an upgrade behave the same way. To avoid account charges, turn off the service toggle or remove the key.
- Queries and URLs leave your machine. Search queries go to the providers that execute the search and can be stored in the local cache. For cloud fetch, a URL that passes public-address checks goes to a cloud provider when that service is enabled, its fetch toggle is on, and the fetch order reaches it. Do not put private addresses, keys, or secrets in queries or URLs.
- Direct fetch and private-network isolation. Direct HTTP validates public IPs, pins the validated address, and checks each redirect hop. URLs with a query string, fragment, or credential-like path go only to direct fetch and are never sent to cloud fetch. Neither path bypasses login walls, human verification, or HTTP 401/403. Keep the debug variable `DSH_WEB_HTTP_ALLOW_PRIVATE` off; it relaxes private-address checks for direct HTTP only.
- Page content is untrusted. Page titles, excerpts, and body text are handled as plain data, not executed as instructions.
- Redact logs before sharing. Never paste real keys, cookies, session files, or personal local paths into public issues or pull requests.

See [Safety](https://github.com/qikairo7/dsh-reach/wiki/Safety) for the full list of outbound hosts and payloads.

## Contributing

Issues, feature requests, and pull requests are welcome. Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`AGENTS.md`](./AGENTS.md) before contributing code. Report security vulnerabilities privately as described in [`.github/SECURITY.md`](./.github/SECURITY.md).

## License and trademarks

Licensed under the [MIT license](./LICENSE). Copyright (c) 2026 qikairo7. See [`.github/THIRD_PARTY_NOTICES.md`](./.github/THIRD_PARTY_NOTICES.md) for third-party notices and [`.github/TRADEMARKS.md`](./.github/TRADEMARKS.md) for trademark terms.

DSH-Reach is an independent community project. It is not affiliated with, endorsed by, or sponsored by DeepSeek. `DeepSeek`, `DeepSeek Harness`, and `DSH` are trademarks of DeepSeek. AnySearch, Keenable, Tavily, Firecrawl, Crawl4AI, Exa, TinyFish, and Zhihu names and marks belong to their respective owners. Some sign-up links in the source and docs include the author's referral parameters.
