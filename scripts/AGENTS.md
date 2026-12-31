# 脚本与 CI 规则

什么时候读本文：修改 `scripts/`、`config/`、`.github/workflows/` 下的检查器、测试入口或 CI 工作流前阅读本文。

## 契约规则与硬闸

- 确定性规则的唯一来源是 `config/rule-manifest.ts`；修改规则后运行 `node scripts/check-rules.ts --write` 同步 `AGENTS.md` 清单区块与 `docs/rule-manifest.json`，CI 由 `check-rules.ts` 校验锚点一致性。
- 契约规则由 `.oxlintrc.json` 的 `jsPlugins`（`config/oxlint-contracts.mjs`）在 `pnpm lint` 中强制执行；禁止在测试里 import `scripts/` 内部模块或用 `node:test` 等单元测试框架，脚本验证用子进程 CLI 核对退出码与公开输出。
- 本机只在明确传入具体测试文件时运行局部测试；无测试文件参数的 `e2e-run` 全量跑在 `scripts/e2e-run.ts` 内联硬闸中拒绝（退出码 78）。全量 E2E 只在发版前由 `publish.yml` 在远端触发并核验 `Full E2E verified` 步骤。
- 修改 `e2e-run.ts` 或新增 CI 工作流时，必须同步 `check-standards.ts` 的 `ALLOWED_WORKFLOWS` 白名单和 `rule-manifest` 相关锚点。
