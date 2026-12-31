# 公开工具测试夹具

什么时候读本文：维护公开工具集成测试 `tests/support/plugin-tool-runtime.ts` 使用的本地网络样本与运行时夹具时阅读。

本目录的 `runtime.ts`、`network.ts` 和 `types.ts` 为公开工具集成测试提供隔离的 Cordis 上下文与本地 HTTP 协议响应样本，不模拟浏览器操作，也不调用外部付费模型。

模型侧联网工具评测由 `.github/workflows/eval-llm.yml` 调用 `scripts/eval-llm.ts` 自动执行；浏览器和真实宿主界面验收使用 `scripts/e2e-run.ts`。
