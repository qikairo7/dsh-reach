# 关键流程

代码是行为事实源。本页只提供导航，字段默认值以[配置参考](CONFIGURATION.md)和 `src/settings.ts` 为准。

## 搜索

`web_search` 进入 `src/index.ts`，由 `src/providers/router.ts` 协调 provider。`src/routingPolicy.ts` 决定快速、自动和质量模式的候选、首选与补源，`src/freeBudget.ts` 和 `src/quota.ts` 处理预算、额度与冷却。

用户可观察结果是带来源的结果、明确的截断状态和失败原因。快速模式的首选只在该模式生效，设置 0 到 5 决定最多再尝试多少家。账户已配置时按对应服务规则调用，未配置时不静默转入付费。

## 抓取

`web_fetch` 先检查服务和单项能力，再由 `src/cloudPolicy.ts` 检查目标与结果地址。`src/providers/http.ts` 负责直连，`src/providers/router.ts` 按模式处理动态空壳、正文提取和服务后备。

私网、敏感地址、普通查询、片段和访问限制不能借云端绕过。直连已经确认目标是位图时停止正文回退，PDF 和动态页面保留已启用的后备能力。正文与代码由 `src/clean.ts` 清洗。

## 设置与凭据

`src/client/page.ts` 渲染桌面设置页，`src/client/draft.ts` 管理草稿、保存冲突和凭据计划，`src/settings.ts` 定义字段与默认值。凭据通过宿主提供的 reference 读写，页面只展示配置状态。

保存后刷新必须读回同一值。关闭第二项服务能力时，第一项状态保持不变。旧云端总开关不再作为独立授权使用，每家服务和能力分别生效。

## 验证

`tests/*.e2e.ts` 表达代理驱动的桌面用户目标。`e2e/contracts/` 保存确定性不变量，`e2e/oracles/` 保存独立预期，`e2e/replay.ts` 保存严格离线回放。`scripts/e2e-run.ts` 和 `scripts/e2e-mcp.ts` 负责隔离宿主生命周期。

真实模型录制、无模型严格回放和真实供应商验收是三种不同证据。没有运行的项目标为未验证，不能用另一种证据冒充。

## 发布

`scripts/publish-release.ts` 计算发布计划，`.github/workflows/publish.yml` 只允许从精确 `main` 提交手动发布。`scripts/verify-published.ts` 核对 tag、Release、npm 和包字节。发布与普通 PR 合入分别授权。
