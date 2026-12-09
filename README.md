<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-light.png">
  <img src="assets/wordmark.png" alt="DSH-Reach" width="420">
</picture>

### <code>web_search</code> 还是 <code>web_fetch</code>，背后是整个互联网

[English](README.en.md) | 中文

<a href="https://github.com/qikairo7/dsh-reach/releases">Releases</a> · <a href="https://github.com/qikairo7/dsh-reach/blob/main/CONFIGURATION.md">配置</a> · <a href="https://github.com/qikairo7/dsh-reach/issues">问题反馈</a>

[![License](https://img.shields.io/badge/license-MIT-111111?style=flat-square)](LICENSE)
[![powered by dsh](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
[![checks](https://img.shields.io/github/actions/workflow/status/qikairo7/dsh-reach/check.yml?branch=main&style=flat-square&label=checks)](https://github.com/qikairo7/dsh-reach/actions/workflows/check.yml)

</div>

## 为什么需要它

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 自带 `web_search` 和 `web_fetch`，背后是 DeepSeek 自己的搜索接口。它要登录 DeepSeek 账号、走官方接口计费，覆盖范围只有通用网页。很多地方够不着：

- 要登录才能用的平台：X 上的讨论、小红书的笔记、B 站的视频。
- 中文社区：知乎的问答和文章、B 站、小红书。通用引擎对这些站点的覆盖很差。
- 代码托管：GitHub 上的仓库、issue、提交记录和讨论，通用引擎读不完整。
- 一次提问只问一家，答不全，也不整理。

绕过去的办法各有代价。加一个 MCP server 或多工具插件，模型要多学一堆工具名和参数，提示词和上下文都跟着涨；自己搭聚合服务，要维护一台机器；逐家接 SDK，每家都要写适配。

## 它怎么解决

DSH-Reach 是 DeepSeek Harness 的插件。装上以后，`web_search` 和 `web_fetch` 还是这两个工具，不多不少：名字、入参和返回形状由宿主定义，模型照常调用，一个新工具都不用学。变的是背后：

- 按语言和问题类型挑几家引擎并行提问，结果合并去重，排在前面的几条读回正文，每条各写一段摘要。
- GitHub、X、知乎站内、小红书、B 站都接了进来。`web_fetch` 也认得这些地方：GitHub 的仓库页和 issue 读回整理好的内容，B 站视频页读出带时间轴的字幕。
- 注册几家送额度的服务，整套能力就齐了：AnySearch、Keenable、GitHub 不填 Key 也能跑，Exa、知乎、Tavily、Firecrawl 注册就送额度。X、小红书、B 站用你自己的登录态，默认关闭，想用时在设置页打开。
- 每次调用都有答案：在宿主的期限内一定交回结果，一家超时就换下一家。天气和汇率这类问题直接作答，不走检索。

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

这个项目不从 npm 发布。从源码装用下面的命令；也可以从 [Releases](https://github.com/qikairo7/dsh-reach/releases) 下载 `.tgz`，跑 `dsh plugin --profile web add <安装包路径>`。

```
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
dsh plugin --profile web add .
```

先 `pnpm install` 再装插件。插件有两个运行期依赖：`@deepseek-ai/schemastery` 和 `wreq-js`。安装时会回一句 peer 依赖警告，因为 cordis、dsh-web 这些包由宿主提供，可以忽略。

<details>
<summary>让 agent 帮你装</summary>

把下面这句话发给已经装好 DSH 的 agent：

> 从源码装上 DSH-Reach：git clone https://github.com/qikairo7/dsh-reach.git，进目录跑 pnpm install --frozen-lockfile，再跑 dsh plugin --profile web add .，重启 DSH，最后在「插件 > 已安装插件」里确认 DSH-Reach 在列表中、详情页能打开。

</details>

装完重启 DSH。打开“插件 > 已安装插件”，列表里有“DSH-Reach”；详情页的“后端与凭据”里能看到上面这些来源。

<details>
<summary>升级</summary>

在检出里 `git pull`，再跑一遍 `dsh plugin --profile web add .`，然后重启 DSH。升 DSH 本体前先看上面的版本范围。

</details>

## 配置

Key 填在插件详情页的凭据区。设置页把它写进宿主的凭据库，不落到任何文件。字段表里以 `ApiKeyEnv` 结尾的项只填引用名，默认就是环境变量名；解析时先查凭据库，再读同名环境变量，所以在 CI 里给环境变量也能跑。设置页只显示 Key 有没有存过，不回显 Key 本身。

每个字段的意思、默认值和各家的额度见[配置文档](https://github.com/qikairo7/dsh-reach/blob/main/CONFIGURATION.md)。

![设置页：搜索质量三档与后端列表](https://github.com/qikairo7/dsh-reach/raw/main/assets/settings-quality.png)

## 边界

- 不调用付费的 DeepSeek 搜索和抓取接口。相关地址和标记在 `src/` 里不出现，由架构门禁守着。
- 不新增 MCP server，也不依赖 `@modelcontextprotocol/*`。
- 不给某个后端单独注册工具，所有能力都走 `web_search` 和 `web_fetch`。

查询发往哪些主机、页面内容怎么按不可信输入处理、直连抓取怎么拦私网地址，见[安全边界](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md)。用登录态的条款风险也写在那里。漏洞报告走 GitHub 的私密漏洞报告，见[漏洞报告](https://github.com/qikairo7/dsh-reach/blob/main/.github/SECURITY.md)。

## 开发

改完代码跑 `pnpm check`，退出码是 0 才算完。怎么在本地跑起来、怎么报问题，见[参与贡献](https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.md)。

## 许可

项目用 MIT 许可。商标与归属见[商标](https://github.com/qikairo7/dsh-reach/blob/main/.github/TRADEMARKS.md)，移植源码和依赖的许可证见[第三方声明](.github/THIRD_PARTY_NOTICES.md)。
