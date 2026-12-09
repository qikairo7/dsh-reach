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

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) ships the `web_search` and `web_fetch` tools. Both call DeepSeek's own search API. You need a DeepSeek account, calls are billed through the official API, and coverage stops at the general web. Several places stay out of reach:

- Platforms behind a login: discussions on X, notes on Xiaohongshu, videos on Bilibili.
- Chinese communities: Zhihu questions and articles, Bilibili, and Xiaohongshu. General search engines cover these sites poorly.
- Code hosting: GitHub repositories, issues, commits, and discussions. General search engines read them incompletely.
- One question reaches one backend, so the answer is incomplete and unprocessed.

Each workaround has a cost. An MCP server or a multi-tool plugin makes the model learn many tool names and parameters, and the prompt and context grow with them. A self-hosted aggregator needs a server that you maintain. Wiring each SDK by hand needs one adapter per provider.

## How it works

DSH-Reach is a plugin for DeepSeek Harness. After you install it, `web_search` and `web_fetch` remain the only two tools. DeepSeek Harness defines their names, inputs, and result shapes. The model calls them as before and learns nothing new. What changes is behind them:

- Each query goes to several engines in parallel, chosen by language and question type. The results are merged and deduplicated. The top results are read in full, and each one gets its own summary.
- GitHub, X, Zhihu site search, Xiaohongshu, and Bilibili are connected. `web_fetch` knows them too. A GitHub repository page or issue comes back as structured content. A Bilibili video page comes back as a transcript with timestamps.
- A few providers with free tiers cover the whole feature set. AnySearch, Keenable, and GitHub run without a key. Exa, Zhihu, Tavily, and Firecrawl give credits when you sign up. X, Xiaohongshu, and Bilibili use your own login and are off by default. Turn them on in the settings page when you want them.
- Every call returns within the deadline that DeepSeek Harness gives the tool. If one provider times out, the next one answers. Weather and exchange-rate questions get a direct answer without a search.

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

All settings live on the plugin's details page. Enter keys in the credentials section. The settings page writes them to the credential store of DeepSeek Harness and never to a file. Fields that end in `ApiKeyEnv` take a reference name only, and the default is the environment variable name. Resolution checks the credential store first and the matching environment variable second, so environment variables work in CI. The settings page shows whether a key is stored and never displays the key.

The [configuration reference](https://github.com/qikairo7/dsh-reach/blob/main/CONFIGURATION.en.md) lists every field, its default, and each provider's quota.

![Settings page: the three search quality presets and the backend list](https://github.com/qikairo7/dsh-reach/raw/main/assets/settings-quality.png)

## Boundaries

- No calls to DeepSeek's paid search or fetch APIs. An architecture gate keeps the related hosts and headers out of `src/`.
- No MCP server, and no dependency on `@modelcontextprotocol/*`.
- No per-backend tools. Every capability goes through `web_search` and `web_fetch`.

The [security notes](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.en.md) cover which hosts receive queries, how page content is treated as untrusted input, and how direct fetches block private networks. They also cover the terms risks of cookie-based backends. Report vulnerabilities through GitHub's private vulnerability reporting. See [Security](https://github.com/qikairo7/dsh-reach/blob/main/.github/SECURITY.en.md).

## Development

Run `pnpm check` after a change. An exit code of 0 is the finish line. See [Contributing](https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.en.md) for how to run the project locally and how to report a problem.

## License

MIT. See the [trademarks notice](https://github.com/qikairo7/dsh-reach/blob/main/.github/TRADEMARKS.en.md) for trademarks and attribution. See the [third-party notices](.github/THIRD_PARTY_NOTICES.md) for the licenses of ported code and dependencies.
