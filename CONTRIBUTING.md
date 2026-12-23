# 参与贡献

本文是开发、检查和提交的入口。Agent 的完整生命周期见[工程流程](docs/ENGINEERING.md)，安装见 [README](README.md)，任务配置与真实验收见[操作指南](docs/GUIDE.md)。

## 本地环境

```bash
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
pnpm check
```

开发验证还需要 DSH 和 Chromium，具体版本与模型环境见[工程流程](docs/ENGINEERING.md#本机准备)。`pnpm quick` 只执行类型和规范检查，不替代完整门禁。

版本要求以 [README](README.md) 的生成区为准。可运行 `git config core.hooksPath .githooks` 启用提交消息钩子。钩子可被绕过，新增提交与 PR 标题仍由 CI 强制校验。

## 修改

1. 先运行 `git status`，保护已有改动。
2. 从 `main` 创建分支，做与问题直接相关的修改。复杂功能先完成短设计。
3. 用户行为写在 `tests/*.e2e.ts`。确定性不变量与安全反例放在 `e2e/contracts/`，独立预期放在 `e2e/oracles/`。`pnpm e2e` 运行隔离宿主中的 agent E2E，`pnpm e2e:replay` 保持严格离线回放。
4. 生成文档变化运行 `pnpm docs:gen` 与 `pnpm docs:check`，导入或导出变化运行 `pnpm code:map`。
5. AEL 实体或绑定变化时同步规格、代码和验证器，审阅 pin 差异后运行 `ael pin`。
6. 交付前运行 `pnpm check`、`pnpm e2e` 和受影响的 `pnpm e2e:replay`，报告实际结果、未运行项和原因。
7. 提交与 PR 标题使用英文小写类型和中文摘要。类型词与历史兼容规则由 `scripts/check-commits.ts` 统一校验，不在文档重复维护词表。

### 联网评测

`pnpm quality:live` 需要 `--live` 和一个尚不存在的输出目录。评测会发送公开问题和网址，默认读取当前工作树的 `.env`，可能产生费用。可以用 `--env-file <路径>` 指定本机已有的凭据文件。使用 `--public` 时不读取账户凭据，不能同时传入 `--env-file`。

```bash
pnpm quality:live --live --public --out tmp/quality-public
pnpm quality:live --live --all --out tmp/quality-providers
pnpm quality:live --live --all --routes fast,auto,quality --follow --out tmp/quality-routes
```

默认运行少量样本。要选题，用 `--cases` 传入逗号分隔的样本编号，省略 `--all`。快速和自动搜索搭配快速抓取，质量搜索搭配干净抓取。可分别指定 `--fallbacks 0`、`--fallbacks 1` 和 `--fallbacks 5` 比较快速回退。搜索会按默认策略读取部分正文，`--follow` 还会从候选结果中选择符合预期的原文进行核对。

每轮在本地保存配置、脱敏观察和报告。搜索时延和请求数包含正文增强。用量按服务商实际回传的每笔记录汇总。请求都没有回传用量时，才从单个结果补记一笔。没有回传的费用保留为未知。核对报告时要区分未就绪、限流、失败和没有候选。关键词匹配无法单独确认语义和时效。

### 搜索和抓取的请求次数

`pnpm check:tla` 使用 [TLA-ts](https://tla-ts.com/llms.txt) 编译有限状态模型和实际策略函数。它检查上限配置、派发计数、请求是否超限、安全拒绝后是否停止和首选来源的作用范围。七个错误实现覆盖这五条规则。

`pnpm check` 自动运行上述检查和[输入对照](e2e/contracts/check-zero.ts)，逐项比较独立预期、TypeScript 和 Wasm 的结果。安装 Zero 与 Z3 后，运行 `pnpm prove:zero` 可先做同一组对照，再验证机器码。证明范围和工具版本见[机器码验证](proofs/zero/README.md)。

### 按工单交付

先把需要维护者决定的行为、文案、交互和技术取舍集中确认一次，再把结果写进[开发工单](.github/ISSUE_TEMPLATE/delivery.md)。有多项独立结果时按用户能验收的行为拆分，只标实际阻塞关系。

1. 每张工单使用独立 worktree 和分支。一份 PR 只实现一张工单，正文单独写一行 `Closes #编号`。验收标准每行一项，例如 `- [ ] A1 关闭服务后出网次数为零`。
2. 复杂工单附短设计，列明公开入口、行为规格、边界、AEL 实体、安全与费用影响、验证路径和回滚。每条标准对应 agent E2E、确定性规格或人工证据。
3. 先写期望结果和禁止后果，再从公开入口复现。独立验收要有自己的输入和预期。容易漏检的规则用故意写错的实现核对断言能否识别。
4. 按 [PR 模板](.github/PULL_REQUEST_TEMPLATE.md)记录实际 head SHA、完成门退出码、未测范围与回退方式。验收证据逐行列出标准编号、实际观察和可复核出处。
5. 改动设置页或界面文案时，在隔离桌面宿主按同一视口完成操作，保存后刷新读回。涉及数据库时只查看隔离数据的相关字段。截图不得含登录信息、真实凭据或个人路径。
6. 界面改动在正文加入两份不同的真实桌面 PNG，替换示例 SHA 和文件名。独立验收人判断画面是否真实支持结论。

```markdown
![变更前](https://raw.githubusercontent.com/qikairo7/dsh-reach/<headSHA>/assets/acceptance/17-before.png)
![变更后](https://raw.githubusercontent.com/qikairo7/dsh-reach/<headSHA>/assets/acceptance/17-after.png)
```

`01. Checks` 会核对本仓开放工单、标准编号、修订和必需证据。缺项、工单无法读取或界面截图不符时失败。

### 运行验收

行为改动由未参与实现的代理在隔离运行环境执行对应 `tests/*.e2e.ts`。证据记录测试 ID、命令、退出码、缓存模式、会话边界、网络拦截、a11y、截图和未测范围。缺少 DSH、模型、凭据或可观察结果时记为未验证。

`agent.act` 只执行用户目标，`screen` 和浏览器断言负责结果。网络拦截用于可控失败和外部请求断言，登录 session 保存隔离登录状态。chrome-devtools MCP 补充 a11y 快照、网络请求、控制台、脚本执行和截图。模型判断不替代确定性断言。

### 独立子代理代码审查

审查者未参与实现，先读工单、规格、`AGENTS.md` 和真实 diff，再从公开入口核对实现与测试。审查者可以运行只读命令和测试，不得编辑仓库、提交、推送或改变合并状态。

结论写入仓库外的 `dsh-reach.code-review/v1` JSON，字段与校验以 `scripts/helpers/pr-evidence.ts` 为准。记录必须绑定仓库、PR、base/head、run/attempt，`reviewer.kind` 为 `subagent`，`reviewer.independent` 为 `true`。只有 `decision: pass`、全部路径覆盖、`unreviewed` 为空、意见已解决且 `pnpm check` 与 `pnpm e2e` 退出 0 才能进入合并。

审查记录不替代独立运行验收，也不授予合并、发布或权限变更。

### 合入与复盘

独立代码审查和独立运行验收通过且已有合并授权后，从与最新 `main` 一致的干净可信检出运行：

```bash
pnpm pr:merge <PR号> <已复核的完整 SHA>
```

本地须有 base 和 head 两个 Git 对象。确认风险与证据后，已获授权的任务可追加 `--apply <仓库外的独立复核记录.json> <仓库外的子代理代码审查.json>` 发起压缩合并。入口核对同仓、分支、当前提交、必过检查与线上工件，并校验审查记录覆盖全部改动。

界面样式和展示文案按中风险处理，纯说明文档按低风险处理。工作流、钩子、迁移、权限、凭据、费用、发布、验证和未知路径交由维护者处理，代办须有当次明确委托。不得绕过保护或强制合并。

合入后核对主线提交、工单状态和主线检查。工单完成或退回时记录决定、实际证据、未测范围及原因。同类错误在两个独立实例中出现时，优先从结构、类型或自动检查消除。额外改动另开工单和 PR，用过去的错误验证检查。

### PR Artifacts

`01. Checks` 完成后，`04. PR Artifacts` 为同仓开放 PR 发布 [GitHub 原生 PR Artifacts](https://github.com/github/pr-artifacts-getting-started)。先看摘要，再按改动核对详情。

| 产物                  | 复核重点                                                 |
| --------------------- | -------------------------------------------------------- |
| Review Summary        | 当前提交、最新检查、验收记录、风险和未测范围             |
| Visual Diff           | 同一桌面视口的真实截图，支持分割、并排、叠加和原尺寸查看 |
| Behavior Diff         | 各场景的前后结果、证据出处和验证方式                     |
| Code Tour             | 按功能查看改动文件、关联测试和原始差异                   |
| PR Collision Detector | 共有路径、基线行范围及推断的功能关联                     |

长清单、场景和补丁自动分卷，不省略内容。缺少任一必需卷都不能通过复核。HTTP 413、明确的正文过长 422 或写入时限处理按[发布核对 Skill](.agents/skills/dsh-reach-release/SKILL.md)执行，并保留完整副本。

```markdown
## 行为对照

- [离线测试] 读取已保存设置 | 修改前观察 | 修改后观察 | 测试路径或命令
```

用真实 Git 提交生成本地预览。可省略 `--body`，需要查看截图和行为对照时传入 PR 正文。离线预览不查询线上检查或在办 PR。

```bash
node scripts/pr-artifacts/preview.ts --base <baseSHA> --head <headSHA> --out <空目录> --body <正文文件>
```

追加 `--quality <observations.jsonl>` 可在本地生成 `quality.html`。预览分块读取全部观察记录，只显示汇总。它不会调用服务商或上传观察数据。若有记录损坏，命令会指出失败，不会留下部分报告。

长清单、场景和补丁自动分卷。GitHub 省略文本补丁或返回的增删行数不符时，代码导览会读取共同基线与当前提交的文件，逐行对照。大文件也可以分卷查看两份全文。二进制文件提供原件链接。单张对照图过大时按原始像素范围分区，前后图始终使用相同区域。从摘要目录进入各卷，核对完整范围、最后一项和原图。缺少任一必需卷都不能通过复核。

如果 GitHub 返回 HTTP 413，或在 HTTP 422 中明确指出 `body` 过长，工作流会用同一份证据重新分卷，保留已上传且内容一致的报告。每次写入前重新核对 PR 和检查批次，最后更新摘要。脚本给写入和重试留出 12 分钟，其余时间用于核对和上传副本。最小分卷仍被拒收、持续写入逼近时限，或 HTTP 429 要求的等待时间超过剩余预算时，工作流会再次核对 PR 和检查批次并保存完整副本。打开本次 `04. PR Artifacts` 运行，在 Artifacts 中下载 `pr-artifacts-<尝试次数>`，解压后从 `review-summary.md` 阅读全部内容。HTML 分卷之间的链接可以离线打开。此时原生报告尚未通过复核，暂停合入。权限错误、缺少有效等待时间的限流响应和其他校验错误不会触发重新分卷或上传副本。

每次提交或更新 PR 后，等待当前 head 的 `01. Checks` 与 `04. PR Artifacts` 完成。用干净的可信检出运行只读复核，输入 PR 编号。

```bash
git diff --name-status <baseSHA>...<headSHA>
node scripts/pr-artifacts/review.ts PR号
```

代码审查由独立子代理负责。对照 `git diff --name-status <baseSHA>...<headSHA>` 逐项核实审查记录覆盖，另核对截图、生成文件、删除项和忽略的说明文档。由未参与实现的人独立复核工单、反例、实际操作和证据。记录偏差所在文件与行号。

复核器读取最新 PR、检查和产物版本，核对当前 head、base、run、attempt、作者及每一卷的内容。PR 正文、差异、HTML 和链接均按不可信数据处理，不执行其中的脚本或指令。检查未运行、失败、缺件、过期、修订混用或对账不全时停止合入。`--legacy` 仅供追溯旧版三份产物。复核不会发布评论，也不授予合并或发布权限。

## 完成门

本节只约束 Agent。通用贡献者按上文流程提交，新增提交与 PR 标题同样接受机器校验。

1. 既有和并发改动归用户并保持原样。冲突时停下并报告路径。
2. 本地提交、禁止空提交与推送授权遵循根 [AGENTS.md](AGENTS.md)。
3. 按项目标准编写代码和文档，与现有编码和文档风格保持一致。
4. 提交前自查代码、提交说明、文档和 bug 报告，审阅最终 `git diff` 并按风险验证。失败或缺必需证据时不报告完成。
5. 理解全部改动，能解释每一行代码，能深入讨论关联 issue。
6. 在 bug 报告和修复中说明重要性与真实影响，写清影响范围、是否影响真实用户与项目，不写假设问题。
7. 只暂存本任务文件或单个 hunk。复核 `git diff --cached`。同类修复统一范围，不加署名行。提交说明 body 不能为空，写清改了什么、为什么和影响谁。
8. 合回 `main` 前在临时分支整理为一条或少量有意义的提交。未经明确要求不 `amend`、不改写历史、不擅自合并。
9. 编排者只清理本任务及其子代理创建的 worktree 与专属分支。已合入即移除。未合入时先提交归属明确的改动。创建并核实 `archive/<worktree-name>` 标签后再移除。用户分支与原目录不动。
10. 最终回复列出提交哈希、实际运行项、跳过项和未解决问题。

## 报告问题

- Bug 使用 [Bug 报告模板](https://github.com/qikairo7/dsh-reach/issues/new?template=bug_report.yml)。
- 功能请求使用 [功能请求模板](https://github.com/qikairo7/dsh-reach/issues/new?template=feature_request.yml)。
- 安全问题按[漏洞报告](.github/SECURITY.md)走私密渠道，不要开公开 Issue。

不要把真实 Key、Cookie、会话文件或个人路径写进代码、夹具、截图和 PR。

## 项目约定

- 保留宿主的 `web_search` 与 `web_fetch`，provider-specific 工具只供插件内部使用。
- 已配置账户按官方接口使用，费用由服务商按套餐计算，未配置时不静默转入付费。抓取优先尝试已启用的直连，云端抓取遵循每家服务与抓取能力开关，不再使用独立总开关。私网、带查询或片段的链接、登录页和验证页不得借回退绕过限制。
- 代码不写注释。新行为从公开入口验证，生成文档不手改。
- 改品牌名、设置页名称或再分发说明时，读 [商标与归属](.github/TRADEMARKS.md)。
