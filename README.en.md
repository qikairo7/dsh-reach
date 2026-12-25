<div align="center">

<img src="./assets/social-preview.png" alt="DSH-Reach: multi-source web search plugin for DeepSeek Harness" width="100%" />

<strong>Give DeepSeek Harness the whole internet.</strong><br />
Your model keeps calling the host's <code>web_search</code> and <code>web_fetch</code>. Behind them, DSH-Reach coordinates ten search and fetch providers with source routing, key rotation, failover, and safe egress.

[简体中文](./README.md) · [English](./README.en.md)

<a href="https://www.npmjs.com/package/@qikairo7/dsh-reach"><img src="https://img.shields.io/npm/v/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=npm&color=2563EB" alt="npm version" /></a>
<a href="https://www.npmjs.com/package/@qikairo7/dsh-reach"><img src="https://img.shields.io/npm/d18m/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=downloads&color=0284C7" alt="npm downloads" /></a>
<a href="https://dshfind.com/en/plugins/qikairo7/dsh-reach?ref=badge"><img src="https://dshfind.com/api/badge/qikairo7/dsh-reach" alt="dshfind" /></a>
<a href="https://www.npmjs.com/package/@deepseek-ai/dsh"><img src="https://img.shields.io/badge/DSH-0.2%20%7C%200.3%20%7C%200.4-1D4ED8?style=flat-square" alt="DSH version" /></a>
<a href="https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml"><img src="https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml/badge.svg?branch=main" alt="CI" /></a>
<a href="https://github.com/qikairo7/dsh-reach/stargazers"><img src="https://img.shields.io/github/stars/qikairo7/dsh-reach?style=flat-square&color=F59E0B" alt="stars" /></a>
<a href="./LICENSE"><img src="https://img.shields.io/npm/l/%40qikairo7%2Fdsh-reach?style=flat-square&color=334155" alt="license" /></a>

<a href="#install-and-update">Install</a> · <a href="#why-dsh-reach">Highlights</a> · <a href="#supported-providers">Providers</a> · <a href="#quality-and-security-evidence">Quality</a> · <a href="https://github.com/qikairo7/dsh-reach/wiki/Usage">Usage guide</a> · <a href="https://github.com/qikairo7/dsh-reach/wiki/Configuration">Configuration</a> · <a href="https://github.com/qikairo7/dsh-reach/wiki/Safety">Safety</a> · <a href="https://github.com/qikairo7/dsh-reach/issues">Issues</a>

<sub>Current version: v0.6.1</sub>

</div>

## Why DSH-Reach

Web access in DeepSeek Harness usually breaks in four ways: a single provider rate-limits you, an expired key kills the task, a fetched page returns markup noise, or a key or private address leaks to the wrong host. DSH-Reach handles these inside the plugin without asking the model to learn new tools.

- No new model-facing tools. The plugin provides and enhances the host's `web_search` and `web_fetch` only. It never registers provider-specific tools.
- Works without keys to start. AnySearch, Keenable, and Tavily offer public access without a key. Firecrawl allows anonymous access (IP rate-limited). Exa uses its public MCP service. Direct HTTP fetch from your machine needs no key.
- Ten providers behind two tools. AnySearch, Keenable, Tavily, Firecrawl, TinyFish, Crawl4AI, Zhihu web, Zhihu site, Exa, and direct HTTP. Chinese queries, default queries, official docs, and news freshness each have their own routing and order.
- Key rotation and failover. Each credential reference supports up to 8 key slots. Errors 401, 402, 403, and 429 rotate to the next key. Timeouts, rate limits, and empty bodies trigger provider fallback.
- Cleaner results. Results are deduplicated and domains normalized. Login walls and low-quality pages are filtered out. Official documentation prefers current versions, and enrichment can summarize long pages. Weather and exchange-rate queries use dedicated live data endpoints instead of search snippets.
- Keys go only to official endpoints. Each credential is sent only to that provider's official HTTPS endpoint. Setting a custom non-official `baseURL` disables account-key requests for that provider, so your keys are never sent to relay servers.
- Private networks and credentials stay isolated. Direct HTTP blocks loopback, private, link-local, and reserved addresses, validates every redirect hop, and guards against DNS rebinding. Cloud fetch rejects private targets and URLs with credentials or sensitive signing parameters, and stops on login walls, bot challenges, or 401/403 responses.

You do not need this plugin if you use one fixed search tool on one vendor and never need fallback or multiple sources.

