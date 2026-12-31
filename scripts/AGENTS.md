# 脚本与 CI 规则

什么时候读本文：修改 `scripts/`、`config/`、`.githooks/`、`e2e.config.ts` 或 `.github/workflows/` 中的检查器、测试编排、打包发布和审查脚本前阅读本文。

## 检查器与输出契约

- 检查器报错必须包含规则编号或名称、相对文件路径与行号、违规原因和可直接执行的修法或修改方式；禁止只报“检查失败”。
- 面向屏幕的聚合入口保持单行摘要（通过项/失败项、耗时、首个修法提示和详情日志路径），子进程原始输出捕获后脱敏写入本次运行专属目录并限制大小；不得把数百个测试坐标拼进单行 JSON 打到 stdout。
- 脚本源码和 workflow YAML 保持零注释；给人看的报错写清事实和修法，代码标识符、字段名与规则 ID 用稳定英文。
- 外部输入（路径、SHA、环境变量 JSON、Git 输出）在使用前校验格式；删除目录、清理进程或操作 worktree 必须核对所有权回执或路径归属，只处理本次创建的资源。

## 测试与证据边界

- 测试只能用 `tests/**/*.e2e.ts` 并走项目 `e2e` 入口；禁止单元测试及 `node:test`、vitest 等单测框架，禁止在测试代码中运行时 `import` `scripts/` 内部模块——用子进程调用 CLI 验证真实退出码、stdout/stderr 和落盘文件。本机运行测试与 E2E 由 `scripts/local-e2e-gate.ts` 硬闸拦截（非 GitHub Actions 且未设 `DSH_LOCAL_E2E=1` 时退出码 78），修改 `e2e-run.ts`、`e2e-product.ts`、`test-selection.ts` 或 `prove-fix.ts` 时必须保留该硬闸调用；全量 E2E 只在发版前由远端 CI 执行。
- 修改验证入口、运行证据绑定或 CI 步骤时，同步维护 `scripts/verification.ts` 的证据声明与审计规则、`package.json` 脚本以及引用它们的测试，保证本地 `pnpm check` 与 CI 口径一致。
- 所有生成文件的修改必须改源头后运行 `pnpm docs:generate`；pre-commit 与 CI 校验生成内容无漂移，不手改生成段落。
- 工作流文件必须命中 `scripts/check-standards.ts` 的 `ALLOWED_WORKFLOWS`；工作流变更必须对照可信基准核验，不得由 PR 自证放宽合并条件。
