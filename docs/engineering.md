# 工程维护与合并门槛

什么时候读本文：核对 PR 合并权限、规则清单维护、本地 Agent 工具环境或发布验收门槛时阅读本文。

## 合并工作流

- 仓库采用分级可信准入门槛。R0 仅限可从可信基准与差异证明为确定性生成且无害、通过确定性检查并未命中 R1/R2/R3 的变更，不能证明时不得按 R0 放行。R1 只评估独立有效真人审批资格及确定性证据，资格要求未参与实现、具有仓库写权限的真实人员对当前精确 SHA 独立批准；由于 GitHub 未服务端强制审批存在撤回竞态，当前无论有无审批，`--apply` 都阻断。独立审批身份尚未配置，不能将资格评估表述为已配置独立身份或已完成服务端审批。没有自动独立审查。R2/R3 阻断自动合并并走人工流程，不自动执行，R3 保留独立复核与主人在实施或合并前对当前范围的明确人工授权。PR 正文、模型自报、作者或提交签名无权批准，原生自动合并保持关闭。
- 分级合并写入仅由本机可信 `main` 上的 `scripts/pr-review/auto-merge.ts` 显式执行，默认只读。当前仅 R0 可信生成物在证明确定性生成且实时核验精确提交、确定性准入及必需检查全部通过后，才允许显式 `--apply` 以 squash 和精确 head 匹配执行受控写入；R1 当前无论有无审批，`--apply` 都阻断。默认只读运行不写入，也不是云端无人值守流程。GitHub Actions 的旧 `merge-gate.ts` 继续在可信 `workflow_run` 中核对实时 PR 元数据、精确 SHA、可信基准、风险分级、适用证据与必需检查，仅产出只读资格评估，不具有任何写权限或执行合并的能力。`pull_request` 事件上的 PR 正文校验、只读反馈和审查卡片可由 PR 编辑，不能授予合并资格或触发写入。主人已确认主干 strict 分支保护生效。本地评估使用 `pnpm pr:auto-merge --repo <可信 main 检出> --pr <编号> [--output <报告>]`。入口要求干净的本机 `main` 检出、GitHub `origin` 与已登录且获授权的 `gh`，Actions 环境始终拒绝 `--apply`。本决策仍不代表云端自动合并已启用。
- 仓库治理要求使用短生命周期分支与小批量变更，每个独立改动意图在分支内保留为单独、可审查的提交，主干只使用 squash 合并。
- 分支保持与目标分支兼容，合并前复核目标基线；仅在存在冲突或实质偏离时同步目标分支，已推送的共享历史不得强制改写。
- 提交发生实质变化后须重新运行受影响验证，合并以当前提交的验证结果为准。

## 本地可见的检查作业

- `check`（`check.yml`）：类型、oxlint 契约插件、自定义 AST 规范、规则清单一致性、代码行数、零注释、文档生成物一致性、AEL 契约与 TLA 模型检查，并构建及检查包质量。
- `agent-e2e`（`e2e-agent.yml`）：聚合 PR 的 `integration` 分片结果。手动触发且 `full=true` 时改为运行完整逻辑与桌面套件，并产生 `Full E2E verified` 步骤。
- `host-compatibility`（`compatibility.yml`）：聚合隔离宿主上的兼容矩阵验证结果。
- `qa-security`（`qa-security.yml`）：Gitleaks 凭据扫描，以及搜索、抓取与安全边界集成套件。

以上名称来自本地工作流定义，不能据此确认远端当前把哪些作业设为必过项。

## 本地 Agent 环境