## How it works

DSH-Reach handles `web_search` and `web_fetch` requests inside the host, selects providers, applies safety checks and cleanup, and returns clean text with clickable source URLs to the model.

```mermaid
flowchart LR
    M["Model"] -->|calls web_search / web_fetch| P["DSH-Reach"]
    P --> R["Routing: search mode, language, intent, freshness, official docs"]
    R --> S["Safety: official-domain binding, private IP block, URL credential checks"]
    S --> F["Execution: key-slot rotation, timeout handling, provider failover"]
    F --> L["Cleanup: deduplication, domain normalization, content extraction"]
    L --> M
    S --> EXT["Providers: AnySearch · Keenable · Exa · Tavily · Firecrawl · TinyFish · Crawl4AI · Zhihu · Direct HTTP"]
    F --> EXT
```

## Install and update

### Requirements

Exact engine ranges come from the `engines` and `packageManager` fields in [`package.json`](./package.json):

- DeepSeek Harness: `0.2.2-rc.5` through `0.3.x`, plus `>=0.4.0-alpha.1 <0.5.0` (including `0.4.0-alpha.1`, verified on an isolated host for settings and tool flows).
- Node.js: `^22.19.0 || >=24.0.0`.
- Host web tools: the profile must provide `@deepseek-ai/dsh-tool-web` (included in the standard bundle). Without it the host has no `web_search` or `web_fetch` tools, and the plugin only logs a warning.
- pnpm: `dsh plugin` uses the profile's pnpm. Source development uses the version pinned in `packageManager`.

### Install from the `dsh web` UI

1. Start `dsh web` and open the plugin manager (Add plugin / 添加插件).
2. Enter the full npm package name `@qikairo7/dsh-reach` and install it.
3. Confirm DSH-Reach is enabled in the installed plugins list. Restart `dsh web` or reload the plugin as prompted.

### Install with the `dsh` CLI

The commands below use the `web` profile (the default for `dsh web`). Replace `web` with another profile name if needed.

Install:

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

Update to the latest release:

```bash
dsh plugin --profile web update @qikairo7/dsh-reach@latest
```

Uninstall:

```bash
dsh plugin --profile web remove @qikairo7/dsh-reach
```

Stop and restart `dsh web` (or your DSH process) after installing or updating. Then open **Plugins > Installed plugins > DSH-Reach** to check the settings and make sure the plugin is enabled.

Check your saved keys before updating. Enabled providers that have a key call their official account endpoints and may start charging against your plan.

<details>
<summary>Release cooldown and legacy settings</summary>

- pnpm minimum release age: `minimumReleaseAge: 1440` (24 hours) in `pnpm-workspace.yaml` is not written to your DSH profile. If `update @latest` misses a brand-new release, run `npm view @qikairo7/dsh-reach version` to confirm it is on npm, then check the `minimumReleaseAge` setting in your local or global pnpm config.
- Legacy cloud toggle removed: `cloudFetchEnabled` has been removed, and `cloudFetchEnabled: false` in old configs is ignored. To use direct HTTP fetch only, keep `httpEnabled: true` and turn off each cloud provider's fetch switch (`<service>FetchEnabled`).

</details>

### Verify the installation

In a new DSH session, send these two prompts in order:

```text
Search for the official TypeScript 4.9 satisfies documentation and include source links in your answer.
```

Expected result: the assistant calls `web_search` and returns links you can open to official docs or relevant pages.

```text
Fetch the body text of https://example.com/.
```

Expected result: the assistant calls `web_fetch` and returns page text containing `Example Domain`.

You can also click "验证搜索" (Test search) and "验证抓取" (Test fetch) in the plugin settings page. These buttons send real requests and may use account quota when a key is set. "查额度" (Check quota) only sends read-only balance or usage queries.

## Supported providers

Provider capabilities and defaults follow `PROVIDER_CATALOG` in [`src/catalog.ts`](./src/catalog.ts) and `DEFAULT_SETTINGS` in [`src/settings.ts`](./src/settings.ts).

