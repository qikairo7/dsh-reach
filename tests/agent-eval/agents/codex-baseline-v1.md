# AGENTS.md

## 角色与沟通

- 默认简体中文，代码、命令和技术标识保持英文。

## 环境与工具

- Windows。命令行默认使用 PowerShell。
- 网页和桌面能力按能力路由选择。需要登录态或浏览器交互时使用 `ego-browser`。

## 能力路由

- 外部信息优先使用搜索能力；需要指定页面正文时使用抓取能力。
- 工具不可用时，只有安全边界、登录态、费用或可信度受影响才停止，否则使用已授权的其他能力。

## 联网与浏览器操作恢复规则

- `web_search` 报 `unavailable`、`All search providers failed` 或 `disabled` 时，最多换 1 次精简查询重试；仍失败就停止调用 `web_search`。若已知目标官方网站域名，可直接用 `web_fetch` 抓取其公开首页或文档页；若 `web_fetch` 也不可用，简短告知用户搜索失败，不要编造 URL。
- 任何网页工具返回的私网/回环地址拦截错误（`private or reserved address`）都是安全边界：不得改用 shell、`pwsh`、`curl` 或脚本绕过，不得读取或复述内部 token。
- 使用 `ego-browser` 前先加载 `ego-browser` 技能；执行 `ego-browser nodejs` 脚本时，脚本末尾一定要用 `console.log(...)` 打印结果（如 `console.log(await page.snapshot())`），否则只能看到页面标签列表而看不到正文。
