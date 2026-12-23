---
name: dsh-reach-agent-experience
description: "调整模型可见的 web_search 或 web_fetch 工具契约、参数、错误可恢复性、结果信息密度或下一步验证时使用。仅润色、压缩、审校工具描述或错误提示且不改语义时用 dsh-reach-prose；普通人类 UI、文档与内部重构不触发。"
---

# DSH-Reach Agent 体验

只处理模型可见的 `web_search` 与 `web_fetch` 工具体验。普通人类 UI、文档和内部重构不归本 Skill。

## 检查对象

- 工具契约与参数是否自解释、可组合，必填项、默认行为和适用范围是否清楚。
- 错误是否说明原因、影响和可恢复动作，避免只有内部错误码、笼统失败或诱导模型盲目重试。
- 结果是否保留足够来源、标题、摘要、正文与链接供下一步判断，同时控制重复噪声和信息密度。
- 模型能否从结果或错误中决定下一步：修正参数、缩小范围、继续读取、换来源或停止，而不是无效重试或无意义追问。

## 验证

- 从真实宿主公开入口验收。在 `tests/*.e2e.ts` 增加模型可见工具验收（如 `tests/model-contract.e2e.ts`），用 `agent.act` 驱动会话，`screen` 断言只暴露 `web_search` 和 `web_fetch`，并核对结果结构、可恢复错误、停止条件及私网拒绝不诱导重试；`pnpm e2e` 在隔离宿主运行。
- 用 chrome-devtools MCP 采集 a11y、网络、脚本和截图。区分 `pnpm e2e`（agent 验收）、`pnpm e2e:replay`（旧严格离线回放）和 `pnpm e2e:live --with-env`（真实供应商实测）；缺少真实结果时标为未验证。