- `pnpm dev:doctor:tools` 面向本机可用的 CodeGraph 与 Codex，检查同步状态、查询结果和本地 MCP 配置；普通贡献者与 CI 不需要该命令或个人 MCP。新环境由用户准备现有 CodeGraph 索引与本地 MCP 会话，不在仓库保存机器路径或凭据，不得自动建索引或重建。
- 每次定位、搜索或读源码前，先对当前工作树执行 `codegraph sync`，以项目绝对路径调用 CodeGraph MCP 并完整读取输出，禁止主动截断；遇到 `Trimmed for size`、`Not shown above`、`gap` 等残缺输出须按文件与符号拆查补齐，改动后再次同步。
- CodeGraph 是唯一主索引。契约、删除、重构与安全变更必须回源读取文件并精确引用，零命中不能作为删除依据；索引过期、不可用时报告缺口并回源，不得冒充完成。
- 同步 MCP 不可用或结果有疑问时报告缺口，改用 CodeGraph CLI 查询并回源；CLI 健康不能替代实际会话验证。
- Serena 首次使用先调用 `initial_instructions`，再做只读精确符号查询；只读配置继续兼容，经主人授权仅可增加 `rename_symbol`、`replace_symbol_body` 两项精确符号编辑，Shell、Memory、`replace_content` 等其他工具保持关闭。配置调整或恢复后重跑 `pnpm dev:doctor:tools`，并在实际会话中验证 CodeGraph 与 Serena；检查输出区分严格只读与精确符号编辑配置，只核对本地配置，不代表已建立 MCP 实时连接。

## 本地钩子与审查边界

- `.githooks/pre-commit` 仅在本地安装 `core.hooksPath=.githooks` 后运行，检查暂存快照的合并完整性、敏感文件与密钥、生成物与格式、Oxlint 原生规则及变更行预算；它不替代 `pnpm quick`、完整 `pnpm lint` 或 CI。
- `.githooks/pre-push` 仅对指向当前 clean HEAD 的分支更新执行真实提交范围的敏感路径与密钥特征检查，并直接运行 `pnpm quick` 核对执行前后 HEAD 与工作树状态；不一致或脏树拒绝，不执行未检出分支脚本，不验证远端分支保护或合并状态。
- 空输入、删除分支与 tag 更新不进入分支校验；首次推送在安全远端名且存在本地跟踪引用时，先核对 fetch 与 push 目标一致，再通过只读 `git ls-remote --heads -- <remote>` 确认真实远端引用，仅排除真实目标确认且本地存在的提交。未配置远端、目标不一致、协议未审查或查询失败时回退完整历史，不依赖本地 upstream 或可能过期的跟踪引用推断远端分支。敏感路径排除 `.env.example` 等模板与 `src/credentials.ts` 等源码文件，实际密钥值仍由内容扫描识别。
- 人工与独立审查按 [审查边界](../REVIEW.md) 执行。`pr-review.yml` 在 `pull_request` 事件上由 `validate-pr-body` 只读核对 PR 正文、可信基准、真实变更路径、风险声明与审查头；该事件的工作流定义可由 PR 编辑，产物仅供反馈，不能作为授权、独立审批通过或合并资格。其 `cards` 作业只在可信 `workflow_run` 或手动触发时固定检出 `main` 并汇总检查卡。`auto-merge.yml` 的 `pr-feedback` 同样由 `pull_request` 触发，只提供只读反馈；可信 `workflow_run` 只运行 `merge-gate.ts` 复算并输出只读资格评估，不授予写权限，不执行自动合并。分级合并仅由本机可信 `main` 显式运行 `scripts/pr-review/auto-merge.ts`，默认只读，当前仅 R0 可信生成物可显式 `--apply` 受控写入，R1 只评估独立有效真人审批资格且当前 `--apply` 始终阻断，R2/R3 阻断且不自动执行。PR 正文、模型自报、作者或提交签名不能替代真人独立审批或主人人工授权，OCR 产物仍不能替代独立审查或人工授权。
- `scripts/pr-review/ocr-manifest.ts` 是按需手动调用的官方 OCR 产物核验与触发入口。核验会核对基线、头提交、路径覆盖、失败与重试记录及告警；`.k` 与 `.pins` 文件不在 OCR 支持范围，`partial`、HTTP 429、失败请求或告警即使汇总状态为 `complete` 也只能保留 INCOMPLETE，不得给出 PASS。仓库工作流未自动运行该入口，不得将本地核验表述为完整 OCR 审查、可信独立复核通过、人工授权或合并准入。

