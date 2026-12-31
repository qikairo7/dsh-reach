# 贡献指南

什么时候读本文：在本仓库搭建环境、运行检查、提交 PR 或发布前阅读本文。

## 环境要求

- 使用 `.node-version` 指定的 Node.js 版本和 `packageManager` 字段声明的 pnpm。
- 运行 `pnpm install --frozen-lockfile` 安装依赖。仓库默认不安装 Git 本地提交钩子，如需手动安装可执行 `pnpm hooks:install`。

## 本地开发命令

- `pnpm build`：构建服务端与客户端产物并检查产物预算。
- `pnpm lint`：运行 oxlint（含 `config/oxlint-contracts.mjs` 契约插件）与自定义静态规范。
- `pnpm exec tsc --noEmit -p tsconfig.server.json` 与 `-p tsconfig.client.json`：类型检查。
- `pnpm docs:generate`：从 `src/settings.ts`、README 和发布说明生成文档。

本机不整包运行全量 E2E。如需在本机复现某个具体场景，可指定单个测试文件运行（例如 `node scripts/e2e-run.ts --target logic --workers 1 tests/web-search-integration.e2e.ts`）；不传测试文件参数的全量运行会被 `scripts/e2e-run.ts` 拒绝（退出码 78）。

## 测试哲学与集成验证

- 不写单元测试，不追求覆盖率百分比指标；测试聚焦用户可观察的行为：公开工具集成（`web_search`、`web_fetch`）、安全隔离边界、真实浏览器中的设置页与工具调用流程。
- 测试只通过公开入口（挂载插件后调用公开工具，或浏览器 UI）验证，不 import 内部模块；脚本行为通过子进程 CLI 验证退出码与公开输出。
- 需要针对性验证测试是否能抓出真实回归时，可选运行 `pnpm prove-fix`，但不作为任何合并的强制前置条件。

## 宿主兼容性

宿主版本范围与 peerDependencies 由 `config/compatibility.ts`、`scripts/check-compatibility.ts` 与 `docs/compatibility.md` 统一维护；调整版本区间前先核对声明与兼容矩阵工作流，运行 `node scripts/check-compatibility.ts` 验证。

## PR 与自动合并

- 提交标题使用中文、保持聚焦，不加 AI 署名。
- 每个 PR 开启 GitHub 原生自动合并：必过检查（`check`、`agent-e2e`、`integration-behavior`、`qa-security`）全绿后自动 squash 合入 `main` 并删除分支，无需维护者口头批准。
- 全量 E2E 只在发版前由 `publish.yml` 自动触发远端 `e2e-agent.yml`（`full=true`）并核验 `Full E2E verified` 步骤通过后继续发布；发版前同时触发非确定性的 `release-explore.yml`（LLM 模拟 QA 探索真实宿主行为），产出报告供发版前清理问题，探索报告本身不单独卡死发布。
