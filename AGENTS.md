# DSH-Reach

- 代码是「现在怎么实现」的事实源（`src/`）。「必须遵守什么」由 `.ael/`（AEL/KCL）与可执行检查表达：改动前先跑 `ael contract <文件>`，改动后跑 `ael check --allow-spec-edit`；规格确实要改时先审阅 `ael pin` 的 diff 再更新 pin，不得为了让检查变绿而放宽约束。
- 代码、脚本、配置、YAML 0 注释（`node scripts/check-no-comments.ts`）。仓库内不放长篇文档、ADR 目录或镜像配置表，历史与背景放 GitHub Wiki 或 git history。
- 验证一选到底走 E2E（`e2e` 包）：只断言公开入口的外部可观察行为与安全不变量，不做绑定内部私有实现的单元测试，也不写 YAML/配置镜像断言。`logic` target 跑无头逻辑与安全契约，`desktop` target 跑隔离 DSH 宿主与真实设置页/工具链。
- 局部验证：`pnpm check`（类型 + 白名单/架构边界 + 产物体积 + oxlint + prettier + 0 注释）与 `node scripts/e2e-run.ts --target logic`。完整验证：`pnpm e2e`。
- 三道护栏：工程标准与 AEL 约束、E2E 覆盖率棘轮（`config/coverage.ts` 阈值只升不降，禁止内联 ignore 注释）、E2E 行为验收。`smoke` 标签测试永不裁剪；Jev `decisionFilter` 只在 PR `--changed-since` 时筛选非 smoke 用例。
- 红绿证伪：任何怀疑必须写成在未修改代码上失败的最小测试或复现，修复后转绿并留作回归测试；不可复现不留言，不做多 agent 对抗互评。
- 绿区 PR（不碰红线）由 `green-zone` 工作流在确定性门禁全绿后自动 squash 合并。红线包括计费/额度、凭据/keyring/出网安全（`src/http.ts`、`src/host.ts`、`src/cloudPolicy.ts`、`src/credentials.ts` 等）、`src/index.ts`、`src/settings.ts`、`src/providers/**`、`.ael/**`、`.github/**`、`config/**`、`package.json`、`pnpm-lock.yaml`、门禁脚本与发布脚本、`AGENTS.md`。红线 PR 与正式发布（`publish=true`）必须人工审查批准；不强推、不改写历史、不泄露凭据。
