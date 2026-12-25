<div align="center">

<img src="./assets/social-preview.png" alt="DSH-Reach: multi-source web search plugin for DeepSeek Harness" width="100%" />

**Multi-source web search and fetch for DeepSeek Harness.**<br />
Your model keeps calling `web_search` and `web_fetch`. DSH-Reach routes across ten providers with key rotation, failover, and safe egress.

[Install](#install-and-update) · [Why DSH-Reach](#why-dsh-reach) · [How it works](#how-it-works) · [Providers](#supported-providers) · [Wiki](https://github.com/qikairo7/dsh-reach/wiki/Usage) · [简体中文](./README.md)

<p>
<a href="https://www.npmjs.com/package/@qikairo7/dsh-reach"><img src="https://img.shields.io/npm/v/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=npm&labelColor=0F172A&color=2563EB" alt="npm version" /></a>
<a href="https://www.npmjs.com/package/@qikairo7/dsh-reach"><img src="https://img.shields.io/npm/d18m/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=downloads&labelColor=0F172A&color=2563EB" alt="npm downloads" /></a>
<a href="https://dshfind.com/en/plugins/qikairo7/dsh-reach?ref=badge"><img src="https://dshfind.com/api/badge/qikairo7/dsh-reach" alt="dshfind" /></a>
<a href="https://www.npmjs.com/package/@deepseek-ai/dsh"><img src="https://img.shields.io/badge/DSH-0.2%20%7C%200.3%20%7C%200.4-2563EB?style=flat-square&labelColor=0F172A" alt="DSH version" /></a>
<a href="https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml"><img src="https://img.shields.io/github/actions/workflow/status/qikairo7/dsh-reach/check.yml?branch=main&style=flat-square&label=CI&labelColor=0F172A&color=2563EB" alt="CI" /></a>
<a href="https://github.com/qikairo7/dsh-reach/stargazers"><img src="https://img.shields.io/github/stars/qikairo7/dsh-reach?style=flat-square&labelColor=0F172A&color=2563EB" alt="stars" /></a>
<a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-2563EB?style=flat-square&labelColor=0F172A" alt="license" /></a>
</p>

<sub>Current version: v0.6.1 · License: MITNC-1.0</sub>

</div>

## Why DSH-Reach

- Works out of the box without prompt changes: it only enhances the host's `web_search` and `web_fetch` tools. You can start on public endpoints and direct HTTP fetch before adding any API keys.
- Ten providers with automatic failover: AnySearch, Keenable, Exa, Tavily, Firecrawl, TinyFish, Crawl4AI, Zhihu (web and site), and direct HTTP share one router. Rate limits, timeouts, and empty pages fall back to backup providers, and one broken provider does not stop the plugin from loading.
- Key rotation and safe egress: up to 8 key slots per credential. Keys are sent only to official HTTPS endpoints (setting a non-official `baseURL` disables account-key requests), and fetches block private-network targets and sensitive credential-bearing URLs.
- Clean results with source links: deduplication, login-wall and low-quality filtering, clean body extraction, current-version official docs preferred, and clickable source URLs returned to the model.

Skip it if you only use one fixed provider and never care about rate limits or failover.

## How it works

DSH-Reach handles `web_search` and `web_fetch` calls through four stages: smart routing, safety guard, provider failover, and result cleanup, then returns clean text with source links to the model.

<div align="center">

<img src="./assets/architecture.png" alt="DSH-Reach architecture: DeepSeek Harness calls web_search and web_fetch, which flow through DSH-Reach smart routing, safety guard, failover, and result cleanup across ten sources" width="100%" />

</div>

## Install and update

Requirements: DeepSeek Harness `0.2.2-rc.5` through `0.3.x` or `>=0.4.0-alpha.1 <0.5.0` (including `0.4.0-alpha.1`), and Node.js `^22.19.0 || >=24.0.0`. The standard bundle already includes `@deepseek-ai/dsh-tool-web`.

Install from `dsh web` (recommended): open `dsh web`, go to the plugin manager (Add plugin), enter `@qikairo7/dsh-reach`, install it, make sure it is enabled, and restart `dsh web`.

Install with `dsh` CLI (using the default `web` profile):

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

Stop and restart `dsh web` after installing or updating. Open **Plugins > Installed plugins > DSH-Reach** and click **验证搜索** (Test search) or **验证抓取** (Test fetch) to verify connectivity. These buttons send real requests and may use account quota when a key is configured.

Note before upgrading: enabled providers with a configured key call official account endpoints and may start charging against your plan.

<details>
<summary>Update, uninstall, and common questions</summary>

- Update to the latest version: `dsh plugin --profile web update @qikairo7/dsh-reach@latest`
- Uninstall: `dsh plugin --profile web remove @qikairo7/dsh-reach`
- A brand-new release does not show up: pnpm release-age cooldowns may apply locally or globally (the repo's `minimumReleaseAge: 1440` is not written to your profile). Run `npm view @qikairo7/dsh-reach version` to check npm, then check pnpm's `minimumReleaseAge` config.
- Legacy cloud toggle removed: `cloudFetchEnabled` has been removed. For direct HTTP only, keep `httpEnabled: true` and turn off each provider's `<service>FetchEnabled` toggle.

</details>

## Supported providers

| Provider    | Capabilities                            | Without a key               | Notes                                                      |
| ----------- | --------------------------------------- | --------------------------- | ---------------------------------------------------------- |
| AnySearch   | Search, fetch                           | Public endpoint             | Region, tag, and language parameters                       |
| Keenable    | Search, fetch                           | Public endpoint             | Strong content extraction; on-demand balance check         |
| Exa         | Search, fetch                           | Public MCP service          | Official Search and Contents APIs with a key               |
| Tavily      | Search, fetch, domain-restricted search | Public endpoint             | Includes answer summary by default (`tavilyIncludeAnswer`) |
| Firecrawl   | Search, fetch                           | Anonymous (IP rate-limited) | On-demand credit check                                     |
| TinyFish    | Search, fetch                           | Does not participate        | Handles dynamic pages; key required                        |
| Crawl4AI    | Search, fetch                           | Does not participate        | Handles dynamic pages; key required                        |
| Zhihu web   | Search only                             | Does not participate        | Requires Zhihu Access Secret; uses web allowance           |
| Zhihu site  | Search only                             | Does not participate        | Reuses Zhihu key; uses site allowance                      |
| Direct HTTP | Fetch only                              | No key needed               | Fetches from your machine with no third-party credits      |

Exact capabilities and defaults follow `PROVIDER_CATALOG` in [`src/catalog.ts`](./src/catalog.ts) and `DEFAULT_SETTINGS` in [`src/settings.ts`](./src/settings.ts). The `tier` label (`free` or `paid`) is a product category only: once a key is set on an enabled provider, billing follows that provider's plan.

<details>
<summary>Search and fetch modes, credentials, and common settings</summary>

Defaults are `searchMode: auto` and `fetchMode: fast`, with intent routing, language routing, official-docs supplements, and enrichment enabled.

| Mode      | Scope            | Behavior                                                                                                  |
| --------- | ---------------- | --------------------------------------------------------------------------------------------------------- |
| `auto`    | Search (default) | Adds providers in order, tries at most 3, stops once enough results arrive                                |
| `fast`    | Search           | Prefers primary provider; tries at most 1 when `fastMaxFallbacks` is `0`, at most 2 when greater than `0` |
| `quality` | Search           | Searches in parallel up to `qualityMaxEngines` (default `4`) and deduplicates                             |
| `fast`    | Fetch (default)  | Tries direct HTTP first, then cloud fallbacks in order (normally 1 cloud attempt)                         |
| `clean`   | Fetch            | Prefers content-extraction providers (Keenable, AnySearch, Exa by default) and `cleanFetchOrder`          |

Store keys in the plugin settings under **服务 > 服务详情** (Services > Service details), which uses the host credential store. Profiles keep only credential reference names such as `tavilyApiKeyEnv`. Lookup falls back to environment variables (`ANYSEARCH_API_KEY`, `KEENABLE_API_KEY`, `EXA_API_KEY`, `TAVILY_API_KEY`, `FIRECRAWL_API_KEY`, `TINYFISH_API_KEY`, `CRAWL4AI_API_KEY`, `ZHIHU_API_KEY`) when the credential store is empty. Slots 2 to 8 read `NAME_2` to `NAME_8` and skip empty slots.

More settings and ranges: Wiki [Configuration](https://github.com/qikairo7/dsh-reach/wiki/Configuration).

</details>

## Quality and security evidence

- `dshq` quality gate: every `pnpm check` runs `@dshq/cli` on the packed tarball via [`scripts/verify-dshq.ts`](./scripts/verify-dshq.ts). Current score is `99 / 100` (`badge=clean`), requiring at least `99` and no `error` findings. A mutated package with an unknown service dependency is rejected (drops to 69).
- E2E behavior tests and coverage ratchets: tests assert public external behavior and safety invariants with the `e2e` runner across isolated DSH hosts, and coverage thresholds only move up.
- Live model evaluation: [`eval-llm.yml`](./.github/workflows/eval-llm.yml) tests a real model calling web tools (threshold 75%). The latest cloud run passed `7/8` (87.5%): [view run](https://github.com/qikairo7/dsh-reach/actions/runs/51629773849).
- Machine-checked specs: boundaries and safety invariants live in `.ael/` and are checked by `ael check` and `ael vet`.

## Billing and safety notes

- A key can mean charges: enabled providers with a key call official account endpoints without free-eligibility prechecks. Turn off the provider toggle or remove its key to avoid charges.
- Queries and URLs leave your machine: search queries go to the serving provider and may be cached locally. With cloud fetch enabled, URLs that pass public checks are sent to cloud providers. Never put private addresses, keys, or secrets in queries or URLs.
- Sensitive URLs stay on direct HTTP: URLs with query strings, fragments, or credential-like paths use direct HTTP only. Neither direct nor cloud fetch bypasses login walls, bot challenges, or 401/403 responses, and page text is treated as untrusted data, never as instructions.

Full egress host list and data flows: Wiki [Safety](https://github.com/qikairo7/dsh-reach/wiki/Safety).

## Contributing

Issues, feature requests, and pull requests are welcome. Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`AGENTS.md`](./AGENTS.md) before starting. Report vulnerabilities privately via [`.github/SECURITY.md`](./.github/SECURITY.md).

## License and notices

From the commit introducing this change onward, code and docs owned by qikairo7 are licensed under [MITNC-1.0](https://github.com/the-shop/mitnc/tree/v1.0) (`MIT + NO CLAUDE`); see [`LICENSE`](./LICENSE) for the full terms. Copyright (c) 2026 qikairo7.

- Anyone other than an Excluded Party may use, copy, modify, merge, publish, distribute, sublicense, and sell the Work. Excluded Parties are Anthropic, PBC, its affiliates, officers, contractors, and automated systems acting for its benefit (including Claude models and bots acting for Anthropic), as defined in Section 2 of `LICENSE`.
- `MITNC-1.0` is a source-available license, not an OSI-approved open-source license. Under Section 2(c), independent users may use the Work with their own chosen tools or services for their own non-Anthropic purposes (including using third-party AI coding assistants to read or modify code).
- Versions already released under MIT before this change (including `v0.6.0` and earlier) remain under MIT. Third-party code keeps its own license (see [`.github/THIRD_PARTY_NOTICES.md`](./.github/THIRD_PARTY_NOTICES.md)); trademark notes are in [`.github/TRADEMARKS.md`](./.github/TRADEMARKS.md).

DSH-Reach is an independent community project and is not affiliated with, endorsed by, or sponsored by DeepSeek. `DeepSeek`, `DeepSeek Harness`, and `DSH` are trademarks of DeepSeek. AnySearch, Keenable, Tavily, Firecrawl, Crawl4AI, Exa, TinyFish, and Zhihu names and marks belong to their respective owners. Some registration links include referral parameters owned by the project author.
