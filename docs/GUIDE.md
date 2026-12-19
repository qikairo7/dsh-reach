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

先执行离线预检，再通过验收运行器启动真实命令：

```bash
pnpm acceptance:preflight
pnpm run acceptance:run --ledger <仓库外账本目录> --claim first-run --timeout-ms 300000 -- node --import tsx scripts/verify-live.ts --live --claim first-run
```

使用 `pnpm acceptance:run` 短写法时，pnpm 11 会吞掉一个 `--`，需要在命令前写 `-- --` 才能把可执行文件交给运行器。

预检依次运行类型工具检查、验收相关文件的 `oxlint --deny-warnings` 和验收运行器契约，不访问网络。账本目录必须位于仓库外，每个主张保存为 `<claim>.json`，记录尝试编号、PID、可选子进程启动身份 `pidStartedAt`、起止时间、退出码、`timedOut`、状态和日志 basename；账本不保存命令参数、环境变量、登录地址或凭据。日志只对子命令输出做既有模式替换，任意环境变量值、参数值或未命中模式的凭据仍可能写入日志；运行器不保证日志完整脱敏，也不调整账本目录权限，日志和目录都应按敏感文件自行限制访问并保管，不要提交或转发。同一主张最多尝试 3 次，第 4 次启动直接以退出码 2 停止，不再执行子命令。预检失败也不消耗尝试次数。运行器用原子 owner 锁保证同一主张只有一个候选执行，owner 取得后不再按候选时间戳二次否决。回收陈旧 reclaim marker 或 owner 时，先重新读取并核对 token，再把目标原子改名到唯一隔离文件，确认移走内容仍是预期旧 token 后才删除；活动或未知内容不按路径删除。存在仍存活的 `running` 记录时拒绝并发：新记录仅在 PID 启动身份一致时视为存活，PID 不存在或身份不符（PID 复用）时转为 `interrupted`；旧记录缺少 `pidStartedAt` 且 PID 存活时保守阻断，身份查询异常也阻断。孤儿日志会在下次启动时记为 `interrupted` 并计入上限。超时仅在直接子进程存活且启动身份一致时终止进程树并记录 `timedOut`；直接子进程已退出、身份不符、身份核实失败或清理工具失败时，运行器不宣称后代已清理，会落为失败并保留 `清理未确认` 诊断，随后用 `verify-live --teardown` 收尾。后代继承 stdout/stderr 时等待有界，运行器不会因此永久挂起。实例清理仍使用 `verify-live --teardown`。

从输出读取会话文件，再检查插件详情页的设置区：

```bash
pnpm e2e:ui <会话文件>
```

在隔离实例里分别使用 `web_search` 和 `web_fetch`，观察公开结果、错误码和工作树版本。验收结束按脚本输出清理：

```bash
pnpm exec tsx scripts/verify-live.ts --teardown <会话文件>
```

记录实际命令、退出码、观察结果和未运行项。回放通过只能作为补充证据。没有 DSH、凭据或可观察结果时标为未完成，不要写成通过。
