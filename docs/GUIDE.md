# 操作指南

本文按任务说明配置、排障和真实验收。安装与第一次搜索见[README](../README.md)，字段默认值见[配置参考](CONFIGURATION.md)。

## 按任务配置

默认配置适合无 Key 使用。搜索模式为 `auto`，抓取模式为 `fast`，云端抓取关闭。

需要中文社区结果时，保留 `intentRouting` 和中文查询顺序。知乎只有在配置 Access Secret 后才能加入自动路由。中文查询会同时检查全网和站内两组自然日额度，任一组不足就会跳过知乎。

需要降低调用数时选 `fast`。需要在一个固定上限内比较多个来源时选 `quality`。`auto` 会按查询逐步增加来源，并停在能凑够结果的位置。

只处理普通公开页面时保持云端抓取关闭。需要复杂页面正文抽取时再开启 `cloudFetchEnabled`。开启后，公开 URL 会发给路由实际选中的云端来源。云端抓取涉及的完整接收方和发送内容见[安全边界中的第三方主机表](requirements/SAFETY.md#第三方主机)。

需要让某个外部服务绕过应用 HTTP 代理时，在对应服务的高级设置里把网络模式设为 `direct`。系统 VPN、TUN 或系统代理仍可能接管流量。需要让某个服务使用 DSH 已配置的代理时选 `host`，并检查宿主代理规则与 `NO_PROXY`；命中 `NO_PROXY` 时仍会直连。默认保持 `auto`，让每个服务沿用原有路径。

例如希望 AnySearch（`api.anysearch.com`）和 Keenable（`api.keenable.ai`）应用直连，Firecrawl（`api.firecrawl.dev`）和 Exa（`mcp.exa.ai/mcp`）跟随宿主代理，可分别设为 `direct` 和 `host`。这是按服务手动选择，不会按域名后缀或查询语言自动判断，也不会在失败时切换出口重发。网页直连仍由 `fetchViaHostProxy` 控制。

`Crawl4AI` 和 TinyFish 在候选顺序中；`Crawl4AI` 有 Key 即可用，余额归零时服务端拒绝后跳过，余额在服务商后台查看；TinyFish 存有 Key 时先查官方余额，余额大于 0 才参与自动搜索与抓取，余额归零或查询失败时跳过。用户可在已保存的凭据槽上点查余额；`Crawl4AI` 设置页不提供查询，余额在服务商后台查看。AnySearch、Firecrawl 和 Exa 走免 Key 通道，但仍受每日免费额度或服务端限流约束。Tavily 存 Key 时先核对官方 usage，确认免费额度才优先用账号额度，条件不足回落免密钥通路。Keenable 存 Key 时先核对官方 usage 与 billing，月度免费额度确认充足才优先使用，条件不足回落公开路径。注册账号或填写 Key 不会触发付费兜底。

## 排障

搜索没有结果时先确认插件已启用、自动路由可用，并等待匿名来源限流恢复。来源额度用尽后不会切换到付费调用。

抓取只得到空结果时，检查 `cloudFetchEnabled`、目标站反爬和内容类型。云端抓取关闭时，公开页面仍可由 HTTP 直连读取。

云端抓取拒绝私网地址、带用户名或密码的网址、签名参数、凭据参数和片段。这个拒绝是安全边界。调试变量 `DSH_WEB_HTTP_ALLOW_PRIVATE` 只影响直连抓取，不要用它绕过云端授权。

知乎被跳过时检查 Access Secret，以及两组自然日额度是否都还有余量。知乎的额度读数可用不代表请求一定成功，服务商限流仍会让本次调用失败。

插件详情页的设置区的验证按钮会发出真实请求。Keenable 的额度只在用户点击对应槽的查额度时读取，不会发起搜索；`Crawl4AI` 的余额在服务商后台查看，设置页和自动路由都不查询；TinyFish 在自动路由使用前会先查官方余额，点查额度也只发余额请求。Keenable 读取账号余额，但该余额不能证明免费。页面出现挑战或登录内容时，插件停止抓取，不会切换另一家云端服务绕过。

实际出网主机和发送内容见[安全边界](requirements/SAFETY.md)。

## 真实验收

先运行确定性检查：

```bash
pnpm check
pnpm e2e
```

运行时改动还需要隔离实例。确认当前环境可以使用 DSH 和所需测试凭据后运行：

```bash
pnpm exec tsx scripts/verify-live.ts --live --claim first-run
```

从输出读取会话文件，再检查插件详情页的设置区：

```bash
pnpm e2e:ui <会话文件>
```

在隔离实例里分别使用 `web_search` 和 `web_fetch`，观察公开结果、错误码和工作树版本。验收结束按脚本输出清理：

```bash
pnpm exec tsx scripts/verify-live.ts --teardown <会话文件>
```

记录实际命令、退出码、观察结果和未运行项。回放通过只能作为补充证据。没有 DSH、凭据或可观察结果时标为未完成，不要写成通过。
