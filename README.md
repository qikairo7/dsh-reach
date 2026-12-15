<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-light.png">
  <img src="assets/wordmark.png" alt="DSH-Reach" width="300">
</picture>

### 在 DeepSeek Harness 中搜索网页、读原文、核对出处

[安装](#安装) · [操作指南](docs/GUIDE.md) · [配置参考](docs/CONFIGURATION.md) · [参与贡献](CONTRIBUTING.md)

</div>

DSH-Reach 是 DeepSeek Harness 的搜索与抓取插件。它保留宿主的 `web_search` 和 `web_fetch`，背后接入多家来源。安装后，可以直接搜索网页、读取原文，并在结论后核对出处。

- 免密钥开始，自动路由只走确认免费的路径，没有付费兜底 → [免费边界与隐私](#免费边界与隐私)
- 搜索按问题逐步补来源，抓取先本机直连再云端抽取 → [模式](#模式)
- 云端抓取默认关闭，开启后拒绝私网、签名链接、登录墙 → [模式](#模式)
- 知乎、Tavily、Keenable 可填 Key 用账号额度，每家有不同的免费确认规则 → [免费边界与隐私](#免费边界与隐私)

## 安装

DSH-Reach 以 npm 包 `@qikairo7/dsh-reach` 发布。下面先介绍 npm 安装，从源码构建放在本节末尾，供开发者使用。

先确认版本条件。

<!-- gen:facts start -->

需要 DSH `>=0.2.2-rc.5 <0.4.0-0 || 0.3.0-rc.2`、Node `^22.19.0 || >=24.0.0` 和 pnpm 11.28.5。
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
- Keenable 填写 Key 后先核对官方 usage 与 billing，确认 UTC 当月免费额度充足才优先使用，条件不足回落公开路径。额度上限 100,000 单位，插件保守保留 1,000 单位安全余量，多槽共享同一额度池。插件不阻止其他工具或进程消耗同一账号额度。
- 知乎需要 Access Secret。全网与站内是两组独立的自然日额度，任一组不足就跳过。
- `Crawl4AI` 被免费预算拦截，不发送请求。自动路由没有付费兜底，额度用尽时失败或换下一个免费来源。
- 查询词和网址只在对应来源真实执行时离开本机。实际出网主机见[安全边界](docs/requirements/SAFETY.md)。

项目使用 [MIT 许可](LICENSE)。
