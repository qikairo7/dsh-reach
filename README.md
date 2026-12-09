<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-light.png">
  <img src="assets/wordmark.png" alt="DSH-Reach" width="420">
</picture>

# DSH-Reach

<p align="center"><code>web_search</code> 还是 <code>web_fetch</code>，背后是整个互联网</p>

[English](README.en.md) | 中文

<a href="https://github.com/qikairo7/dsh-reach/releases">Releases</a> · <a href="https://github.com/qikairo7/dsh-reach/blob/main/CONFIGURATION.md">配置</a> · <a href="https://github.com/qikairo7/dsh-reach/issues">问题反馈</a>

[![License](https://img.shields.io/badge/license-MIT-111111?style=flat-square)](LICENSE)
[![powered by dsh](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
[![checks](https://img.shields.io/github/actions/workflow/status/qikairo7/dsh-reach/check.yml?branch=main&style=flat-square&label=checks)](https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml)

</div>

DSH-Reach 是 DeepSeek Harness 的插件。装上以后，`web_search` 与 `web_fetch` 还是这两个工具，模型照常调用。为什么需要它、它怎么解决，见[需求](docs/requirements/REQUIREMENTS.md)的用户问题一节。

## 它接通了什么

<!-- gen:sources start -->

| 来源         | 搜索 | 抓取 | 凭据          | 额度                                      | 注册                                                        |
| ------------ | ---- | ---- | ------------- | ----------------------------------------- | ----------------------------------------------------------- |
| AnySearch    | ✓    | ✓    | 可选          | 1,000 次/日                               | [注册](https://www.anysearch.com/login?mode=signUp)         |
| Keenable     | ✓    | ✓    | 可选          | 100,000 次/月                             | [注册](https://app.keenable.ai/signup)                      |
| Exa          | ✓    | ✓    | 必需          | 每月 $10 额度，注册再送 $10               | [注册](https://dashboard.exa.ai)                            |
| 知乎全网搜索 | ✓    |      | 必需          | 5,000 次/天                               | [注册](https://developer.zhihu.com)                         |
| 知乎站内搜索 | ✓    |      | 必需          | 5,000 次/天，与全网搜索分开计             | [注册](https://developer.zhihu.com)                         |
| AIHOT        | ✓    |      | 不需要        | 无需 Key，60 次/分                        | [API 页](https://aihot.news/agent?tab=api)                  |
| Bing         | ✓    |      | 不需要        | 官网未公布                                | 不需要                                                      |
| GitHub       | ✓    | ✓    | 可选          | 搜索 10 次/分，抓取 60 次/时              | [建 Token](https://github.com/settings/tokens)              |
| X            | ✓    |      | 登录态 Cookie | 走网页端限流                              | [登录](https://x.com)                                       |
| B 站         | ✓    | ✓    | 登录态 Cookie | 走网页端限流                              | [登录](https://www.bilibili.com)                            |
| 小红书       | ✓    |      | 登录态 Cookie | 走网页端限流，风控最严                    | [登录](https://www.xiaohongshu.com)                         |
| Tavily       | ✓    | ✓    | 可选          | 1,000 credits/月                          | [注册](https://app.tavily.com)                              |
| Firecrawl    | ✓    | ✓    | 可选          | 1,000 credits/月，推荐链接注册多送 20,000 | [推荐链接](https://www.firecrawl.dev/referral?rid=WUS6B3V8) |
| Crawl4AI     | ✓    | ✓    | 必需          | 1,000 credits/月                          | [推荐链接](https://crawl4ai.com/r/qhyqhy-aaf3)              |
| 直连 HTTP    |      | ✓    | 不需要        | 你的机器直接出网                          | 不需要                                                      |

语义去重要用到硅基流动的向量模型。它不是搜索或抓取的来源，不填也能用，只按网址归并。

| 辅助服务 | 用途               | 凭据 | 额度                                                                                                      | 注册                                                |
| -------- | ------------------ | ---- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 硅基流动 | 语义去重的向量模型 | 可选 | 首次实名认证送 ¥16 奖励券（[活动页](https://cloud.siliconflow.cn/me/campaigns/real-name)，至 2026-12-31） | [推荐链接](https://cloud.siliconflow.cn/i/E3nhNFP4) |

<!-- gen:sources end -->

## 装

<!-- gen:facts start -->

需要 DSH `>=0.2.2-rc.5 <0.4.0-0`、Node `^22.19.0 || >=24.0.0` 和 pnpm 11.28.5。
<!-- gen:facts end -->

从源码装用下面的命令。也可以从 [Releases](https://github.com/qikairo7/dsh-reach/releases) 下载 `.tgz`，跑 `dsh plugin --profile web add <安装包路径>`。让 agent 装、装完确认与升级见[操作指南](GUIDE.md)。

```
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach && pnpm install --frozen-lockfile
dsh plugin --profile web add .
```

## 链接索引

- [操作指南](GUIDE.md)：装插件、配凭据、打开登录态来源、升级。每一步做完都能看到结果。
- [配置参考](CONFIGURATION.md)：每个字段、默认值、额度与路由规则。
- [需求](docs/requirements/REQUIREMENTS.md)：要解决的问题与每个业务域的需求。
- [安全边界](docs/requirements/SAFETY.md)：什么数据离开本机、私网拦截、登录态的条款风险。
- [漏洞报告](https://github.com/qikairo7/dsh-reach/blob/main/.github/SECURITY.md)：发现漏洞时走 GitHub 私密漏洞报告，不要开公开 issue。
- [决策](docs/decisions/DECISIONS.md)：产品方向、非目标与发布渠道的取舍。
- [参与贡献](CONTRIBUTING.md)：怎么在本地跑起来、怎么报问题。

![设置页：搜索质量三档与后端列表](https://github.com/qikairo7/dsh-reach/raw/main/assets/settings-quality.png)

## 许可

项目用 MIT 许可。商标与归属见[商标](https://github.com/qikairo7/dsh-reach/blob/main/.github/TRADEMARKS.md)，移植源码和依赖的许可证见[第三方声明](.github/THIRD_PARTY_NOTICES.md)。
