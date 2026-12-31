### 参与贡献

反馈问题、搭建开发环境、验证改动或提交 PR 时，请阅读本文。

#### 反馈问题

普通问题请在 [Issues](https://github.com/qikairo7/dsh-reach/issues) 附上插件版本、宿主版本、最小复现步骤、预期和实际结果。安装见[使用说明](./README.md)，配置键见[配置字段](./docs/configuration.md)。

疑似漏洞或凭据泄漏请按[安全政策](./.github/SECURITY.md)走[私密报告入口](https://github.com/qikairo7/dsh-reach/security/advisories/new)。入口不可用时请等待恢复。请从日志、截图和样本中移除密钥、Cookie、账号信息、会话和本机路径。

#### 本地开发

使用 [.node-version](./.node-version) 指定的 Node.js 和 [项目清单](./package.json) 指定的 pnpm。将 [AEL 0.3.0](https://github.com/0xff-ai/ael/releases/tag/v0.3.0) 加入 `PATH`。在克隆目录安装依赖。桌面验收需要 Chromium，缺少浏览器时再执行第二条命令。

```bash
pnpm install --frozen-lockfile
pnpm exec e2e-web install chromium --with-deps
```

`pnpm check`、`pnpm quick` 与 `pnpm e2e` 自动选择已安装的匹配运行时，不修改全局 PATH；其他命令可通过 `pnpm dev:run <命令及参数>` 使用同一运行时，它解析本地 `node_modules/.bin` 或 `PATH` 中命令的 JavaScript 入口并交给匹配 Node 执行，无法解析入口的 `cmd`、`bat` 或 `ps1` 包装脚本会被拒绝而不会交给命令解释器执行。`pnpm dev:doctor` 核对 `.node-version` 对应的精确 Node.js 版本、pnpm、AEL 与本地工具。

##### <a name="提交前钩子"></a>提交前钩子与规则文件

AI 和人工开发共用的规则入口只有根 `AGENTS.md`（≤80 行）、`src/AGENTS.md`、`src/client/AGENTS.md`、`scripts/AGENTS.md`（各 ≤50 行）和审查专用的根 `REVIEW.md`（≤60 行）。`docs/` 下非生成文档不超过 500 行、最多一层子目录并在首句写明何时阅读；禁止新增 `CLAUDE.md`、`.cursorrules` 或 `AGENTS.override.md` 等平行入口。

本仓库默认不安装本地 Git 钩子，`pnpm install` 不会修改 `core.hooksPath` 或执行提交前检查。只有需要本地暂存检查的开发者显式执行 `pnpm hooks:install` 才会把当前工作树的本地 `core.hooksPath` 设为 `.githooks`；日常实现、提交与 PR 检查均在 GitHub Actions 远端完成。

`.githooks/pre-commit` 只检查 Git 暂存区（index）内容，秒级完成：敏感文件名与 gitleaks 密钥扫描、规则/文档预算与首句说明、暂存快照中的生成文件漂移与 Prettier 格式、相对基准提交的增量 AST 质量检查以及业务源码 1500 行改动预算。失败时屏幕只打印一行摘要（含第一个问题和修法）以及临时日志文件路径，完整脱敏明细写入该文件。gitleaks 未安装时自动改用内置常见高熵密钥前缀（`sk_live_`/`sk-proj-`/`sk-` 长串、GitHub PAT/`ghp_`、AWS Access Key、`xox*` 等）兜底扫描暂存新增行，详细规则仍由 CI `qa-security` 兜底。

不要直接手改生成文档（`docs/configuration*.md`、`docs/dependencies.md`、`docs/engineering.md` 的「当前门槛」一节及双语 README 的版本/范围行）；改源头后运行 `pnpm docs:generate` 再暂存。

##### <a name="验证方式：e2e-一选到底"></a>验证方式：E2E 一选到底

```bash
pnpm check
pnpm e2e
```

要单独复现某个逻辑场景，运行 `node scripts/e2e-run.ts --target logic --no-coverage-gate <测试文件>`。局部运行没有全量覆盖率结论。桌面失败时打开 `.e2e/run/report.html`。

需要与 E2E MCP 或真实模型联调隔离宿主时，运行 `node scripts/e2e-live.ts`（或经 `scripts/dev-runtime.ts node scripts/e2e-live.ts`）。`--model mock`（默认）启动本地 mock 模型并挂载网络 fixture，零模型费用；`--model magpie` 要求当前 shell 已设置 `MAGPIE_API_KEY`，把隔离宿主的模型指向本机 magpie 网关（默认 `http://127.0.0.1:3425/v1` 的 `auto/minimax-m3.1-flash`，可用 `E2E_MAGPIE_PORT`/`E2E_MAGPIE_MODEL` 覆盖），不挂载网络 fixture，并只在子进程环境变量里传递模型与搜索来源 Key，不写入 patch 文件或日志。加 `--search anysearch,tavily` 可把搜索优先来源锁定到指定真实来源。脚本就绪后打印单行 `READY` 并把会话写入 `.e2e/live-session-s<槽位>.json`（含登录令牌，勿外发），按回车或关闭 stdin 会连同 mock 模型和隔离宿主一起清理退出。

E2E CLI 与 MCP 的 `agents.default` 读取同一份 `config/e2e-agent.ts`：默认使用 magpie 的 `auto/minimax-m3.1-flash`（端口默认 `3425`，可用 `E2E_MAGPIE_PORT`/`E2E_MAGPIE_MODEL` 覆盖），只有子命令名为 `e2e explore`、`e2e mcp`（即 `process.argv[2]` 为 `explore` 或 `mcp`）或显式设置 `DSH_E2E_AGENT=live|record` 时才注入模型实例；普通 `e2e run` 和 CI 根本不注入模型实例，物理上不会发起外部模型调用。连接 MCP 时先启动 `e2e-live.ts --model magpie`，再用 `open_session` 传入项目 `e2e.config.ts` 的绝对路径、`target: "desktop"` 和 `path`（取会话文件的 `loginUrl`）即可直接进入已登录界面，或用 MCP `call` 的 `run_code` 执行 `app.open(loginUrl)` 后驱动页面（MCP 的截图保存路径不能位于 `.e2e` 等隐藏目录）。若希望 MCP 进程直接以本项目为工作目录启动原生 stdio 服务，可将 MCP 启动命令配为 `node scripts/dev-runtime.ts node node_modules/e2e/dist/cli/bin.js mcp`。运行真实模型旅程可设置 `DSH_E2E_SESSION_FILE` 与 `DSH_E2E_AGENT=live`，执行 `node node_modules/e2e/dist/cli/bin.js run tests/reading-journey.e2e.ts --target desktop --no-cache`，或执行 `e2e explore "<目标>" --target desktop --max-steps 6 --ai-trace --output .e2e/explore`。

运行 `pnpm check:tla` 检查全部 TLA-ts 模型。每个模型都要满足状态数约束，注入故障后还要给出违反指定不变量的反例。单个模型失败不会中断其余模型，全部执行完后统一以非零退出码报告失败数和模型清单。新增 `scripts/tla/**/*.tla.ts` 文件时，在模型描述文件中导出模型声明并在 `scripts/check-models.ts` 对应分组登记，同时在 `tests/tla.e2e.ts` 更新模型与反例总数。排查某组模型时，可单独运行 `node scripts/check-<名称>.ts`，例如 `node scripts/check-verification-models.ts`。`pnpm check:standards` 也会独立验证 E2E 分区模型。

`pnpm check` 在内部并行执行各项工程检查（默认并发 2，可用 `DSH_VERIFICATION_CONCURRENCY` 在 1 到 16 之间调整，1 表示全串行），屏幕默认只打印一行中文摘要，各子进程脱敏后的完整输出写入 `.e2e/verification-logs/<时间戳>/NN-<脚本>.log` 并在同目录保存 `report.txt`（内容为 `verification-local-v1` 报告）；需要直接查看逐项原始输出和 stdout JSON 时设置 `DSH_VERIFICATION_VERBOSE=1`。`check:tla` 分组检查在错误超过 300 个字符时截断为单行摘要，并将脱敏后的前 8192 个字符写入系统临时目录。

改动完成后不确定该跑哪些测试时，运行 `pnpm test:plan` 查看按改动目录自动生成的测试计划（`.e2e/test-selection/plan.json`），再用 `pnpm test:changed` 自动执行该计划；改 `scripts/`、配置、CI 或锁文件时自动回退全量，纯文档改动只跑文档检查与冒烟。修复 Bug 提交前用 `pnpm prove-fix --test tests/<回归测试>.e2e.ts --revert src/<修复文件>.ts [--base <修复前提交>] [--grep <测试名>]` 做反向验证：临时还原修复后的源文件（拒绝还原测试文件）确认测试失败，再逐字节恢复原文件确认测试通过，结果与退出码证据写入 `.e2e/prove-fix/proof.json`。 同一 worktree 请串行运行 `test:changed`（共享运行锁与 `.e2e/test-selection` 报告目录）。

用 `good` 标签筛选好测试。这些场景曾暴露真实缺陷、阻止错误交付，或在重构后保留了同一回归的检查。复验时可运行以下命令。

```bash
pnpm build
node scripts/dev-runtime.ts node scripts/e2e-run.ts --tag good --target logic --workers 1 --no-coverage-gate
```

PR 中的原始失败记录和复验结果可用于判断哪些用例适合标记。合并后，仍能检出原有回归的场景保留标签。默认套件和覆盖率要求保持不变。

日常 PR 的开发与验证以 GitHub Actions 远端结果为准，不在本地运行测试套件或 E2E（`e2e-run.ts`、`test:product`、`test:infra`、`test:changed` 与 `prove-fix` 在非 GitHub Actions 环境由 `scripts/local-e2e-gate.ts` 硬闸拒绝，退出码 78；仅主人明确要求本地复现并显式设置 `DSH_LOCAL_E2E=1` 时才放行）：`check.yml` 负责类型、AEL、构建、规范与模型检查，`qa-security.yml` 负责凭据扫描与核心安全行为套件，`compatibility.yml` 负责宿主预设验收，`e2e-agent.yml` 在 PR 和主线 push 时按变更文件挑选关联测试与少量核心冒烟做增量验证（包含设置页相关改动由 `compatibility.yml` 覆盖桌面预设）。全量 E2E 及全局覆盖率门槛只在发布前由 `publish.yml` 在远端触发并核验（核对 `Full E2E verified` 步骤成功，增量通过的记录不能代替发版全量）。漏检复盘、归因分类和固定验证子代理的使用方法见[验证闭环](./docs/verification-loop.md)。

局部快速反馈可使用 `--fast`。它同时关闭服务端与浏览器覆盖率采集及覆盖率门槛，保留网络 fixture 与意外出网拒绝；`--no-coverage-gate` 只关闭门槛，仍采集覆盖率。两者都不代表通过正式验收，完整验收保持全量与覆盖率门槛开启。`pnpm check` 默认以两项并发运行互不共享写入的检查，保留 `compile` 到 `package` 的依赖；可用 `DSH_VERIFICATION_CONCURRENCY` 在 `1` 到 `16` 范围内调整。Prettier 校验使用基于内容的缓存，无法完整摘要的输入退回无缓存校验，缓存不改变通过条件。

完整 E2E 按历史耗时分配桌面分片，服务端逻辑测试使用原生耗时记录调度。预检收窄选择范围时按测试声明行与文件路径精确配对，避免不同文件中的同名标题越界执行；逻辑测试实际选中集合与预检不一致会使运行失败。`pnpm check:standards` 同时执行 E2E 收集校验，拒绝重复的 `(file, titlePath, target)` 以及同时进入 `logic` 与 `desktop` 的未声明 `platforms` 测试。同一工作树以 `.e2e/runner.lock` 防止并行运行包装脚本。默认在 `.e2e/run/verification.json` 记录运行状态、报告与覆盖率摘要绑定、输入摘要和退出状态；启动即失效旧成功证据，运行期间 `src`、测试、脚本、配置及参与本地配置的 `.env`、`.env.e2e.local` 变化会使结果无效。指定 `--output` 时目录必须位于当前工作区 `.e2e` 下，元数据随报告保存，摘要不复制本地配置内容。取消会停止测试子进程并收尾；强杀后运行中标记不能作为通过证据，锁也不会被其他运行自动抢占，应核对锁中 PID、相关实例与产物归属后仅清理已确认失效的本次资源。

开发打包在同一工作区串行执行，按输入内容复用不可变 tarball；格式与打包缓存不改变通过条件，正式发布仍重新构建并校验候选包。设置 `DSH_TASK_TELEMETRY=1` 可开启重型任务遥测，记录追加到 `.e2e/task-telemetry.jsonl`。遥测默认关闭，不参与门禁，写入失败只告警，只记录匿名工作树标识、修订、事件时间、排队与执行时长、结果、资源快照以及已选 E2E 用例的测试标识、相对文件路径、标题、目标、agent、重复序号、尝试状态与耗时，不保存本机绝对路径或凭据。运行 `pnpm e2e:flake-report` 汇总遥测中的重复失败用例、E2E 运行耗时与验证排队耗时分位；加 `--json` 输出机器可读结果，加 `--fail-on-flake` 在发现波动或重复失败时以非零退出。

默认验收使用隔离环境。另行录制模型操作会把页面观察发给所选模型，可能计费。请勿使用个人登录页面。历史场景的运行方法见[离线评测](./tests/agent-eval/README.md)。

##### 维护文档

运行 `pnpm docs:generate` 更新配置、依赖、安装要求和工程门槛，再用 `pnpm check:readme` 检查。修改 Wiki 后，运行 `pnpm check:wiki <Wiki克隆目录>`。

- 宿主版本见 [config/compatibility.ts](./config/compatibility.ts)，验收记录见 [docs/compatibility.md](./docs/compatibility.md)。运行 `node scripts/check-compatibility.ts` 核对声明。
- 更换依赖或移植源码时，请核对[依赖用途](./docs/dependencies.md)、上游版本和[第三方许可声明](./.github/THIRD_PARTY_NOTICES.md)。许可原文需要人工复核。

#### 提交审查

按 [PR 模板](./.github/PULL_REQUEST_TEMPLATE.md) 说明用户能观察到的变化、验证结果、剩余风险和恢复办法。契约调整请附上 `ael pin` 差异和原保障仍然有效的证据。提交、PR 和发布说明不加 AI 署名。

将完整变更路径保存为 JSON 数组，连同基准和待审提交的完整 SHA 一起传给分类命令。

```bash
node scripts/green-zone.ts <paths.json> <base-sha> <head-sha> --explain
```

工作流自身发生变化时，请独立核对可信基准和真实运行记录。直接推送、手动合并、改写历史和发布均需维护者当次明确授权。签发、停用与计量补记见[工程维护](./docs/engineering.md)。历史 Jev 回放会调用付费服务，需单独授权。回放分数与当前签名审查结果分开统计。

##### 归档与恢复

从完整克隆备份主线和标签。将 `WIKI_DIR` 指向 Wiki 的完整克隆。读取 GitHub 记录需要已登录的 `gh`。选择未使用的恢复目录。

```bash
mkdir -p tmp/backup
pnpm --silent topology > tmp/backup/topology.json
pnpm archive:history capture tmp/backup/history "${WIKI_DIR:?请先设置 Wiki 完整克隆目录}"
pnpm archive:forge capture --out tmp/backup/forge.json
pnpm archive:forge verify --in tmp/backup/forge.json
pnpm archive:history restore tmp/backup/history tmp/recovered-git
pnpm archive:forge restore --in tmp/backup/forge.json --out tmp/recovered-forge
```

核对恢复后的提交、标签和 `gaps` 中的缺项。决策档案仅保存脱敏摘要，与 Git 备份分开保管。原始讨论、凭据和工具轨迹不入档。恢复只写入本机新目录。可从 `INDEX.md` 查回决策。请在受控位置另存校验值和恢复工具。

#### 发布与恢复

在 `main` 手动运行 [publish](./.github/workflows/publish.yml)，保持 `publish=false` 和 `verify_only=false` 进行预演。维护者审核预演并明确批准后，才可重新运行并设置 `publish=true`。

中断后先用 `verify_only=true` 核对已发布版本。若同版本包内容冲突，请停止并核对[恢复判定](./scripts/release-recovery.ts)，避免覆盖已有产物。
