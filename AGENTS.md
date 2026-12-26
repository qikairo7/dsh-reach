# DSH-Reach

DeepSeek Harness 插件。用户通过 `web_search` 和 `web_fetch` 使用多来源搜索与抓取。新增来源时优先在现有工具内解决，避免让用户感知供应商差异。

- 首次贡献先看 [CONTRIBUTING.md](./CONTRIBUTING.md)。行为以 [src](./src) 为准，修改前用 `ael contract <文件>` 查组件边界和绑定验证器。
- 变更行为时，从公开入口验证用户能观察到的结果。对隐私和出网限制，同时检查哪些请求根本不该发生。
- 用 `node scripts/e2e-run.ts --target logic --no-coverage-gate <测试文件>` 验证局部逻辑。提交前跑 `pnpm check`，宿主交互或完整验收跑 `pnpm e2e`。
- 提 PR 前按 [风险规则](./scripts/green-zone.ts) 判断是否需要人工审查。推送、合并、改写历史或正式发布前，先取得维护者当次明确授权。
