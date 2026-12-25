# 参与贡献

感谢为 DSH-Reach 贡献问题反馈、功能建议和代码。本文说明反馈渠道、开发环境、工程规则与合并发布边界。使用者安装与配置说明见 [`README.md`](./README.md)（英文见 [`README.en.md`](./README.en.md)），编码代理工作约定见 [`AGENTS.md`](./AGENTS.md)。

## 反馈问题与安全漏洞报告

### 普通问题与建议

普通缺陷、功能请求或使用咨询通过 [GitHub Issues](https://github.com/qikairo7/dsh-reach/issues) 提交。仓库在 [`.github/ISSUE_TEMPLATE`](./.github/ISSUE_TEMPLATE) 提供了 3 个问题报告与咨询模板，请按类型选择：

- `bug_report.yml`（问题报告）：需填写 DSH 版本、插件版本、操作系统、复现步骤与预期行为。
- `feature_request.yml`（功能请求）：说明想解决的问题、期望方案与替代方案。
- `question.yml`（问题咨询）：选择咨询类别并写明背景信息。

提交前注意：

- 空白 Issue 已关闭（`config.yml` 中 `blank_issues_enabled: false`），请使用现有模板。
- 日志、截图或配置中不要包含真实 Key、Cookie、会话文件或个人隐私路径，粘贴前先脱敏。
- 行为细节请先在 [GitHub Wiki](https://github.com/qikairo7/dsh-reach/wiki) 对照 `Usage` 与 `Configuration`；若 Wiki 与源码不一致，以 [`src/`](./src) 实现为准并在 Issue 中说明差异。

### 安全漏洞私密报告

安全漏洞细节、绕过复现或凭据泄漏线索一律走私密渠道，不要发公开 Issue，也不要在公开评论或提交里贴复现样本。

1. 阅读 [`.github/SECURITY.md`](./.github/SECURITY.md) 确认报告范围与要求。
2. 通过 GitHub Security Advisories 私密入口 [Report a vulnerability](https://github.com/qikairo7/dsh-reach/security/advisories/new) 提交报告。
3. 报告内容写清受影响版本（`package.json` 的 `version`）、DSH 版本、复现步骤、实际输出与影响面。只附最小复现片段，不放真实 Key、会话记录或账号信息。
4. 如果私密入口不可用，不要改发公开 Issue，等私密渠道恢复后再报。项目不对外承诺响应时间。

## 开发环境

版本要求以 [`package.json`](./package.json) 为准：

- Node.js：`engines.node`（当前 `^22.19.0 || >=24.0.0`）。
- pnpm：`packageManager` 字段指定版本（当前 `11.28.5`），建议通过 Corepack 或 `pnpm/action-setup` 使用对应版本。

克隆并安装依赖：

```bash
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
```

本地运行 `desktop` target 或完整 `pnpm e2e` 还需要可用的 Chromium（CI 使用 `pnpm exec e2e-web install chromium --with-deps` 安装）以及 `package.json` `devDependencies` 中对应版本的 `@deepseek-ai/dsh-web`。CI 通过缓存恢复该精确版本的 `dsh` 并核对 `dsh --version`，缓存未命中时自动安装。

## 仓库工程规则

### 代码与约束事实源

- 代码即事实源：实现行为以 [`src/`](./src) 为唯一事实源。设置字段、默认值与来源能力分别看 `src/settings.ts`、`src/catalog.ts` 与 `src/providers/`。
- AEL 约束：「必须遵守什么」由 [`.ael/`](./.ael)（AEL KCL）与可执行检查声明。改动任何文件前先跑 `ael contract <文件>`，了解所属组件、invariant 与绑定验证器；改完后跑 `ael check --allow-spec-edit`，要求 0 errors。CI 的 `check` 工作流还会运行 `ael vet`。
- Pin 变更规则：规格、锚点签名或验证器绑定确实需要变化时，先审阅 `ael pin` 的 diff 再更新 [`.ael/ael.pins`](./.ael/ael.pins)。pin 更新是为了记录已审阅的契约演进，不用来放宽现有 invariant 或绕过失败检查。

### 零注释与白名单

- 代码、脚本、配置、YAML 严格 0 注释。运行 `pnpm check:comments`（即 `node scripts/check-no-comments.ts`）必须 exit 0。源码、脚本与配置不写行注释、块注释、`eslint-disable` 或 YAML 注释，测试文件同样不写注释。
- 仓库文件受 `scripts/check-standards.ts` 白名单约束。仓库内不建 `docs/` 目录，不放长篇散文规格、ADR 目录或配置镜像表。
- 文档分工：长篇使用说明、配置参考、安全清单与架构取舍放 [GitHub Wiki](https://github.com/qikairo7/dsh-reach/wiki)，发布版本历史放 `CHANGELOG.md`，详细提交记录放 git history。仓库内维护短入口与贡献文档（`README.md`、`README.en.md`、`CHANGELOG.md`、`CONTRIBUTING.md`、`AGENTS.md`）以及法律、第三方声明等必需文件。
- 文档链接与一致性守卫：文档内相对链接与图片必须真实存在（`tests/docs-links.e2e.ts` 会检查）。`pnpm check:readme` 对照 `package.json`、`src/catalog.ts` 和 `src/settings.ts` 检查双语 README 的 npm 徽章、安装命令、Node.js 要求、来源清单、Key 槽位与横幅；`check` 工作流运行该门禁。README 通过 npm 徽章显示已发布版本，不重复声明仓库开发版本。

### 验证方式：E2E 一选到底

所有行为验证都通过 `e2e` 包写在 `tests/**/*.e2e.ts` 中：

- 只断言公开入口的外部可观察行为与安全不变量（例如 `web_search`、`web_fetch` 的工具契约、HTTP 出网行为、宿主插件注册、设置页交互结果）。
- 预期要独立推导，可以配合已知正确样本与属性约束。不写绑定内部私有函数拆法的白盒单测，也不写把 YAML 或配置表抄一遍再比对的镜像断言。
- `logic` target：在 Node 无头环境运行逻辑与安全契约测试（局部子集不触发全量覆盖率门槛，需加 `--no-coverage-gate`）：

  ```bash
  node scripts/e2e-run.ts --target logic --no-coverage-gate
  ```

- `desktop` target：在隔离 DSH 宿主与真实浏览器中运行设置页旅程与工具链路：

  ```bash
  node scripts/e2e-run.ts --target desktop --no-coverage-gate
  ```

  桌面测试默认把选中的用例分到最多 3 个互相隔离的 DSH 宿主并行执行，logic 用例单独并行执行后合并报告与覆盖率；可用 `--workers N` 指定并行宿主数（`--workers 1` 退回单宿主串行）。运行 `pnpm e2e` 时保持默认全量与覆盖率门槛开启。

- 完整验证（含覆盖率门槛）：

  ```bash
  pnpm e2e
  ```

- 本地提交前的最低要求：先跑 `pnpm check`（类型、白名单与架构边界、测试类型、构建与体积预算、oxlint、prettier、0 注释）。逻辑或行为有改动时同时跑对应的 logic E2E；界面或宿主链路改动跑 `pnpm e2e`。只想单独跑某个文件时可追加文件路径和 `--reporter list`，但正式放行以带覆盖率门槛的完整检查为准。
- 格式化与中文文案：修改 Markdown 后跑 `pnpm format:check`（或 `npx prettier --write` 处理你改的文件），保持段落一行不硬换行，中文与英文、数字之间留半角空格，引号使用 `「」`。

### 三道护栏与红绿证伪

项目依靠三道确定性护栏保证质量，详见 Wiki [Decisions](https://github.com/qikairo7/dsh-reach/wiki/Decisions)（D3）：

1. 工程标准与 AEL：静态检查架构边界、文件白名单、零注释、构建体积与 `.ael/` 锚点漂移。
2. 覆盖率棘轮：[`config/coverage.ts`](./config/coverage.ts) 的 `COVERAGE_THRESHOLDS` 阈值只升不降，关键安全模块也有单独阈值。代码通过真实测试覆盖达标，不改低阈值，也不用 `--no-coverage-gate` 充当正式验收结果。
3. E2E 行为验收：带 `smoke` 标签的测试永不裁剪，任何运行都会执行。`e2e.config.ts` 中的 `decisionFilter` 只在 PR `--changed-since` 时筛选非 `smoke` 用例；未配置凭据或筛选失败时自动跑全部候选，`main` 分支与发布流程永远全量运行。

审查与缺陷修复采用红绿证伪：

1. 任何缺陷怀疑先写成最小测试或最小复现，在未修改代码（或被审 head）上跑出稳定失败（红）。复现不出来的怀疑只作建议，不阻塞合入。
2. 实施修复后运行同一用例确认转绿（绿），并把这个用例保留在 `tests/` 作为回归测试。
3. 审查以可复现证据为准，不做多 agent 互评互辩的形式化对抗流程。为通过检查而删断言、跳测试、抑制错误或滥用 ignore 都不允许。

## 提 PR、风险分级与合并

提交前先看工作树（`git status`），只暂存本次改动文件。PR 模板在 [`.github/PULL_REQUEST_TEMPLATE.md`](./.github/PULL_REQUEST_TEMPLATE.md)，请如实填写用户可观察变化、已运行的验证命令与退出码、未测范围、风险与回退方式。commit、PR、issue 与 release notes 不加 AI 署名。

### 绿区 PR（自动合并）

绿区 PR 指所有改动文件都通过 `scripts/green-zone.ts` 的 `isRedLinePath` 检查（不触及红线），且满足以下条件：

- 非 draft，目标分支为 `main`，head 分支来自本仓库（非 fork 仓库）。

满足条件时，[`green-zone.yml`](./.github/workflows/green-zone.yml) 中的必过检查 `green-zone` 只做风险分类并在数秒内给出结论；非必过作业 `auto-merge` 等待 `check`（`check.yml`）、`agent-e2e`（`e2e-agent.yml`）与 CodeQL 检查全部通过、且 CodeQL 没有 warning 或 failure 注解后，直接执行带精确提交 SHA 校验的 squash 合并。分支落后 `main` 时，它会自动更新分支并放行受信机器人产生的 `action_required` 运行，再重跑必过检查。

因为 `GITHUB_TOKEN` 自动合并不会发出 `push` 事件，`auto-merge` 在合并成功后会立即拿到 `merge_commit_sha` 并主动 dispatch `check.yml` 与 `e2e-agent.yml` 在 `main` 上运行该提交，不依赖任何外部事件触发。同文件中的 `main-gate` 作业作为额外兜底（监听 `CodeQL` 工作流完成事件及错开整点的 `3-59/5` 定时任务），在发现 `main` 最新提交缺失运行记录时幂等补跑。

### PR 审查产物卡片与纯文档快路径

- 每次 PR 的 `e2e-agent` 完成后，`pr-review.yml` 会在 PR 顶部的 `Artifacts` 标签页发布原生审查卡片（`Visual Diff`、`Behavior Diff`、`Code Tour`、`PR Collision Detector` 和 `Review Summary`），并维护一条自动更新的汇总评论。卡片脚本只读取产物与差异数据，用只读 checkout 的 `main` 代码运行，不执行 PR 分支代码。
- 只修改 `README*.md`、`CONTRIBUTING*.md`、`CHANGELOG*.md`、`SECURITY*.md`、`LICENSE` 等纯文档或元数据文件（且未加 `all-tests` 标签）的 PR，`agent-e2e` 会跳过浏览器与 DSH 安装，仅运行 `logic` 测试并正常产出成功结论；`check` 与 CodeQL 照常运行。

### 红线 PR（人工审查合并）

红线路径以 [`scripts/green-zone.ts`](./scripts/green-zone.ts) 中的 `EXACT_RED_LINE_FILES`、`RED_LINE_PREFIXES` 与 `RED_LINE_GLOBS` 为唯一事实源。把改动的文件路径数组写入一个 JSON 文件后，运行 `node scripts/green-zone.ts <paths.json> --explain` 可以查看判定理由。红线覆盖以下类别：

- 计费、额度、预算、价格相关路径（含文件名匹配 `billing`、`quota`、`budget`、`pricing` 等正则）。
- 凭据、Key 轮换与出网安全文件，例如 `src/credentials.ts`、`src/keyring.ts`、`src/http.ts`、`src/host.ts`、`src/cloudPolicy.ts`、`src/freeBudget.ts`、`src/trust.ts`、`src/providerRunner.ts` 等。
- 公共入口、设置与错误契约，例如 `src/index.ts`、`src/settings.ts`、`src/errors.ts`、`src/roles.ts`，以及整个 `src/providers/`。
- 规格与门禁自身，包括 `.ael/`、`config/`（含 `config/cordis.patch.yml` 与 `config/coverage.ts`）、门禁与覆盖率脚本、`e2e.config.ts` 和 `tsconfig` 配置文件。
- 发布链路与工作流：`.github/`、`scripts/publish-release.ts`、`scripts/verify-published.ts` 等。
- 依赖、锁文件与代理规则：`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`AGENTS.md`。

只要 PR 混入任意一个红线文件，整个 PR 就按红线处理，不会自动合并。红线 PR 必须：

1. 在 PR 描述中写清影响面、回滚办法和专项验证证据（含影响到的安全不变量与测试）。
2. 通过 `check`、`agent-e2e` 等必过检查与人工审查批准。
3. 由维护者手动合并。不强推、不改写历史、不绕过仓库分支保护或必过检查。

## 正式发布（npm 与 GitHub Release）

正式 npm 发布使用 GitHub Actions 的手动工作流 [`.github/workflows/publish.yml`](./.github/workflows/publish.yml)（名称 `10. Publish`）：

1. 先跑 dry-run：在 `main` 上手动触发工作流，保持 `publish=false`（默认值）且 `verify_only=false`。dry-run 会核对目标提交在 `main` 上、`check.yml` 与 `e2e-agent.yml` 对应提交已有通过记录（缺记录时会补跑并等待通过），执行构建、发布计划计算、打包、tarball 语法冒烟检查与 SHA256 生成，但不向 npm 或 GitHub Release 写入正式发布。
2. 维护者明确批准后正式发布：维护者审核 dry-run 结果后，重新触发工作流并显式传入 `publish=true`。`publish` 输入永不由代码改动自动开启，始终需要维护者当次明确批准；必要时还需通过 GitHub `publish` environment 保护规则审批。
3. 可恢复发布顺序：流程先验证 npm 凭据，先发布 npm（若同版本已存在则逐文件比对 tarball 内容一致），再幂等创建或补齐指向精确提交的 tag 和 GitHub Release，最后由独立 `verify` 作业核对 tag 提交、Release 资产 sha256 与 npm 包字节一致。
4. 只核对已发布版本：如需只验证最近一次发布，可使用 `verify_only=true`（同样需要在 `main` 分支手动触发）。

开发态 `package.json` 的 `version` 不要求每次 PR 手工递增；发布版本号由发布计划按目标提交范围计算并在发布时与 tag 绑定（详见 Wiki `Decisions` D7）。README 不声明开发版本，已发布版本以 npm 徽章和 GitHub Release 为准。
