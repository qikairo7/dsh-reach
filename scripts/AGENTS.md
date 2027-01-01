# 脚本与 CI 规则

什么时候读本文：修改 `scripts/`、`config/`、`.github/workflows/` 下的检查器、测试入口或 CI 工作流前阅读本文。

## 契约与检查

- 确定性规则的唯一来源是 `config/rule-manifest.ts`。`node scripts/check-rules.ts --write` 只生成 `docs/rule-manifest.json`，`pnpm check:rules` 检查生成物无漂移、每条规则指向的执行器与锚点存在，并确认 lint 规则在 `.oxlintrc.json` 中启用为 `error`。
- `AGENTS.md` 是人工维护的路由图，由 `scripts/rule-docs.ts` 检查行数与位置。规则生成器只写 `docs/rule-manifest.json`。
- `.oxlintrc.json` 通过 `jsPlugins` 加载 `config/oxlint-contracts.mjs`，由 `pnpm lint` 执行测试边界与服务端运行边界契约。脚本行为从子进程 CLI 核对退出码和公开输出。
- 本地先做具体场景验证。`scripts/e2e-run.ts` 默认放行指定测试文件、`--grep` 或 `--tag` 的定向测试，对未筛选的本地全量运行返回退出码 78。完整逻辑与桌面套件由发版前 `publish.yml` 触发 `e2e-agent.yml` 的 `full=true`，并由 `scripts/release/prerequisites.ts` 核对 `Full E2E verified` 步骤。
- 新增或改名工作流时同步 `scripts/check-standards.ts` 的 `ALLOWED_WORKFLOWS`。修改规则执行器时同步锚点与清单。

## 生成物维护

- `docs/engineering.md` 的“当前门槛”由 `scripts/engineering-reference.ts` 根据 `scripts/check-standards.ts` 的 `MAX_FILE_LINES` 生成，修改源头后运行 `pnpm docs:generate`。
- 配置参考、README、依赖参考与工程参考的生成内容从各自源头更新，保持生成区与来源一致。
