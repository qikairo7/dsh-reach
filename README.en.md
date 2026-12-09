<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-light.png">
  <img src="assets/wordmark.png" alt="DSH-Reach" width="420">
</picture>

# DSH-Reach

<p align="center"><code>web_search</code> is still <code>web_fetch</code>. Behind it, the whole internet.</p>

English | [中文](README.md)

<a href="https://github.com/qikairo7/dsh-reach/releases">Releases</a> · <a href="https://github.com/qikairo7/dsh-reach/blob/main/CONFIGURATION.en.md">Configuration</a> · <a href="https://github.com/qikairo7/dsh-reach/issues">Issues</a>

[![License](https://img.shields.io/badge/license-MIT-111111?style=flat-square)](LICENSE)
[![powered by dsh](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
[![checks](https://img.shields.io/github/actions/workflow/status/qikairo7/dsh-reach/check.yml?branch=main&style=flat-square&label=checks)](https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml)

</div>

DSH-Reach is a plugin for DeepSeek Harness. After you install it, `web_search` and `web_fetch` remain the only two tools, and the model calls them as before. See [requirements](docs/requirements/REQUIREMENTS.md) for why you need it and how it works.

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

Install from source with the commands below. Or download the `.tgz` from [Releases](https://github.com/qikairo7/dsh-reach/releases) and run `dsh plugin --profile web add <path-to-tarball>`. For agent-assisted install, post-install checks, and upgrades, see the [guide](GUIDE.en.md).

```
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach && pnpm install --frozen-lockfile
dsh plugin --profile web add .
```

## Documentation

- [Guide](GUIDE.en.md): install the plugin, supply credentials, turn on login-backed sources, and upgrade. Each step ends with something you can see.
- [Configuration reference](CONFIGURATION.en.md): every field, its default, each quota, and the routing rules.
- [Requirements](docs/requirements/REQUIREMENTS.md): the problem to solve and the needs of each area.
- [Security notes](docs/requirements/SAFETY.en.md): what data leaves your machine, the private-network block, and the terms risks of login-backed sources.
- [Security](https://github.com/qikairo7/dsh-reach/blob/main/.github/SECURITY.en.md): report vulnerabilities through GitHub private vulnerability reporting. Do not open a public issue.
- [Decisions](docs/decisions/DECISIONS.md): product direction, non-goals, and release-channel choices.
- [Contributing](CONTRIBUTING.en.md): how to run the project locally and how to report a problem.

![Settings page: the three search quality presets and the backend list](https://github.com/qikairo7/dsh-reach/raw/main/assets/settings-quality.png)

## License

MIT. See the [trademarks notice](https://github.com/qikairo7/dsh-reach/blob/main/.github/TRADEMARKS.en.md) for trademarks and attribution. See the [third-party notices](.github/THIRD_PARTY_NOTICES.md) for the licenses of ported code and dependencies.
