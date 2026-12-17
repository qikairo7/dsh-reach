<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-light.png">
  <img src="assets/wordmark.png" alt="DSH-Reach" width="300">
</picture>

### 在 DeepSeek Harness 中搜索网页、读原文、核对出处

[安装](#安装) · [操作指南](docs/GUIDE.md) · [配置参考](docs/CONFIGURATION.md) · [参与贡献](CONTRIBUTING.md) · [English](#english)

</div>

DSH-Reach 是 DeepSeek Harness 的搜索与抓取插件。它保留宿主的 `web_search` 和 `web_fetch`，背后接入多家来源。安装后，可以直接搜索网页、读取原文，并在结论后核对出处。

- 免密钥开始，自动路由只走确认可用的免密钥、免费额度、有 Key 即用或预付余额路径，没有额外付费兜底 → [免费边界与隐私](#免费边界与隐私)
- 搜索按问题逐步补来源，抓取先本机直连再云端抽取 → [模式](#模式)
- 云端抓取默认关闭，开启后拒绝私网、签名链接、登录墙 → [模式](#模式)
- 知乎、Tavily、Keenable、Crawl4AI、TinyFish 可填 Key 用账号额度，每家有不同的额度规则 → [免费边界与隐私](#免费边界与隐私)

## 安装

DSH-Reach 以 npm 包 `@qikairo7/dsh-reach` 发布。下面先介绍 npm 安装，从源码构建放在本节末尾，供开发者使用。

先确认版本条件。

<!-- gen:facts start -->

需要 DSH `>=0.2.2-rc.5 <0.4.0-0 || 0.3.0-rc.2 || 0.3.0-rc.3`、Node `^22.19.0 || >=24.0.0` 和 pnpm 11.28.5。
<!-- gen:facts end -->

### npm 安装

```bash
npm install -g @qikairo7/dsh-reach
dsh plugin --profile web add @qikairo7/dsh-reach
```

### 从源码构建

```bash
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
pnpm build
dsh plugin --profile web add .
```

`web` 是示例配置名。实际配置名不同时，换成你的配置名。重启 DSH 后在插件详情页的设置区确认插件已启用，云端抓取保持关闭。

## 试一句

在新会话里试试。

```text
请在 DeepSeek Harness 官方仓库中搜索插件安装文档。
找到相关页面后，读取原文并在结论后附上链接。
```

## 模式

- 搜索默认自动，按问题逐步补充来源。也可以改成逐家快速查找，或综合多家结果。
- 抓取默认快速。两种方式都先尝试本机直连，另一档优先抽取正文。
- 云端抓取默认关闭。开启后只接受公开 URL。私网地址、签名与凭据参数、登录墙和挑战页会被拒绝。

## 免费边界与隐私

- 默认免密钥使用。AnySearch、Firecrawl 和 Exa 走免密钥通道，但仍受每日免费额度或服务端限流约束。
- Tavily 填写 Key 后先核对官方 usage，确认免费额度才优先使用，条件不足回落免密钥通路。要使用账户额度，先在 Tavily 服务商后台关闭按量付费，再在设置页逐槽启用「已在服务商关闭按量付费」确认项，默认关闭。换 Key 或引用后确认自动撤销，重新验证后才能再次生效。确认项不等同实际账单。
- Keenable 填写 Key 后先核对官方 usage 与 billing，确认 UTC 当月免费额度充足才优先使用，条件不足回落公开路径。额度上限 100,000 单位，插件保守保留 1,000 单位安全余量，多槽共享同一额度池。插件不阻止其他工具或进程消耗同一账号额度。TinyFish 需要 Key，使用 `X-API-Key`，每日免费额度为搜索 12,000 次、抓取 1,000 个 URL，UTC 00:00 重置；存有 Key 时先查官方钱包余额，余额大于 0 才参与自动搜索与抓取，余额归零或查询失败时跳过。
- 知乎需要 Access Secret。全网与站内是两组独立的自然日额度，任一组不足就跳过。
- `Crawl4AI` 有 Key 即可用，自动搜索与抓取直接使用账号；余额归零时服务端拒绝后跳过，余额在服务商后台查看。自动路由没有付费兜底，额度用尽时失败或换下一个可用来源。
- 查询词和网址只在对应来源真实执行时离开本机。实际出网主机见[安全边界](docs/requirements/SAFETY.md)。

项目使用 [MIT 许可](LICENSE)。

---

<h3 id="english">Search the web, read sources, and verify citations in DeepSeek Harness</h3>

DSH-Reach is a search and fetch plugin for DeepSeek Harness. It keeps the host `web_search` and `web_fetch` and connects to multiple sources. After you install it, you can search the web directly, read the original text, and check the sources after your conclusions.

- You can start without keys. Automatic routing uses only keyless, free-quota, keyed, or prepaid-balance paths, and it has no extra paid fallback. See [Free tier and privacy](#free-tier-and-privacy).
- Search adds sources step by step for the question. Fetch tries a direct connection from the local machine first and then cloud extraction. See [Modes](#modes).
- Cloud fetch is off by default. When you turn it on, it rejects private networks, signed links, and login walls. See [Modes](#modes).
- You can add a Key for Zhihu, Tavily, Keenable, Crawl4AI, and TinyFish to use account quota. Each provider has different quota rules. See [Free tier and privacy](#free-tier-and-privacy).

## Installation

Install `@qikairo7/dsh-reach` from npm with the commands below. To build from source as a developer, use the steps at the end of this section.

Check the version requirements first. You need DSH `>=0.2.2-rc.5 <0.4.0-0 || 0.3.0-rc.2 || 0.3.0-rc.3`, Node `^22.19.0 || >=24.0.0`, and pnpm 11.28.5.

### Install with npm

```bash
npm install -g @qikairo7/dsh-reach
dsh plugin --profile web add @qikairo7/dsh-reach
```

### Build from source

```bash
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
pnpm build
dsh plugin --profile web add .
```

Use `web` as the example profile name. If your profile has a different name, replace `web` with that name. Restart DSH. In the plugin details page, open the settings section. Confirm that the plugin is enabled. Keep cloud fetch off.

## Try a prompt

Try this prompt in a new session.

```text
Search the official DeepSeek Harness repository for the plugin installation documentation.
After you find the relevant page, read the original text. Add the link after your conclusion.
```

## Modes

- Search uses automatic mode by default. It adds sources step by step for the question. You can also use a fast search for each provider or combine results from multiple providers.
- Fetch has two modes and uses fast mode by default. Both modes try a direct connection from the local machine first. The other mode prioritizes main text extraction.
- Cloud fetch is off by default. When you turn it on, it accepts only public URLs. It rejects private network addresses, signed and credential parameters, login walls, and challenge pages.

## Free tier and privacy

- DSH-Reach works without keys by default. AnySearch, Firecrawl, and Exa use keyless routes, but daily free quotas or server-side rate limits still apply.
- After you add a Tavily Key, DSH-Reach checks official usage first. It prefers the account quota only when it confirms free quota. If the conditions are not met, it falls back to keyless routes. To use account quota, you first turn off pay-as-you-go in the Tavily provider console. Then you enable the **Pay-as-you-go is off at the provider** confirmation item for each slot in the settings page. The item is off by default. DSH-Reach revokes the confirmation automatically after you change the Key or the credential reference. The confirmation item takes effect again only after you verify it again. The confirmation item is not the same as the actual bill.
- After you add a Keenable Key, DSH-Reach checks official usage and billing first. It prefers the account quota only when it confirms sufficient free quota for the current UTC month. If the conditions are not met, it falls back to public routes. The quota limit is 100,000 units. DSH-Reach reserves 1,000 units as a safety margin. Multiple slots share the same quota pool. DSH-Reach does not prevent other tools or processes from using quota from the same account. TinyFish requires a Key and uses `X-API-Key`; its Hobby daily free allowance covers 12,000 searches and 1,000 fetched URLs and resets at 00:00 UTC. When a key is set, DSH-Reach checks the official wallet balance first and uses TinyFish automatically only while the balance is positive; it skips TinyFish when the balance is zero or unavailable.
- Zhihu requires an Access Secret. Web and site search use two independent natural-day quotas. DSH-Reach skips Zhihu when either quota is insufficient.
- With a `Crawl4AI` key set, automatic search and fetch use the account directly. When the balance reaches zero, the server rejects the request and DSH-Reach skips to the next source. View the balance in the provider dashboard. Automatic routing has no paid fallback. When a quota is exhausted, automatic routing fails or switches to the next available source.
- Query terms and URLs leave the local machine only when the corresponding source actually runs the request. See [Safety boundaries](docs/requirements/SAFETY.md) for the actual outbound hosts.

This project uses the [MIT License](LICENSE).
