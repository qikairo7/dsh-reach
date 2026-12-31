# DSH-Reach

[![DSH-Reach: multi-source web search plugin for DeepSeek Harness](./assets/social-preview.png)](./assets/social-preview.png)

DSH-Reach is a multi-provider web search and content extraction plugin for DeepSeek Harness (DSH). It is built for developers who already use DSH or want to build a reliable web research workflow. It keeps the model's familiar `web_search` and `web_fetch` tools while handling provider routing, retries, and cleanup behind the scenes.

[![npm](https://img.shields.io/npm/v/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=npm&labelColor=0F172A&color=2563EB)](https://www.npmjs.com/package/@qikairo7/dsh-reach)
[![downloads](https://img.shields.io/npm/dm/%40qikairo7%2Fdsh-reach?style=flat-square&logo=npm&logoColor=white&label=downloads&labelColor=0F172A&color=2563EB)](https://www.npmjs.com/package/@qikairo7/dsh-reach)
[![Node](https://img.shields.io/badge/Node-%5E22.19.0%20%7C%7C%20%3E%3D24.0.0-2563EB?style=flat-square&labelColor=0F172A)](https://github.com/qikairo7/dsh-reach/blob/main/package.json)
[![DSH](https://img.shields.io/badge/DSH-compatibility-2563EB?style=flat-square&labelColor=0F172A)](https://github.com/qikairo7/dsh-reach/blob/main/package.json)
[![CI](https://img.shields.io/github/actions/workflow/status/qikairo7/dsh-reach/check.yml?branch=main&style=flat-square&label=CI&labelColor=0F172A&color=2563EB)](https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml)
[![dshq gate](https://img.shields.io/badge/dshq-%E2%89%A599%20gate-2563EB?style=flat-square&labelColor=0F172A)](https://github.com/qikairo7/dsh-reach/blob/main/scripts/verify-dshq.ts)
[![License: MIT](https://img.shields.io/badge/License-MIT-2563EB.svg)](./LICENSE)

[简体中文](./README.md) · [Changelog](./CHANGELOG.md) · [Wiki](https://github.com/qikairo7/dsh-reach/wiki)

## What it does

- Keeps the `web_search` and `web_fetch` tools. You do not add new model tools or rewrite prompts.
- Coordinates AnySearch, Keenable, Exa, Tavily, Firecrawl, TinyFish, Crawl4AI, Zhihu, and direct HTTP requests from one plugin.
- X (Twitter) works as a dedicated provider inside `web_search` and `web_fetch` and is off by default. On its **X (Twitter)** service card you can separately enable an X session (for `site:x.com` search and post/Article reading) or FxEmbed (public post and Article reading without sign-in). X cookies go only to `x.com` and session results bypass the public cache. FxEmbed receives public post IDs only, never your cookie. With both enabled, session runs first and can fall back to FxEmbed, then to your configured public fetch providers. When no cookie is configured, queries and links are never sent out. See [site routing and data handling (Chinese)](./docs/native-web.md).
- Tries backup search providers after rate limits, timeouts, or empty results, and switches extraction providers according to your fetch policy.
- Supports up to 8 credential slots per provider, with key rotation and cooldowns.
- Deduplicates search results, extracts readable content, and includes source links.
- Prefers current official documentation.
- Blocks private-network fetch targets and keeps credential-bearing URLs out of cloud fetching.
- Does not bypass login walls, bot challenges, or 401/403 responses.
- AnySearch, Keenable, Tavily, and Firecrawl offer public or anonymous access. Direct HTTP needs no key. Exa uses its official REST API for search and fetch. DSH-Reach skips Exa when no key is configured.

## When to use it

You use DSH to research technical topics, read documentation, investigate a subject, or collect page content, and a single search provider is not enough. Rate limits, dynamic pages, cluttered content, and missing sources interrupt your work. DSH-Reach lets the model search, read, and cite pages without manual tool switching.

DSH-Reach is a DSH plugin, so you cannot install it directly in another chat product or coding assistant. If you are new to DSH, install [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh) first.

DSH-Reach is not a standalone browser. Pages behind logins, CAPTCHAs, or paywalls may remain inaccessible.

## How it works

DSH-Reach turns public pages into evidence you can check. It selects providers using query features and your settings, checks outbound requests, retries recoverable failures, and records request counts and usage reported by providers. It preserves headings, paragraphs, tables, and verified links where available. When caching is allowed, it can reuse a document within the same turn.

The host model interprets your question, decides what to read next, cross-checks facts, and cites sources. The plugin cannot guarantee provider coverage or decide when the evidence is sufficient. If a section cannot be located, follow a link from the original page.

If you use Clash, see the [routing guide in Chinese](./docs/clash.md) to check each API connection.

An unavailable provider does not prevent plugin loading or tool registration.

![DeepSeek Harness calls DSH-Reach through web_search and web_fetch; routing, safety checks, provider failover, and content cleaning return the final result](./assets/architecture.png)

## Usage examples

Start a new DSH session and describe your task in natural language. For example, search official documentation and include source links:

```text
Search the official TypeScript satisfies documentation and include source links.
```

Or read a page and summarize its content:

```text
Read https://example.com/ and summarize the page content.
```

Search should return source links, and fetch should return page content. Seeing only a tool name or a link does not prove that fetching worked.

To change provider order, search mode, caching, or network behavior, open the DSH-Reach settings page. Look up keys, defaults, and allowed values in [Configuration fields](./docs/configuration.en.md).

Each `web_search` and `web_fetch` call shows which retrieval or extraction service produced the result on its tool row. Select it to inspect fallbacks, cache hits, or rate limits. See the [UI and interaction guidelines](./docs/ui-design.md) (Chinese) for layout and component conventions.

## Install

Check your DSH and Node.js versions before installing. Your current profile must include the host web tools. The standard bundle includes `@deepseek-ai/dsh-tool-web`, and custom profiles must provide it.

- DeepSeek Harness `>=0.2.2-rc.5 <0.4.0-0 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || >=0.4.0-alpha.1 <0.5.0 || 0.4.1-alpha.1`
- Node.js `^22.19.0 || >=24.0.0`
- The system must run DSH and reach the selected search or fetch providers. Automated acceptance tests run on Windows only.
- API keys are optional. Add them for account quotas or access to a specific provider.

Run `dsh --version` before installing. The npm `latest` tag can change, and the range above excludes some prereleases, including DSH `0.3.0-rc.5`. The baseline is [DSH `0.4.0-rc.2`](https://www.npmjs.com/package/@deepseek-ai/dsh/v/0.4.0-rc.2). DSH `0.4.1-alpha.1` is also included in the compatibility range. See [host compatibility (Chinese)](./docs/compatibility.md) for verification status. You can keep an existing compatible version.

Recommended: install from `dsh web`.

1. Run `dsh web` and open the plugin manager (Add plugin / 添加插件).
2. Enter `@qikairo7/dsh-reach`, install it, and confirm it is enabled.
3. Stop and restart `dsh web` to load the plugin.
4. Open the DSH-Reach settings page and add keys, or start with public access.
5. Select **验证搜索** (Test search) and **验证抓取** (Test fetch) in the settings page.

Install with the CLI. Replace `web` in the command with your profile name:

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

Restart `dsh web` after installing or updating. To update to the latest version, run:

```bash
dsh plugin --profile web update @qikairo7/dsh-reach@latest
```

The settings-page test buttons send real requests and may consume account quota when a key is configured. Enabled providers with keys call official account endpoints, and charges depend on the provider's plan. Turn off the provider or remove its key if you do not want usage-based charges.

## Documentation

- [Install, upgrade, and troubleshooting](https://github.com/qikairo7/dsh-reach/wiki/Usage): updates, removal, release cooldowns, and common configuration combinations.
- [Configuration fields](./docs/configuration.en.md): profile keys, defaults, and allowed values.
- [Configuration guide (Chinese)](https://github.com/qikairo7/dsh-reach/wiki/Configuration): provider capabilities, credential references, search and fetch policies, and network modes.
- [Safety](https://github.com/qikairo7/dsh-reach/wiki/Safety): data flows, private-network blocking, credential storage, and vulnerability reports.
- [Architecture decisions](https://github.com/qikairo7/dsh-reach/wiki/Decisions): engineering constraints and trade-offs.
- [Contributing](./CONTRIBUTING.md): issue reporting, development setup, and verification commands.

## Privacy and error reporting

Anonymous error reporting (`sentryEnabled`) is off by default. When enabled in Settings ("Reading options" -> "Transport") or in the profile configuration, the plugin sends only unexpected internal programming exceptions (such as internal `TypeError` or `RangeError`) to Sentry with scrubbed stack traces so maintainers can diagnose and fix bugs.

- Never sent: API keys, cookies, search queries, fetched page text, and full URLs with query strings are never transmitted. Identifiers and credentials are scrubbed before leaving your machine. Expected failures such as rate limits (429), network timeouts, caller aborts, and private-network blocks are not reported as code errors.
- Non-intrusive: The plugin does not hook process-wide exception handlers, intercept `console`, or inspect other plugins' traffic. Failed or timed-out reports are dropped silently and never affect search or fetch results.
- Opt out: Keep the settings toggle off (default) or set `sentryEnabled: false` in your profile to guarantee zero outbound telemetry.

## License and notices

Code and documentation owned by qikairo7 are licensed under the [MIT License](./LICENSE) (Copyright (c) 2026 qikairo7), with MIT also granted retroactively to qikairo7-owned portions in all historical versions (including those published under MITNC-1.0). Ported code and dependencies keep their own licenses, and local link-density filtering is adapted from Crawl4AI (Apache-2.0). See [third-party notices](./.github/THIRD_PARTY_NOTICES.md) for full license texts and modification notes.

This product includes software developed by UncleCode (https://x.com/unclecode) as part of the Crawl4AI project (https://github.com/unclecode/crawl4ai).

DSH-Reach is an independent community project and is not affiliated with, endorsed by, or sponsored by DeepSeek. `DeepSeek`, `DeepSeek Harness`, and `DSH` are trademarks of DeepSeek. Provider names and marks belong to their respective owners.