| Provider (id)             | Capabilities                            | Without a key               | Default credential reference (env var) | Notes                                                              |
| ------------------------- | --------------------------------------- | --------------------------- | -------------------------------------- | ------------------------------------------------------------------ |
| AnySearch (`anysearch`)   | Search, fetch                           | Public endpoint             | `ANYSEARCH_API_KEY`                    | Region, tag, and language parameters                               |
| Keenable (`keenable`)     | Search, fetch                           | Public endpoint             | `KEENABLE_API_KEY`                     | On-demand balance check                                            |
| Exa (`exa`)               | Search, fetch                           | Public MCP service          | `EXA_API_KEY`                          | Uses official Search and Contents APIs when a key is set           |
| Tavily (`tavily`)         | Search, fetch, domain-restricted search | Public endpoint             | `TAVILY_API_KEY`                       | On-demand usage check; `tavilyIncludeAnswer` is enabled by default |
| Firecrawl (`firecrawl`)   | Search, fetch                           | Anonymous (IP rate-limited) | `FIRECRAWL_API_KEY`                    | On-demand credit check                                             |
| TinyFish (`tinyfish`)     | Search, fetch (dynamic pages)           | Does not participate        | `TINYFISH_API_KEY`                     | Key required; on-demand wallet balance check                       |
| Crawl4AI (`crawl4ai`)     | Search, fetch (dynamic pages)           | Does not participate        | `CRAWL4AI_API_KEY`                     | Key required; check balance in the provider dashboard              |
| Zhihu web (`zhihu`)       | Search only                             | Does not participate        | `ZHIHU_API_KEY`                        | Requires a Zhihu Access Secret; uses the web search allowance      |
| Zhihu site (`zhihu-site`) | Search only                             | Does not participate        | `ZHIHU_API_KEY`                        | Reuses the Zhihu key and the site search allowance                 |
| Direct HTTP (`http`)      | Fetch only                              | No key needed               | None                                   | Fetches from your machine without third-party credits              |

The catalog `tier` (`free` or `paid`) is a product category label. Once you set a key on an enabled provider, whether calls cost money and how much quota they use depend on that provider's plan rules.

## Search and fetch modes

Defaults come from [`config/cordis.patch.yml`](./config/cordis.patch.yml) and `DEFAULT_SETTINGS`: `searchMode` is `auto`, `fetchMode` is `fast`. Intent routing, language routing, official-docs supplements, news freshness supplements, and enrichment are enabled by default. Provider orders can be changed in the settings page.