## 规则清单与检查

- 规则的唯一机器可读来源是 `config/rule-manifest.ts`。
- `node scripts/check-rules.ts --write` 只生成 `docs/rule-manifest.json`，根目录 `AGENTS.md` 是人工维护的开发地图。
- `node scripts/check-rules.ts`（也由 `pnpm check:standards` 与 `pnpm check:rules` 调用）校验 JSON 无漂移，并逐条核对执行器文件、锚点以及对应的 oxlint 规则是否启用为 `error`。
- 开发入口按改动范围阅读精简规则，确定性约束由 oxlint 契约插件、检查脚本、CI 与公开行为测试执行。

## 测试门槛与覆盖率

- 仓库不设行、分支或函数的百分比覆盖率硬门槛（`config/coverage.ts` 已移除）。覆盖率百分比不能证明测试能抓错。
- 测试从公开接口、集成行为和 UI 用户流程验证用户可观察结果，覆盖行为语义而非内部函数、内部 JSON 字段或报错文案细节。
- 变异或反向验证（`pnpm prove-fix`）仅在需要确认关键测试能抓出特定缺陷时按需使用，不作为合并前置条件。

## 发布前全量与探索验收

- 发布由 `publish.yml` 在 GitHub Actions 手动触发，要求从 `main` 发起。`scripts/release/prerequisites.ts` 核对目标提交与 `main` 的全量 `e2e-agent` 成功记录及 `Full E2E verified` 步骤，并按需触发 `full=true` 后等待结果。所需成功记录缺失或全量失败时中止发布。
- 已存在的全量记录须对应目标完整 SHA，`check.yml` 的成功记录须来自 `main` 的推送或手动运行。非 `main` 当前提交缺少已有成功记录时，发布前置检查会拒绝继续。
- `publish.yml` 在发布时尝试触发 `release-explore.yml`，派发失败不阻断发布。该工作流也可手动或按周定时触发，由模型在隔离宿主和网络 fixture 中探索设置页与工具调用，输出 `REPORT.md`、trace、artifact 与 Step Summary。探索步骤允许失败，报告供发版前修复参考，不作为发布必过门槛。
- 下列自动化产物独立产出审查参考；`auto-merge.yml` 中的 `merge-gate.ts` 仅提供只读资格评估，没有写权限。实际分级合并由本机可信 `main` 上的 `scripts/pr-review/auto-merge.ts` 显式执行，默认只读，当前仅 R0 可信生成物在实时核验全部通过后可显式 `--apply` 受控写入，R1 当前 `--apply` 始终阻断，R2/R3 不自动执行。远端是否将任一作业列为必过检查仍以 GitHub 实际配置为准。
- `pr-review.yml`（`pr-review-cards`）在 `check` 完成后或手动触发时汇总检查状态，并上传 HTML 审查卡片 artifact。
- `eval-llm.yml` 在主干工具定义或评测配置变更、每日定时或手动触发时，以 `EVAL_LLM_API_KEY`、`EVAL_LLM_BASE_URL`、`EVAL_LLM_MODEL` 配置的模型执行真实联网工具调用评测并上传报告。

## 当前门槛

源码零注释由 `pnpm check:comments` 硬门禁检查。

Git 已跟踪及未忽略文件中，后缀符合 `scripts/check-standards.ts` 检查范围的文件（JavaScript/TypeScript 及其 `c`、`m`、`x` 变体，以及 CSS、HTML、Shell、PowerShell、Python、K、YAML、TOML、JSON）最多 500 行，按完整物理行计数；第 501 行会被 `pnpm check:standards` 拒绝，`pnpm-lock.yaml` 与 `tests/web-corpus.json` 除外。具体范围与例外以检查器为准；该门槛与变更 diff 行数无关，接近上限应按职责拆分，禁止压行。

自动化质量门槛以静态 Lint、类型检查、契约一致性与公开接口/集成行为测试为准，不设行数覆盖率百分比硬门槛，不以覆盖率百分比代替用户行为验证。
