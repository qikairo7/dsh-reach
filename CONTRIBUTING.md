# 贡献指南

什么时候读本文：在本仓库搭建环境、运行检查、提交 PR 或准备发布前阅读本文。

## 环境要求

- 使用 `.node-version` 指定的 Node.js 版本和 `package.json` 的 `packageManager` 字段声明的 pnpm。
- 运行 `pnpm install --frozen-lockfile` 安装依赖。仓库默认不自动安装 Git 本地提交钩子，需要提前反馈时可运行 `pnpm hooks:install`。提交钩子只是本地辅助，质量结论仍以实际运行的检查脚本和远端 CI 结果为准。

## 本地开发命令

- `pnpm quick`：快速运行类型检查、静态规范和 lint。
- `pnpm check`：综合运行类型、静态规范、lint、文档、格式、零注释、AEL 契约、TLA 模型、构建与包检查，不包含 E2E 行为测试。
- `pnpm build`：构建服务端与客户端产物，检查入口、源码与产物对应关系及体积预算。
- `pnpm check:types`：分别检查服务端与客户端 TypeScript 配置。
- `pnpm lint`：运行 oxlint，包括 `config/oxlint-contracts.mjs` 契约插件。
- `pnpm check:standards`：运行自定义静态规范、E2E 收集规则、宿主兼容声明、拓扑、规则清单与 knip 依赖及文件检查。
- `pnpm format:check` 与 `pnpm check:comments`：检查格式与生成规范中的零注释约定。
- `pnpm docs:generate`：从设置定义、README 源数据、依赖和工程门槛来源更新对应生成文档。
- `node scripts/check-rules.ts --write` 只更新 `docs/rule-manifest.json`，`pnpm check:rules` 校验清单、执行器锚点与 oxlint 启用状态。

## 局部行为验证

本机优先从公开工具、宿主或浏览器验证具体改动。逻辑集成从 `logic` 目标运行，桌面设置与批注流程从 `desktop` 目标运行。下面两个命令分别覆盖搜索公开接口与真实设置页保存流程。

- `pnpm e2e --target logic --workers 1 tests/web-search-integration.e2e.ts`
- `pnpm e2e --target desktop --workers 1 tests/settings-main-flow.e2e.ts`

桌面流程需要可用的 DSH 宿主（在 `PATH` 中提供 `dsh`，或通过 `DSH_BIN` 指定入口）及 Chromium，可在仓库环境运行 `pnpm exec e2e-web install chromium` 安装浏览器。逻辑套件现有的详细入口见根目录 [开发地图](./AGENTS.md)，覆盖抓取、安全边界、会话缓存、来源批注和发布契约。

`scripts/e2e-run.ts` 默认只放行指定测试文件或 `--grep`、`--tag` 等定向筛选。未指定筛选的本地全量运行返回退出码 78，完整逻辑与桌面套件由发版前 `publish.yml` 触发 `e2e-agent.yml` 的 `full=true` 并在真实隔离宿主中执行。

## 测试原则

- 不设覆盖率百分比硬门槛，也不写单元测试。测试聚焦用户可观察行为：`web_search`、`web_fetch` 的公开协议与降级结果、凭据和私网隔离、真实浏览器中的设置与批注流程。
- 测试通过公开入口验证，从挂载的插件、宿主工具或浏览器交互进入。脚本行为通过子进程 CLI 核对退出码与公开输出。
- 需要确认某项关键测试能抓住具体回归时，可运行 `pnpm prove-fix` 做针对性反向验证，不作为合并的固定前置条件。

## 修改与提交

- 修改前核对工作树、暂存区、未跟踪文件及并行写入，不覆盖其他任务的改动。
- 禁止无限定 `git stash`；按文件或 hunk 逐项暂存，不把无关改动整仓暂存。
- 提交前审阅完整 `git diff`、`git diff --cached`、未跟踪文件与生成物；修改生成源后重新生成并重跑受影响检查，本地提交钩子只验证暂存快照。
- 保护共享历史，不改写已推送提交；只读审查或无变更任务不写工作树，也不创建空提交。

## 宿主兼容性

宿主版本范围与 `peerDependencies` 由 `config/compatibility.ts`、`scripts/check-compatibility.ts` 与 `docs/compatibility.md` 统一维护。调整版本区间前先核对声明与兼容矩阵工作流，再用 `node scripts/check-compatibility.ts` 验证声明和文档一致，`node scripts/check-compatibility.ts --matrix` 可查看 CI 目标版本。

## PR 与发布

- `.github/workflows/auto-merge.yml` 不启用自动合并、不执行合并，也不修改 PR 状态。`pull_request` 事件只运行只读的 `pr-feedback`，检出 PR base SHA 并校验正文，输出仅供反馈，不能授予合并资格或触发写入；PR 可编辑的工作流定义不能代替可信评估。只有受监视工作流完成后的可信 `workflow_run` 才运行 `merge-readiness`，检出 `main` 并只读核对实时 PR 元数据、可信基准与精确 HEAD 的仓库检查作业 `check`、`agent-e2e`、`host-compatibility`、`qa-security`；若 PR 仍带 pending 原生自动合并请求，评估结果保持阻断。`pr-review.yml` 的 `pull_request` 反馈同样只读；实际必过项、分支保护、独立审查与人工确认以可信基准和 GitHub 当前状态为准，PR 自述不构成授权。
- 发布前，`publish.yml` 先核对目标提交与 `main` 的完整 E2E 成功记录与 `Full E2E verified` 步骤，缺少时触发远端 `e2e-agent.yml` 的 `full=true` 并等待成功，再继续发布流程。
- 发布同时尝试触发 `release-explore.yml`，由模型在隔离宿主中探索设置页与工具流程并产出报告。探索为非阻断参考，失败不单独中止发布。
- 工程门槛、各工作流职责与辅助审查产物见 [工程维护](./docs/engineering.md)。
