# 参与贡献

本文是通用贡献者开发、检查和提交的唯一入口。Agent 有文件改动的实现另见下文 [完成门](#完成门)。安装使用见 [README](README.md)，任务配置与真实验收见 [操作指南](docs/GUIDE.md)。

## 本地环境

```bash
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
pnpm check
```

提交前可先运行 `pnpm quick`。它执行类型检查和代码规范检查，不替代完整的 `pnpm check`。

版本要求以 [README](README.md) 的生成区为准。仓库提供 `.githooks/commit-msg` 钩子，克隆后可运行 `git config core.hooksPath .githooks` 启用。它只做本地即时反馈，仍可被 `--no-verify` 绕过；新增提交与 PR 标题由持续集成强制校验。

## 修改

1. 先运行 `git status`，保护已有改动。
2. 从 `main` 创建分支，做与问题直接相关的修改。
3. 行为测试放在 `e2e/`。契约检查放在 `e2e/contracts/`，由 `pnpm check` 统一发现。`pnpm e2e` 保持离线回放。运行时改动按 [操作指南](docs/GUIDE.md) 做公开入口验收。
4. 生成文档变化运行 `pnpm docs:gen`，再运行 `pnpm docs:check`。
5. 导入或导出变化运行 `pnpm code:map`。
6. 交付前运行 `pnpm check` 和 `pnpm e2e`，报告实际结果与未运行项。
7. 提交标题使用英文小写类型和中文摘要，格式 `type(范围): 中文摘要`。类型限于 `feat`、`fix`、`perf`、`refactor`、`test`、`docs`、`build`、`ci`、`chore`、`style`、`revert`，范围可省略。历史中文类型只读保留，不再接受新提交。PR 标题只校验标题，新增提交（含合并提交）还必须有非空正文。规则只检查本次 PR 或推送的新增范围，不扫描历史。

拉取请求按下文的风险判定压缩合入。版本发布只走手动 `workflow_dispatch`，普通提交不会触发自动发布。手动 `workflow_dispatch` 在 `publish=true` 时会同时创建 GitHub 发布版本并发布到 npm，并使用仓库密钥 `NPM_TOKEN` 作为凭据。

版本发布以根 `package.json` 的 `version` 为版本源。每次准备发布前，先把 `package.json` 的 `version` 更新到 release preview 计算出的版本。持续集成会校验版本源，版本落后或偏离计划版本都会失败。发布工作流只校验版本源，不会回写 `package.json`。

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

先核对现状，再把需要维护者决定的行为、文案、交互和技术取舍集中确认一次。把确认结果写进[开发工单](.github/ISSUE_TEMPLATE/delivery.md)。有多项独立结果时按用户能验收的行为拆分，只标实际阻塞关系。复用已有规格，避免重复写同一份需求。

1. 每张工单使用独立 Git worktree 和分支。一份 PR 只实现一张工单，正文单独写一行 `Closes #编号`。工单的“验收标准”中每行写一项，例如 `- [ ] A1 关闭服务后出网次数为零`。
2. 先写期望结果和禁止后果，再从公开入口复现。独立验收要有自己的输入和预期。对于容易漏检的规则，故意改错实现，核对哪条断言能识别错误。
3. 按 [PR 模板](.github/PULL_REQUEST_TEMPLATE.md) 记录实际 head SHA、两项完成门的退出码、未测范围与回退方式。“验收证据”逐行列出已完成的标准编号与实际观察。每项附反引号标出的命令或文件、链接、代码行号或观察到的数量，例如 `- [x] A1 禁用和恢复后分别记录到 0 和 1 次请求`。提交变化后重新检查并更新正文。
4. 改动设置页或界面文案时，在隔离桌面宿主按同一视口完成操作，保存后刷新读回，检查适用的本地存储。若涉及数据库，仅查看隔离数据的相关字段。截图不得含登录信息、真实凭据或个人路径。将两份不同的真实桌面 PNG 随提交放入 `assets/acceptance/`，在正文单独写两行，替换示例中的 SHA 和文件名。

```markdown
![变更前](https://raw.githubusercontent.com/qikairo7/dsh-reach/<headSHA>/assets/acceptance/17-before.png)
![变更后](https://raw.githubusercontent.com/qikairo7/dsh-reach/<headSHA>/assets/acceptance/17-after.png)
```

`01. Checks` 的 `check` 会核对本仓开放工单、标准编号、修订和必需证据。缺项或工单无法读取时失败。界面变更还会核对当前 Git 对象中的截图格式和尺寸。独立验收人负责判断观察内容与截图是否真实支持结论。预览和 PR 文本均不授予执行权限。

### 独立子代理代码审查

代码审查由未参与实现的独立子代理完成，不再调用 OCR。审查者先读工单、规格、`AGENTS.md` 和真实 diff，再从公开入口核对实现与测试。审查者可以运行只读命令和测试，但不得编辑仓库、提交、推送或改变合并状态。

审查者把结论写入仓库外的 JSON，使用 `dsh-reach.code-review/v1`。记录必须绑定 `repository`、`number`、`baseSha`、`headSha`、`runId` 和 `attempt`，`reviewer.kind` 为 `subagent`，`reviewer.independent` 为 `true`。`decision` 只有 `pass` 才能进入合并。`files` 逐项覆盖 `git diff --name-status <baseSHA>...<headSHA>` 的全部路径，删除和重命名也要列出。`findings` 只能保留已解决意见，并写明修复和验证。`unreviewed` 必须为空。`commands` 至少包含退出 0 的 `pnpm check` 与 `pnpm e2e`，另列实际运行的专项测试。`limitations` 写明未覆盖范围，不能用未验证换取通过。

```json
{
  "schema": "dsh-reach.code-review/v1",
  "repository": "qikairo7/dsh-reach",
  "number": 26,
  "baseSha": "<baseSHA>",
  "headSha": "<headSHA>",
  "runId": 123,
  "attempt": 1,
  "reviewer": { "kind": "subagent", "independent": true, "id": "<审查者标识>" },
  "decision": "pass",
  "reviewedAt": "2026-12-23T04:00:00.000Z",
  "files": [{ "path": "src/routes.ts", "status": "reviewed" }],
  "findings": [],
  "unreviewed": [],
  "commands": [
    { "command": "pnpm check", "exitCode": 0 },
    { "command": "pnpm e2e", "exitCode": 0 }
  ],
  "limitations": []
}
```

合并入口会重新读取 PR、检查和 Artifact 身份，逐项核对审查记录。文件缺失、审查者不独立、意见未解决、命令未通过或范围不一致时停止合入。审查记录不替代独立验收，也不授予合并、发布或权限变更。

### 合入与复盘

独立子代理代码审查和独立验收通过且已有合并授权后，从与最新 `main` 一致的干净可信检出运行 `pnpm pr:merge <PR号> <已复核的完整 SHA>`。本地须有两个提交的 Git 对象。确认风险与证据后，已获授权的任务可由执行者追加 `--apply <仓库外的独立复核记录.json> <仓库外的子代理代码审查.json>` 发起压缩合并。该入口核对同仓、分支、当前提交、必过检查与线上工件，并校验审查记录覆盖全部改动。界面样式和展示文案按中风险处理，纯说明文档按低风险处理。其余路径包括工作流、钩子、迁移、权限、凭据、费用、发布、验证和未知文件交由维护者处理。只有当次明确委托才可代为处理高风险工单。不得绕过保护或强制合并。

独立复核人把只读产物中的 `identity` 字段平铺到本地 JSON，保留 `repository`、`number`、`headSha`、`baseSha`、`runId`、`attempt`，并写入 `reviewer` 和 `decision`。仅 `pass` 可进入合并。入口检查记录和修订是否一致，执行者负责确认复核人独立并且已获授权。检查缺失、被跳过或不成功时停止。

PR 必过检查在安装候选依赖前，从目标分支的固定提交构建证据校验器。正文使用可见 Markdown，关闭关键词只写在 PR 正文一次。CI 按工单核对编号与命令，解码两张同视口截图并比较像素。截图是否反映真实操作、记录是否符合规格由独立复核人判断。

合入后核对主线提交、工单状态和主线检查。工单完成或退回时，记录决定、实际证据、未测范围及原因。若同类错误在两个独立实例中出现，优先从结构、类型或自动检查消除。需要额外改动时另开一张工单和一份 PR，用过去的错误验证检查。只改一处文字可直接复用工单中的结论和检查结果。

### PR Artifacts

`01. Checks` 完成后，`04. PR Artifacts` 为 head 和 base 都在本仓的开放 PR 发布 [GitHub 原生 PR Artifacts](https://github.com/github/pr-artifacts-getting-started)。先看摘要，再按改动核对详情。

| 产物                  | 何时生成                               | 复核重点                                                       |
| --------------------- | -------------------------------------- | -------------------------------------------------------------- |
| Review Summary        | 每份同仓 PR                            | 当前提交、最新检查、验收记录、风险和未测范围                   |
| Visual Diff           | 设置页、界面文案或相关产品图片发生变化 | 同一桌面视口的真实截图，可分割、并排、叠加和按原尺寸查看       |
| Behavior Diff         | 运行逻辑、配置、脚本或工作流发生变化   | 各场景的前后结果、证据出处和验证方式                           |
| Code Tour             | 代码、测试或工程文件发生变化           | 按功能查看改动文件、关联测试和原始差异                         |
| PR Collision Detector | 同一目标分支有相关的在办 PR            | 共有路径、基线行范围及推断的功能关联。重合本身不能证明合并冲突 |

有行为变化时，在 PR 正文中按场景填写四列。状态可选 `真实观察`、`离线测试` 或 `未验证`。只写已经取得的证据，无法确认的内容在“未测范围”说明。未填写结构化场景时，行为页按验收记录或变更文件展示能核对的内容。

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

本节只约束 Agent。通用贡献者按上文流程提交，新增提交与 PR 标题同样接受上述机器校验。

1. 既有和并发改动归用户并保持原样。冲突时停下并报告路径。
2. 本地提交、禁止空提交与推送授权遵循根 [AGENTS.md](AGENTS.md)。
3. 按项目标准编写代码和文档，与现有编码和文档风格保持一致。
4. 提交前自查代码、提交说明、文档和 bug 报告，审阅最终 `git diff` 并按风险验证。失败或缺必需证据时不报告完成。
5. 彻底理解全部改动，能解释自己修改的每一行代码，能深入讨论自己评论过的 issue。
6. 在 bug 报告和修复中说明重要性与真实影响，写清影响范围、是否影响真实用户与项目，不写假设问题。并非所有 issue 都值得修复。
7. 只暂存本任务文件或单个 hunk。复核 `git diff --cached`。标题使用英文小写类型和中文摘要，格式和类型词表见上文，摘要写具体。历史中文类型只读保留，新提交不再使用；历史提交保持原样不动。同类修复统一范围。不加署名行。提交说明的 body 不能为空，开头用一两句写清改了什么、为什么、影响谁，摘要最好手写。
8. 旧授权无效。合回 `main` 前在临时分支整理为一条或少量有意义的提交。未经明确要求不 `amend`，不改写历史，不擅自合并。
9. 编排者只清理本任务及其子代理创建的 worktree 与专属分支。已合入即移除。未合入时先提交归属明确的改动。创建并核实 `archive/<worktree-name>` 标签后再移除。移除前删除本任务生成的构建产物和临时文件。用户分支与原目录不动。归属不明或冲突未定时保留并报告路径与原因。
10. 最终回复列出提交哈希、实际运行项与跳过项。

## 报告问题

- Bug 使用 [Bug 报告模板](https://github.com/qikairo7/dsh-reach/issues/new?template=bug_report.yml)。
- 功能请求使用 [功能请求模板](https://github.com/qikairo7/dsh-reach/issues/new?template=feature_request.yml)。
- 安全问题按[漏洞报告](.github/SECURITY.md)走私密渠道，不要开公开 issue。

不要把真实 Key、Cookie、会话文件或个人路径写进代码、夹具、截图和 PR。

## 项目约定

- 保留宿主的 `web_search` 与 `web_fetch`。
- 自动路由可使用已启用服务的账户。配置 Key 后直接请求官方接口，费用由服务商按套餐计算。没有 Key 时只用支持匿名访问的通道。
- 抓取优先尝试已启用的直连。云端抓取遵循每家服务与抓取能力开关。私网、带查询或片段的链接、登录页和验证页不得借回退绕过限制。
- 代码不写注释。新行为从公开入口验证。
- 文档生成区不手改。代码地图、字段表和出网主机表由脚本生成。
- 改品牌名、设置页名称或再分发说明时，读 [商标与归属](.github/TRADEMARKS.md)。
