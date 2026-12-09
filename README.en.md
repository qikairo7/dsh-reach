<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-light.png">
  <img src="assets/wordmark.png" alt="DSH-Reach" width="420">
</picture>

### <code>web_search</code> is still <code>web_fetch</code>. Behind it, the whole internet.

English | [中文](README.md)

<a href="https://github.com/qikairo7/dsh-reach/releases">Releases</a> · <a href="https://github.com/qikairo7/dsh-reach/blob/main/CONFIGURATION.en.md">Configuration</a> · <a href="https://github.com/qikairo7/dsh-reach/issues">Issues</a>

[![License](https://img.shields.io/badge/license-MIT-111111?style=flat-square)](LICENSE)
[![powered by dsh](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
[![checks](https://img.shields.io/github/actions/workflow/status/qikairo7/dsh-reach/check.yml?branch=main&style=flat-square&label=checks)](https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml)

</div>

## Why you need it

`web_search` and `web_fetch` from DeepSeek Harness call the official API. They need a DeepSeek account, they are billed per call, and they cover only the general web. Platforms behind a login, Chinese communities, and code hosting stay out of reach, and one question to one backend comes back incomplete. The full requirements are in the [requirements](docs/requirements/REQUIREMENTS.md).

## How it works

After you install it, `web_search` and `web_fetch` remain the only two tools, and the model calls them as before. What changes is behind them: engines chosen by language and question type are asked in parallel, results are merged and deduplicated, the top results are read in full and summarized one by one. GitHub, X, Zhihu site search, Xiaohongshu, and Bilibili are connected. Every call returns within its deadline. Detail is in the [requirements](docs/requirements/REQUIREMENTS.md).

## What it connects to

<!-- gen:sources start -->

| Source            | Search | Fetch | Credentials  | Quota                                                      | Sign up                                                          |
| ----------------- | ------ | ----- | ------------ | ---------------------------------------------------------- | ---------------------------------------------------------------- |
| AnySearch         | ✓      | ✓     | Optional     | 1,000 requests a day                                       | [Sign up](https://www.anysearch.com/login?mode=signUp)           |
| Keenable          | ✓      | ✓     | Optional     | 100,000 requests a month                                   | [Sign up](https://app.keenable.ai/signup)                        |
| Exa               | ✓      | ✓     | Required     | $10 of credit a month, plus $10 once at sign-up            | [Sign up](https://dashboard.exa.ai)                              |
| Zhihu web search  | ✓      |       | Required     | 5,000 requests a day                                       | [Sign up](https://developer.zhihu.com)                           |
| Zhihu site search | ✓      |       | Required     | 5,000 requests a day, counted separately from web search   | [Sign up](https://developer.zhihu.com)                           |
| AIHOT             | ✓      |       | None         | No key, 60 requests a minute                               | [API page](https://aihot.news/agent?tab=api)                     |
| Bing              | ✓      |       | None         | Not published                                              | Not needed                                                       |
| GitHub            | ✓      | ✓     | Optional     | 10 searches a minute, 60 fetches an hour                   | [Create a token](https://github.com/settings/tokens)             |
| X                 | ✓      |       | Login cookie | Rate-limited by the website                                | [Log in](https://x.com)                                          |
| Bilibili          | ✓      | ✓     | Login cookie | Rate-limited by the website                                | [Log in](https://www.bilibili.com)                               |
| Xiaohongshu       | ✓      |       | Login cookie | Rate-limited by the website, strict risk control           | [Log in](https://www.xiaohongshu.com)                            |
| Tavily            | ✓      | ✓     | Optional     | 1,000 credits a month                                      | [Sign up](https://app.tavily.com)                                |
| Firecrawl         | ✓      | ✓     | Optional     | 1,000 credits a month, 20,000 more through a referral link | [Referral link](https://www.firecrawl.dev/referral?rid=WUS6B3V8) |
| Crawl4AI          | ✓      | ✓     | Required     | 1,000 credits a month                                      | [Referral link](https://crawl4ai.com/r/qhyqhy-aaf3)              |
| Direct HTTP       |        | ✓     | None         | Your machine connects directly                             | Not needed                                                       |

Semantic deduplication uses embedding models from SiliconFlow. It is not a search or fetch source. Without a key, results are merged by URL only.

| Optional service | Used for                              | Credentials | Quota                                                                                                                                         | Sign up                                                  |
| ---------------- | ------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| SiliconFlow      | Embeddings for semantic deduplication | Optional    | A ¥16 coupon after your first real-name verification ([campaign page](https://cloud.siliconflow.cn/me/campaigns/real-name), until 2026-12-31) | [Referral link](https://cloud.siliconflow.cn/i/E3nhNFP4) |

<!-- gen:sources end -->

## Install

<!-- gen:facts start -->

Requires DSH `>=0.2.2-rc.5 <0.4.0-0`, Node `^22.19.0 || >=24.0.0`, and pnpm 11.28.5.
<!-- gen:facts end -->

This project does not publish to npm. Use the commands below to install from source, or download the `.tgz` from [Releases](https://github.com/qikairo7/dsh-reach/releases) and run `dsh plugin --profile web add <path-to-tarball>`.

```
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
dsh plugin --profile web add .
```

Run `pnpm install` before you install the plugin. The plugin has two runtime dependencies: `@deepseek-ai/schemastery` and `wreq-js`. The install prints one peer dependency warning because the host provides cordis and dsh-web. You can ignore it.

<details>
<summary>Let an agent install it</summary>

Send this to an agent that already runs DeepSeek Harness:

> Install DSH-Reach from source: git clone https://github.com/qikairo7/dsh-reach.git, run pnpm install --frozen-lockfile in the checkout, then run dsh plugin --profile web add ., restart DeepSeek Harness, and confirm DSH-Reach shows up under Plugins > Installed plugins with its details page opening.

</details>

Restart DeepSeek Harness. Open **Plugins > Installed plugins**. The list shows **DSH-Reach**, and its details page lists the sources above under **Backends and credentials**.

<details>
<summary>Upgrade</summary>

Run `git pull` in the checkout, then run `dsh plugin --profile web add .` again, then restart DeepSeek Harness. Before you upgrade DeepSeek Harness itself, check the version range above.

</details>

## Configure

Enter keys in the credentials section of the plugin details page. They go into the host credential store, never into a file, and are never shown back. Every field, its default, and each provider quota are in the [configuration reference](https://github.com/qikairo7/dsh-reach/blob/main/CONFIGURATION.en.md).

The [configuration reference](https://github.com/qikairo7/dsh-reach/blob/main/CONFIGURATION.en.md) lists every field, its default, and each provider's quota.

![Settings page: the three search quality presets and the backend list](https://github.com/qikairo7/dsh-reach/raw/main/assets/settings-quality.png)

## Boundaries

Product direction, non-goals, and release-channel choices are in [Decisions](https://github.com/qikairo7/dsh-reach/blob/main/docs/decisions/DECISIONS.md). Which hosts receive queries and the terms risks of login-backed sources are in the [security notes](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.en.md). Report vulnerabilities through GitHub private vulnerability reporting, as described in [Security](https://github.com/qikairo7/dsh-reach/blob/main/.github/SECURITY.en.md).

## Development

Run `pnpm check` after a change. An exit code of 0 is the finish line. See [Contributing](https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.en.md) for how to run the project locally and how to report a problem.

## License

MIT. See the [trademarks notice](https://github.com/qikairo7/dsh-reach/blob/main/.github/TRADEMARKS.en.md) for trademarks and attribution. See the [third-party notices](.github/THIRD_PARTY_NOTICES.md) for the licenses of ported code and dependencies.
