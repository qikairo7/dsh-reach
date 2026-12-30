### 参与贡献

感谢为 DSH-Reach 贡献问题反馈、功能建议和代码。本文说明反馈渠道、开发环境、工程规则与合并发布边界。

- 使用者安装与配置说明：[`README.md`](./README.md)（英文见 [`README.en.md`](./README.en.md)）。
- 编码代理工作约定：[`AGENTS.md`](./AGENTS.md)。
- 配置键名、默认值与取值范围：[`docs/configuration.md`](./docs/configuration.md)（英文见 [`docs/configuration.en.md`](./docs/configuration.en.md)）。

#### 反馈问题与安全漏洞报告

##### 普通问题与建议

普通缺陷、功能请求或使用咨询通过 [GitHub Issues](https://github.com/qikairo7/dsh-reach/issues) 提交。请按类型选用 [`.github/ISSUE_TEMPLATE`](./.github/ISSUE_TEMPLATE) 中的模板，并按模板字段填写环境版本、复现步骤或背景信息。是否开放空白 Issue 以及模板配置以 [`config.yml`](./.github/ISSUE_TEMPLATE/config.yml) 为准。

提交前注意：

- 日志、截图或配置中不要包含真实 Key、Cookie、会话文件或个人隐私路径，粘贴前先脱敏。
- 配置键名、默认值和取值范围见[配置字段](./docs/configuration.md)，使用场景和策略见 [Wiki 配置指南](https://github.com/qikairo7/dsh-reach/wiki/Configuration)。
- 若文档与运行结果不符，请在 Issue 中附上版本和复现步骤。

##### 安全漏洞私密报告

安全漏洞细节、绕过复现或凭据泄漏线索一律走私密渠道，不要发公开 Issue，也不要在公开评论或提交里贴复现样本。

1. 阅读 [`.github/SECURITY.md`](./.github/SECURITY.md) 确认报告范围、报告内容与后续处理约定。
2. 通过 GitHub Security Advisories 的 [Report a vulnerability](https://github.com/qikairo7/dsh-reach/security/advisories/new) 私密入口提交报告。
3. 只附最小复现片段，不放真实 Key、会话记录或账号信息。

如果私密入口不可用，不要改发公开 Issue，等私密渠道恢复后再报。项目不对外承诺响应时间。

#### 开发环境

开发和完整验收使用 [`.node-version`](./.node-version) 指定的 Node.js 版本，与 CI 保持一致。通过 Corepack 使用 [`package.json`](./package.json) 中 `packageManager` 指定的 pnpm 版本。

本地完整验收需要将 [AEL 0.3.0](https://github.com/0xff-ai/ael/releases/tag/v0.3.0) 加入 `PATH`。`pnpm check` 包含 `pnpm check:ael`。如果已有验证器的签名发生变化，请先核对 [绑定清单](./.ael/ael.pins)。新增场景优先写入独立的 E2E 文件。

`engines.node` 描述用户运行插件的兼容范围。构建和 E2E 工具对 Node.js 的要求更高。升级工具时，先核对工具的版本要求，再同步检查本地开发版本和 CI。

克隆并安装依赖：

```bash
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
```

本地运行 `desktop` target 或完整 `pnpm e2e` 还需要可用的 Chromium 以及 [`package.json`](./package.json) `devDependencies` 中对应版本的 `@deepseek-ai/dsh-web`。缺少浏览器依赖时可运行 `pnpm exec e2e-web install chromium --with-deps` 安装。CI 的安装与缓存方式见 [`.github/workflows/e2e-agent.yml`](./.github/workflows/e2e-agent.yml)。

#### 仓库工程规则

##### 代码与约束事实源

- 代码事实源：实现行为以 [`src/`](./src) 为唯一事实源，生成文档与源码不一致时以源码为准并修正文档。
- AEL 约束：「必须遵守什么」由 [`.ael/`](./.ael) 与可执行检查声明。改动文件前先运行 `ael contract <文件>` 查看组件边界、invariant 与绑定验证器；改完后运行 `ael check --allow-spec-edit`，要求 0 errors。CI 中的 AEL 检查见 [`.github/workflows/check.yml`](./.github/workflows/check.yml)。
- Pin 变更规则：规格、锚点签名或验证器绑定确实需要变化时，先审阅 `ael pin` 的 diff 再更新 [`.ael/ael.pins`](./.ael/ael.pins)。pin 更新只用于记录已审阅的契约演进，不得用来放宽 invariant 或绕过失败检查。

##### 零注释与白名单

- 源码、脚本、测试、配置与工作流保持 0 注释，不写行注释、块注释、`eslint-disable` 或 YAML 注释。扫描范围与豁免以 [`scripts/check-no-comments.ts`](./scripts/check-no-comments.ts) 为准。
- 运行 `pnpm check:comments`，必须 exit 0。
- 仓库文件白名单与源码依赖边界由 [`scripts/check-standards.ts`](./scripts/check-standards.ts) 检查，新增文件或目录前先核对其允许范围。

##### 搜索与抓取的职责边界

站点适配、来源协作、并行开发边界及验收入口见[原生网页工具的站点路由与验收](./docs/native-web.md)。

插件按确定的规则选择来源和回退，检查地址、隐私与出网权限，提取正文和结构。章节、段落和图表的定位必须能在原文中核实。复用已有证据时遵守请求隔离和缓存限制，分别记录实际请求次数与各来源用量。

宿主模型理解用户意图，判断还缺哪些事实、是否需要交叉核实以及何时结束研究。回答时区分原文事实与推断，将每项结论对应到能支撑它的具体出处。

##### 如何评估搜索和抓取改进

先检索成熟开源项目，核对官方文档、迁移说明、实际源码和许可，再决定复用、适配或自行实现。在隔离的 DSH Web 中用相同问题、来源配置和缓存条件对比改动前后的表现。记录样本量、版本和无法控制的差异，缺失数据标为未知。

1. 材料质量。用同一批新闻、博客和中文长文对比 Readability 与现有提取结果。对照原文核对事实、发布时间、链接和图表，记录遗漏与无关内容。
2. 定位与续读。逐项打开引用链接，核对版本、章节、段落或表格。分别记录定位错误、原文不足以支持结论和模型引用错误。
3. 重复阅读。按整轮任务区分新增事实、独立核验、重复材料和无效调用。分别统计原文下载次数、重复交付的内容量与模型输入用量，核对跨轮隔离和禁存响应。
4. 请求表现。按来源和操作记录有效结果比例、完整耗时中位数、慢请求和实际用量。区分来源报告的费用、点数与估算值，不能用请求次数替代账单。
5. 维护成本。列出新增的依赖、权限、出网请求和验证工作，以及可以移除的自维护代码。用前四项的实测变化说明取舍，收益不明确时保留更简单的方案。

保留现有日、月额度机制。优先将渲染额度用于直连未取得正文的动态页面，将高质量搜索额度用于寻找权威出处和跨来源核实。调整额度比例或引入动态调度前，先比较相同任务的证据增量、引用质量和调用成本。

##### 维护文档

配置字段参考页由 [`scripts/config-reference.ts`](./scripts/config-reference.ts) 根据设置定义、设置分组与界面文案生成，产物位于 [`docs/`](./docs/)。修改设置定义或界面文案后，运行 `pnpm docs:generate` 重新生成中英文配置页，并将生成结果与源码放在同一个 PR 中提交。生成文件会被覆盖，请勿手工编辑。

使用教程和排障说明见 [Wiki](https://github.com/qikairo7/dsh-reach/wiki)。设计取舍记录在对应 PR，重要决策可从 Wiki Decisions 链回原始讨论。需求可以简述触发条件和预期结果。实现细节从代码提取，新增约定应附可执行检查或能独立复核的证据。

宿主兼容基线、新目标和 DSH 包清单统一记录在 [`config/compatibility.ts`](./config/compatibility.ts)，版本矩阵与验收状态见 [`docs/compatibility.md`](./docs/compatibility.md)。修改兼容范围、基线或目标版本后，同步更新 [`package.json`](./package.json)、双语 README 安装要求与兼容性文档，并运行 `node scripts/check-compatibility.ts` 检查漂移。CI 可通过 `node scripts/check-compatibility.ts --matrix` 获取目标版本字符串数组 JSON。

修改兼容范围或凭据槽位上限后，同样运行 `pnpm docs:generate`。生成器会同步双语 README 中的安装要求和依赖说明。

[依赖说明](./docs/dependencies.md)列出直接依赖的用途、许可和版本。新增或移除包时，同步更新[用途说明](./scripts/dependency-reference.ts)。更新锁文件并安装依赖后，运行 `pnpm docs:generate`，检查版本和许可证变化。

直接依赖的声明范围以 [package.json](./package.json) 为准，实际解析版本以 [pnpm-lock.yaml](./pnpm-lock.yaml) 为准。移植源码升级前，逐项比较上游改动，核对安全边界、额外请求和凭据使用行为。只在实际采用新代码后更新移植来源版本。

移植代码、变更运行依赖或宿主接口时，人工复核[第三方声明](./.github/THIRD_PARTY_NOTICES.md)中的上游版本、版权、许可原文和实际用途。生成器不会改写这份随包分发的声明。

修改 Wiki 后，在主仓库运行 `pnpm check:wiki <Wiki 克隆目录>`。如果预设主机变更，用 `node scripts/check-wiki.ts --hosts` 生成清单，更新 [Safety](https://github.com/qikairo7/dsh-reach/wiki/Safety) 后复查。[Wiki 工作流](./.github/workflows/wiki.yml) 独立检查已发布页面。安装示例会核对命令、包名和配置作用域。使用场景、安全说明与排障建议仍需对照实际操作复核。

用 `node scripts/check-wiki.ts --pr <PR 正文文件>` 检查标题和分组。在 GitHub 预览中确认标题没有底线、段落便于阅读、链接能到达预期位置。

运行 `pnpm docs:preview` 可校验配置页并生成本地 HTML 阅读版，输出位置与页面范围见 [`scripts/docs-preview.ts`](./scripts/docs-preview.ts)。

`pnpm check:readme` 检查双语 README、配置页和依赖说明，并核对第三方声明中的运行依赖与宿主依赖。[`tests/docs-links.e2e.ts`](./tests/docs-links.e2e.ts) 检查文档的本地链接、锚点与图片。

##### 归档与恢复

在完整克隆中运行以下命令。先确认当前分支是要保留的主线，另行准备 Wiki 的完整克隆。Git 归档只包含当前分支和标签所指向的已提交历史。省略 Wiki 目录时只归档主仓库。GitHub 记录需要已登录的 `gh` 和读取权限。

```bash
mkdir -p tmp/backup
pnpm --silent topology > tmp/backup/topology.json
pnpm archive:history capture tmp/backup/history "${WIKI_DIR:?请先设置 Wiki 完整克隆目录}"
pnpm archive:forge capture --out tmp/backup/forge.json
pnpm archive:forge verify --in tmp/backup/forge.json
pnpm archive:history restore tmp/backup/history tmp/recovered-git
pnpm archive:forge restore --in tmp/backup/forge.json --out tmp/recovered-forge
```

恢复时使用新目录，核对裸仓库的提交和标签。Git 备份与决策摘要分开保管。打开 `INDEX.md` 或检索 `search-index.json`，按仓库、PR 和提交回查原始决策。主题来自关键词匹配，审批以结构化 Review 状态为准。合并前的提交可能不在主线历史中。

只归档脱敏决策摘要。原始讨论、工具轨迹和凭据不进入决策档案。恢复过程不向 GitHub 写入。核对 `gaps` 中的缺项，在受控位置另存校验值和恢复工具。校验值只能发现内容变化，不能证明来源。

##### <a name="验证方式：e2e-一选到底"></a>验证方式：E2E 一选到底

所有行为验证都通过 `e2e` 包写在 `tests/**/*.e2e.ts` 中（文件范围与目标平台见 [`e2e.config.ts`](./e2e.config.ts)）。

- 只断言公开入口的外部可观察行为与安全不变量（例如工具契约、HTTP 出网行为、宿主插件注册与设置页交互结果）。
- 预期从需求独立推导，可配合已知正确样本与属性约束。不写绑定内部私有函数拆法的白盒单测，也不写把 YAML 或配置表抄一遍再比对的镜像断言。

按验证范围选择 target 或命令：

```bash
pnpm e2e --target logic --fast <测试文件>
pnpm e2e --target desktop --fast
pnpm e2e
```

前两条命令只用于局部快速反馈。`--fast` 同时关闭服务端、浏览器覆盖率采集和覆盖率门槛，保留网络 fixture 与意外出网拒绝；`--no-coverage-gate` 只关闭门槛，仍采集覆盖率。两者都不代表通过正式验收。完整验收运行 `pnpm e2e`，保持全量与覆盖率门槛开启。target、并行、参数转发与增量筛选逻辑见 [`scripts/e2e-run.ts`](./scripts/e2e-run.ts) 和 [`e2e.config.ts`](./e2e.config.ts)。

本地提交前先运行 `pnpm check`；逻辑改动同时运行对应 logic E2E，界面或宿主链路改动运行 `pnpm e2e` 中的对应场景。`pnpm check` 包含的子检查以 [`package.json`](./package.json) 的 `scripts` 为准。

修改 Markdown 后运行 `pnpm format:check`，需要格式化单个文件时运行 `pnpm exec prettier --write <文件>`（格式配置见 [`package.json`](./package.json)）。中文正文保持一段一行不硬换行，中文与英文、数字之间留半角空格，引号使用「」。

`pnpm check` 默认以两项并发运行互不共享写入的检查，保留 `compile` 到 `package` 的依赖和全部检查项；可通过 `DSH_VERIFICATION_CONCURRENCY` 在 `1` 到 `16` 范围内调整。Prettier 校验使用基于内容的缓存，缓存只影响耗时，不改变通过条件。`pnpm dev:doctor` 检查 `.node-version` 的精确 Node.js 版本、pnpm 与本地工具，避免与 pnpm 内置 `doctor` 命令冲突。`pnpm check`、`pnpm quick` 和 `pnpm e2e` 自动使用已安装的匹配运行时，不修改全局 PATH；其他命令可用 `pnpm dev:run <命令及参数>` 选择相同运行时。

设置 `DSH_TASK_TELEMETRY=1` 可开启重型任务遥测，记录追加到 `.e2e/task-telemetry.jsonl`。该文件默认关闭且不参与门禁，只保存匿名工作树标识、Git 修订、事件时间、排队时长、执行时长、结果和资源快照，不保存原始路径或凭据。E2E 的 `lock-conflict` 表示工作树锁冲突，本地验证的 `queueMs` 表示从本次验证调度开始到检查启动的等待，`durationMs` 表示检查执行时长；遥测写入失败只告警，不改变验证或锁行为。

完整 E2E 按历史耗时分配桌面分片，服务端逻辑测试使用原生耗时记录调度，logic target 默认使用两个 worker。单个运行以 `.e2e/runner.lock` 保护，同一工作树不能同时运行两次包装脚本。默认在 `.e2e/run/verification.json` 记录运行状态、覆盖率和输入摘要；指定 `--output` 时，目录必须位于当前工作区的 `.e2e` 下，元数据随报告保存。摘要包含实际参与本地配置的 `.env` 和 `.env.e2e.local`，只记录摘要，不复制其内容。输入在运行期间发生变化时结果无效。

新运行启动时，旧的成功证据立即失效。普通取消会停止测试子进程并收尾；若宿主正在启动，则等待有界启动阶段结束后清理。强制结束进程后，运行中标记不能作为通过证据，锁也不会被其他运行自动抢占。重试前应核对锁中 PID、相关实例及产物归属，仅清理已确认失效的本次资源。覆盖率导出、宿主收尾或原生报告合并失败时，整体校验仍失败。

开发打包在同一工作区串行执行，按输入内容复用完整校验的不可变 tarball；格式校验与打包缓存都不改变通过条件。`--fast` 结果不能作为完整覆盖率证据，正式发布仍重新构建并校验候选包。

##### 三道护栏与红绿证伪

项目依靠三道确定性护栏保证质量，背景见 Wiki [Decisions](https://github.com/qikairo7/dsh-reach/wiki/Decisions)：

1. 工程标准、AEL 与 TLA-ts：静态检查、组件契约与形式化模型共同约束架构边界和关键状态不变量。`pnpm check:tla` 单独运行模型检查，模型范围、状态上界与故障注入反例以 [`scripts/check-tla.ts`](./scripts/check-tla.ts)、[`scripts/check-review-model.ts`](./scripts/check-review-model.ts) 和 [`scripts/tla/`](./scripts/tla/) 为准。形式化模型不替代真实网络、计费或发布验收。
2. 覆盖率棘轮：覆盖率阈值以 [`config/coverage.ts`](./config/coverage.ts) 为唯一事实源，只升不降，也不得通过下调阈值或滥用 `--no-coverage-gate` 放行改动。
3. E2E 行为验收以公开入口为准。冒烟用例始终执行，增量选择见 [E2E 入口](./scripts/e2e-run.ts)。

审查与缺陷修复采用红绿证伪：

1. 缺陷怀疑先写成最小测试或最小复现，在未修改代码（或被审 head）上稳定失败（红）。复现不出来的怀疑只作建议，不阻塞合入。
2. 修复后运行同一用例确认转绿（绿），并保留在 `tests/` 作为回归测试。
3. 审查以可复现证据为准。不得为通过检查删除断言、跳过测试、压制错误或滥用 ignore。

#### 提 PR、风险分级与合并

提交前先运行 `git status` 核对工作树，只暂存本次改动文件。按 [PR 模板](./.github/PULL_REQUEST_TEMPLATE.md) 说明问题、行为变化、范围、方案取舍、影响与回滚办法，附上实际验证结果和未测范围。commit、PR、Issue 与 release notes 不加 AI 署名，不包含密钥、个人隐私路径或内部标识。

##### PR 风险与自动合并

[风险分类器](./scripts/green-zone.ts)决定验证范围。普通变更需要独立回归审查。代码变更还需要行为验收。敏感变更增加独立安全审查和全量 E2E。分类通过只表示已确定验证范围。具体部署、复核与恢复见[工程标准](./docs/engineering.md)。

常用的本地与只读诊断命令：

```bash
pnpm check:incremental
pnpm check:incremental <base-sha> <head-sha>
pnpm review:quality <base-sha>
pnpm review:clean <base-sha>
pnpm review:ci <owner/repo> <run-id>
```

使用说明与边界：

- `check:incremental` 不带参数时检查工作区相对 HEAD 的新增问题；比较两个提交时传入完整 SHA，从共同祖先计算差异。实现见 [`scripts/pr-review/quality.ts`](./scripts/pr-review/quality.ts)。
- `review:quality` 仅供显式回放旧版 Jev 评分。会调用外部模型，需事先确认费用。
- `review:clean` 只在干净的绿区检出上运行，仅处理语法树确认的局部冗余清理，且需通过审查模型判定。执行后必须检查 `git diff` 并重新运行门禁。CI 只产出清理补丁，不回写分支。
- `review:ci` 只读诊断已结束的 CI 运行（见 [`scripts/pr-review/diagnose.ts`](./scripts/pr-review/diagnose.ts)）。日志中首个可识别错误是排查起点，跳过测试或重试成功不能证明回归已修复。

##### 本地增量筛选与桌面诊断

`pnpm e2e --target logic --changed-since HEAD --fast` 只用于本地快速反馈。默认筛选保留冒烟测试，不调用模型。使用 `pnpm exec e2e list` 核对场景。

旧版 Jev 筛选仅在显式设置 `DSH_JEV_REPLAY=1` 并提供凭据时启用，可能产生费用。

桌面失败后，先查看 `.e2e/run/report.html`，再从项目根目录运行 `node scripts/e2e-inspect.ts`。等到显示 `MCP ready` 后，向 E2E MCP 的 `open_session` 传入本项目的配置文件绝对路径、目标 `desktop` 和失败用例的注册位置（例如 `tests/settings.e2e.ts:5`）。通过 `observe`、`tap` 检查重跑后的现场。调用 `close_session` 后在终端按回车停止宿主。宿主最多保留 10 分钟。默认端口为 `19317`，可用 `DSH_E2E_INSPECT_PORT` 指定其他空闲端口。录制和回放必须使用相同端口。请勿同时运行其他桌面验收。

智能体验收只使用隔离宿主。保留上述终端，在另一 Git Bash 终端运行以下命令。首次运行需要本地 `.env.e2e.local` 中的 `E2E_MAGPIE_PORT` 和 `E2E_MAGPIE_MODEL`，以及进程中的 `MAGPIE_API_KEY`。录制会将脱敏后的页面观察交给配置的模型，可能消耗额度。不要在个人登录页面执行。

```bash
DSH_E2E_AGENT=record pnpm exec e2e run tests/reading-journey.e2e.ts \
  --target desktop --tag agent-journey --workers 1
DSH_E2E_AGENT=replay pnpm exec e2e run tests/reading-journey.e2e.ts \
  --target desktop --tag agent-journey --workers 1
```

录制执行 `agent.act`、定位器断言和 `agent.assert`。操作缓存保存在本机 `.e2e/cache`。回放仅执行缓存操作与定位器断言，禁用模型请求，缓存失效时需主动重新录制。默认全量验收不包含这个可选场景。

##### 复核审查规则

独立审查由可信主线校验签名、范围和评估结果。PR、基线、提交或策略不匹配时拒绝合并。CI 失败后用 `pnpm review:ci` 核对运行编号、尝试次数和提交。

以下命令仅用于复核历史 Jev 评分。请将历史评分与当前签名审查结果分开统计。

```bash
mkdir -p tmp
pnpm --silent review:calibrate replay "$(git rev-parse HEAD)" > tmp/scores.json
pnpm --silent review:calibrate report tmp/scores.json tmp/feedback.json
```

回放会调用付费服务。报告可离线生成。反馈文件是 JSON 数组，每项记录合入提交 `sha`、是否回归 `regression`、复现或反证 `evidence`，可选填实测复核耗时 `minutes`。证据不足时省略该项，不能把已合并当作没有回归。先独立核对证据，再与模型评分比较。回放报告不会改写策略。

独立维护者可以在对应提交的 GitHub Review 首行写 `DSH-Reach: regression` 或 `DSH-Reach: no-regression`，下一行提供复现或反证。通过 `pnpm review:observe <owner/repo> <绿区运行编号>` 核对决策与反馈。工作流只归档候选证据，结论冲突、作者自评或缺少独立证据时保留未知。

`pnpm review:feedback record <decision.json> <outcome.json>` 只接受历史 Jev 格式。当前签名审查的独立反馈单独归档，不换算成 Jev 分数。

##### PR 审查产物卡片与纯文档快路径

- PR 审查卡片与汇总评论由 [`.github/workflows/pr-review.yml`](./.github/workflows/pr-review.yml) 和 [`scripts/pr-review/run.ts`](./scripts/pr-review/run.ts) 生成与维护，卡片种类与展示内容以渲染脚本为准。
- 仅修改指定文档且未加 `all-tests` 标签的 PR，`agent-e2e` 会跳过桌面环境安装并只运行 `logic` 测试。纯文档范围见[风险分类器](./scripts/green-zone.ts)，`all-tests` 标签处理与回退行为以 [`.github/workflows/e2e-agent.yml`](./.github/workflows/e2e-agent.yml) 为准。

##### 敏感变更

[风险分类器](./scripts/green-zone.ts)覆盖计费、凭据、出网、持久状态、门禁和发布等路径。可以用以下命令检查路径列表。

```bash
node scripts/green-zone.ts <paths.json> --explain
```

涉及敏感变更时，提交者和独立审查者分别完成以下工作。

1. 在 PR 描述中写清影响面、回滚办法和专项验证证据（含影响到的安全不变量与测试）。
2. 独立审查者核对权限变化、失败后果、防护和未读范围，检查同一输入在两个版本的表现。
3. 可信主线复核独立签名、最新提交、必过检查和全量验收，全部通过后自动合并。任何证据缺失都暂停合并。

#### 正式发布（npm 与 GitHub Release）

正式 npm 发布与 GitHub Release 使用手动触发的 [`.github/workflows/publish.yml`](./.github/workflows/publish.yml) 工作流，发布计划与恢复判定见 [`scripts/publish-release.ts`](./scripts/publish-release.ts) 和 [`scripts/release-recovery.ts`](./scripts/release-recovery.ts)。

- 先跑 dry-run：在 `main` 上手动触发工作流，保持 `publish=false`（默认值）与 `verify_only=false`。dry-run 核对目标提交与既有 CI 运行记录，执行构建、发布计划计算、打包与冒烟检查，但不写入正式发布。
- 正式发布须维护者当次明确批准：审核 dry-run 结果后，重新在 `main` 触发并显式传入 `publish=true`，必要时还需通过 GitHub `publish` environment 审批。`publish` 输入不会由代码改动自动开启。
- 可恢复与一致性校验：npm 与 GitHub Release 的发布顺序、同版本 tarball 比对、断点恢复及最终产物一致性核对逻辑以 [`publish.yml`](./.github/workflows/publish.yml)、[`scripts/publish-release.ts`](./scripts/publish-release.ts) 与 [`scripts/verify-published.ts`](./scripts/verify-published.ts) 为准。
- 只核对已发布版本而不重新发布时，在 `main` 手动触发并传入 `verify_only=true`。

开发态 `package.json` 的 `version` 不要求每次 PR 手工递增。发布版本号由发布脚本按提交范围计算并与 tag 绑定（见 [`scripts/release-notes.ts`](./scripts/release-notes.ts) 与 Wiki Decisions）。README 不声明开发版本，已发布版本以 npm 徽章和 GitHub Release 为准。