| Mode      | Scope            | Behavior                                                                                                                                                     |
| --------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auto`    | Search (default) | Adds providers in order, tries at most 3 providers, and stops once enough results arrive                                                                     |
| `fast`    | Search           | Prefers the primary provider. With `fastMaxFallbacks` set to `0`, tries at most 1 provider; with any value greater than `0`, tries at most 2 providers       |
| `quality` | Search           | Searches in parallel up to `qualityMaxEngines` (default `4`), merges and deduplicates results, and honors `qualityExcludedProviders`                         |
| `fast`    | Fetch (default)  | Tries enabled direct HTTP first, then cloud providers in order when fallback is allowed (normally 1 cloud attempt, relaxed to 2 on a specific 401 rejection) |
| `clean`   | Fetch            | Tries direct HTTP first, then content-extraction providers (Keenable, AnySearch, Exa by default) and `cleanFetchOrder` when direct fetch fails or is empty   |

## Credentials and common settings

Set keys in the plugin settings page under **服务 > 服务详情** (Services > Service details), which stores them in the host credential store. Profile config files keep only credential reference names such as `tavilyApiKeyEnv`, not key values.

Lookup order:

1. The host credential store (`ctx.credentials.resolve`).
2. The environment variable of the same name, such as `TAVILY_API_KEY`, when the credential store is empty.

Key slots: with reference name `NAME`, slot 1 reads `NAME`, and slots 2 to 8 read `NAME_2` through `NAME_8` (for example `TAVILY_API_KEY_2`). Empty slots are skipped. Verification and quota results report which slot answered. Default environment variable names are `ANYSEARCH_API_KEY`, `KEENABLE_API_KEY`, `EXA_API_KEY`, `TAVILY_API_KEY`, `FIRECRAWL_API_KEY`, `TINYFISH_API_KEY`, `CRAWL4AI_API_KEY`, and `ZHIHU_API_KEY`.

<details>
<summary>Common flat settings and defaults</summary>

`SETTINGS_SPEC` maps flat setting keys to nested config fields. Exact defaults and valid ranges live in [`src/settings.ts`](./src/settings.ts) and the Wiki [Configuration](https://github.com/qikairo7/dsh-reach/wiki/Configuration) page.

| Setting key                                              | Purpose and default                                                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `searchMode`                                             | Search mode: `auto` (default), `fast`, or `quality`                                                           |
| `fetchMode`                                              | Fetch mode: `fast` (default) or `clean`                                                                       |
| `httpEnabled` / `fetchViaHostProxy`                      | Direct HTTP toggle (default `true`) / route direct fetch through host `fetch` and proxy (default `false`)     |
| `<service>Enabled`                                       | Master toggle for a service, such as `tavilyEnabled` (default `true` for all)                                 |
| `<service>SearchEnabled` / `<service>FetchEnabled`       | Per-capability toggles (`zhihu` has `zhihuSearchEnabled` only)                                                |
| `<service>NetworkMode`                                   | Network mode for external services: `auto` (default), `direct`, or `host`                                     |
| `requestTimeoutMs` / `maxFetchChars` / `maxSnippetChars` | Per-call timeout (`30000` ms default), max fetch chars (`200000` default), max snippet chars (`4000` default) |
| `fallbackFailureClasses`                                 | Failure classes that allow fallback (defaults include `quota`, `auth`, `bot-wall`, and `transient`)           |

</details>

## Quality and security evidence

DSH-Reach enforces its guarantees in CI on every change rather than relying on manual checks.

- `dshq` quality gate. Every `pnpm check` run executes [`scripts/verify-dshq.ts`](./scripts/verify-dshq.ts) against the packed tarball with `@dshq/cli`. The current score is **99 / 100 (`badge=clean`)**, and the gate fails on scores below `99` or any `error` finding. The same script injects an unknown service dependency into a copy of the build and requires the `graph/missing-service` rule to reject it (the mutated package drops to 69 and is rejected).
- Behavior E2E and coverage ratchets. Tests use the `e2e` runner to assert public external behavior: search and fetch contracts, key rotation, official-domain key isolation, private redirect refusal, settings persistence, and release recovery. CI runs logic and desktop suites in parallel across isolated DSH hosts, and coverage thresholds only move up.
- Live model evaluation. The [`eval-llm.yml`](./.github/workflows/eval-llm.yml) workflow runs a real model against live web tools with a 75% pass threshold. The latest cloud run passed `7/8` (87.5%): [view the run](https://github.com/qikairo7/dsh-reach/actions/runs/51629773849).
- Machine-checked specs. Architecture boundaries, security invariants, and verifier bindings live in `.ael/` and are checked by `ael check` and `ael vet` in CI. Plugin startup isolates individual provider registration, so one broken provider config does not take down the whole plugin.

## Billing and safety notes

Keep these boundaries in mind before you use the plugin:

- A key can mean charges. Enabled providers with a configured key call their official account endpoints without checking free eligibility. Turn off the provider toggle or remove its key to avoid account charges.
- Queries and URLs leave your machine. Search queries go to the provider that handles the search and may be cached locally. When cloud fetch runs, URLs that pass safety checks are sent to the selected cloud provider. Never put private addresses, keys, or secrets in queries or URLs.
- Sensitive URLs use direct HTTP only. URLs with query strings, fragments, or credential-like path patterns are fetched only by direct HTTP and are never sent to cloud fetch providers. Neither direct nor cloud fetch bypasses login walls, bot challenges, or 401/403 responses.
- Page content is untrusted data. Titles, snippets, and page bodies are treated as text, never as system instructions.
- Redact logs before sharing. Do not paste real keys, cookies, session files, or local personal paths into public issues or pull requests.

The full list of egress hosts and data flows is on the Wiki [Safety](https://github.com/qikairo7/dsh-reach/wiki/Safety) page.

## Contributing

Issues, feature requests, and pull requests are welcome. Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`AGENTS.md`](./AGENTS.md) before starting. Report security vulnerabilities privately through the channel described in [`.github/SECURITY.md`](./.github/SECURITY.md).

## License and trademarks

This project is licensed under the [MIT License](./LICENSE), copyright qikairo7 (2026). See [`.github/THIRD_PARTY_NOTICES.md`](./.github/THIRD_PARTY_NOTICES.md) for third-party notices and [`.github/TRADEMARKS.md`](./.github/TRADEMARKS.md) for trademark notes.

DSH-Reach is an independent community project and is not affiliated with, endorsed by, or sponsored by DeepSeek. `DeepSeek`, `DeepSeek Harness`, and `DSH` are trademarks of DeepSeek. AnySearch, Keenable, Tavily, Firecrawl, Crawl4AI, Exa, TinyFish, and Zhihu names and marks belong to their respective owners. Some registration links in source code and documentation include referral parameters owned by the project author.
