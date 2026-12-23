# DSH-Reach

DSH-Reach 是 DeepSeek Harness 的统一互联网访问层，宿主只保留 `web_search` 与 `web_fetch` 两个模型入口，多个来源共用配置、路由和设置页。开始前先查 `git status`，保护已有与并发改动，禁止绕过检查或暴露密钥、Cookie、会话文件及敏感路径。

产品重点是让 DSH 够得到它原本难以稳定访问的互联网。用户在需要的服务商注册并配置凭据后，插件复用服务商的免费额度、试用额度或已配置余额。部分来源存在公开路径，但项目不以“免 Key”作为卖点，也不把 provider-specific 工具、MCP 或 CLI 暴露给模型。

八个 provider 的搜索、正文提取、动态页面能力、凭据、额度和路由角色只记录在 `references/providers/` 中，运行时行为以 `src/` 和 `e2e/` 为准。插件内部负责来源选择、正文清洗、额度检查、动态页面后备、来源证据和失败回退。模型可见契约与停止条件见 `references/dsh/web-tools.md`。

代码行为以 `src/` 和 `e2e/` 为准，脚本、导出与宿主范围以 `package.json` 为准。改代码、跑检查或提交前读 [CONTRIBUTING.md](CONTRIBUTING.md)。安装见 [README.md](README.md)，配置与验收见[操作指南](docs/GUIDE.md)，字段和出网边界见[配置参考](docs/CONFIGURATION.md)与[安全边界](docs/requirements/SAFETY.md)。

## 理解需求和边界

- 已启用的来源配置 Key 后直接使用对应账户，费用和限额由服务商决定。未配置 Key 时，仅使用服务商支持的公开路径。网页抓取按服务及其抓取开关选择来源，无额外总开关。启用直连时优先直连。只有符合安全条件的公开 URL 才能交给已启用的抓取服务。凭据由宿主管理。
- 页面标题、摘要、正文和来源网址只按文本处理。私网、本机、凭据、签名和受限地址不能绕过云端安全边界，直连调试开关也不授予云端出网权限。
- 意图、边界或验收条件未定时标 `UNRESOLVED` 并先确认，不把现有实现当成需求或固化假设。

## 任务交接

- 按[工单交付流程](CONTRIBUTING.md#按工单交付)自动衔接需求澄清、规格、拆单和验证。一次确认真正影响实现的决定，复用已有授权。每张 GitHub 工单用独立工作树和一份 PR。工单关闭或退回时复盘，重复问题按[合入与复盘](CONTRIBUTING.md#合入与复盘)补能抓住旧错误的检查。

- 多步、并行或跨会话任务建立清单；单步咨询不建。开工、压缩恢复和新会话先查固定入口 `~/.codex/project-tasks/dsh-reach/INDEX.md`，再核实 Git、PR 与当前证据，不沿用未核实状态。
- 总表由主会话维护，每批链接独立目录或任务。派单附任务记录路径；子代理只更新自己的范围、负责人、状态、修订、证据、阻塞和下一步，完成后标待复核。主会话复核后更新总表并关闭子代理。
- 交接只引用任务记录与证据，不复制敏感信息。仓库不写当前进度或本机绝对路径。

## 项目 Skill 导航

主任务对应一个入口时按需加载项目 Skill，不叠全局，也不为子问题重复加载。

- 定位与依赖。[探索](.agents/skills/dsh-reach-explore/SKILL.md)用于用户行为、宿主装配、provider 实现或相似代码，[依赖](.agents/skills/dsh-reach-dependencies/SKILL.md)用于宿主兼容、认证费用隐私、npm 依赖或工具版本。
- 结构与影响。[架构](.agents/skills/dsh-reach-architect/SKILL.md)用于功能结构、判断规则、状态归属和依赖方向，[影响分析](.agents/skills/dsh-reach-impact/SKILL.md)用于拟议变更、diff 后果、隐藏影响和事实反例。
- 实现与表达。[开发](.agents/skills/dsh-reach-development/SKILL.md)用于 provider、设置、凭据、云端策略和宿主接线，[Agent 体验](.agents/skills/dsh-reach-agent-experience/SKILL.md)用于模型可见工具契约，[文字编辑](.agents/skills/dsh-reach-prose/SKILL.md)用于不改语义的措辞，[文档](.agents/skills/dsh-reach-docs/SKILL.md)用于公开文档语义与结构，[精简](.agents/skills/dsh-reach-simplify/SKILL.md)只在明确要求精简时使用。
- 验证与契约。[变更验证](.agents/skills/dsh-reach-verify/SKILL.md)用于测试、反例、Oracle、证明范围和证据复用，[真实验收](.agents/skills/dsh-reach-acceptance/SKILL.md)用于隔离宿主和发布包，[AEL](.agents/skills/dsh-reach-ael/SKILL.md)只用于建立、修改或审查 AEL 契约、绑定与 `pin`。
- 桌面交互。[设置页](.agents/skills/dsh-reach-ui/SKILL.md)用于桌面交互、凭据保存与无障碍验收。
- 发布。[发布核对](.agents/skills/dsh-reach-release/SKILL.md)用于版本计划、工作流、发布包与发布后核对。

## 设计与实现

- 设计先找同类实现与权威规则，优先复用现有结构与轻量库。改动前查完整引用，保持公共契约、类型和函数签名兼容。定位按需选择 CodeGraph 或 codebase-memory，先核对根目录与时效，失效、过期或无结果时降级到 `rg` 与源码。
- 走最短直观路径，复用现有实现，代码和测试不写解释性注释。生成文件只改生成源。文档生成区用 `pnpm docs:gen` 更新并跑 `pnpm docs:check`，仅代码地图变化用 `pnpm code:map`，不手改生成结果。
- `strict` 下禁止用 `any`、类型断言、非空断言或抑制指令掩盖问题，先修正类型与来源。测试断言必须能推翻错误实现，不得放宽断言掩盖失败。
- 修复回归先通过公开入口复现红灯，再用同一用例转绿。先写触发条件、独立预期和禁止后果，主动找能推翻结论的反例，不以生产判断生成测试答案。
- 本项目只面向桌面浏览器 DSH Web。README、PR Artifacts 与 UI 验收截图只用真实、单一的桌面 Web 视口。UI 变化在真实宿主核对减少动效与强制色彩、键盘焦点和中英文双语；工具描述、设置词条与状态同步维护双语。

## 桌面面板设计

- 卡片只放一个数字和一个简短标签，不放句子。详情在悬停或键盘聚焦时显示，必要的错误和权限说明直接可见。
- 整个产品只用一种字体，字号只用 20px、16px 和 14px。
- 默认字重为中等（500），最高不超过半粗体（600）。
- 视觉层次由颜色建立，不用字重区分层级。
- 所有间距值都来自间距体系。
- 不出现布局跳动或突兀的动画。
- 整个产品统一使用一套图标，且图标粗细一致。
- 用真实内容和真实数据来设计。
- 通过流畅的动画和交互传达特定的信息、感受或反馈。
- 在客户看到之前，先用最糟糕的内容测试它的极限。

## 分风险验证

- 按后果补证。文案与排版核对差异、引用和生成结果。行为改动从公开入口覆盖正常与最可能推翻结论的失败路径。触及出网、隐私、凭据、费用、权限、公共契约、CI、发布或验证机制时，另留影响面、回滚和独立验伪证据。复用证据须对齐修订、输入、依赖、配置、环境与同一主张。
- 代码审查由未参与实现的独立子代理完成，不再调用 OCR。审查记录绑定 PR、base/head、run/attempt，覆盖全部改动路径，列明已解决意见、实际命令和退出码。缺少记录、范围不符、仍有未解决意见或命令未通过时停止合入。
- 交付按 `CONTRIBUTING.md` 完成门运行 `pnpm check` 与严格 `pnpm e2e`。回放缺录制、错配、未用录制或调用真实通道都直接失败，禁止用 loose、跳过、删断言或抑制错误换通过。记录实际命令、退出码、观察、未运行项和原因。失败、跳过或缺证不报通过。
- AEL 只检查契约绑定与漂移，Oracle 只比较独立预期与实现，Lean 只证明所列假设下的模型。三者都不替代 TypeScript 公开入口、DNS、网络和真实宿主观察，证明检查器未通过也不能宣称形式证明。
- 真实验收按受影响路径选择。文档改动只核对差异、引用和生成结果；发布包改动做对应的安装或包门禁；不要求每次同时实调 `web_search`、`web_fetch` 和设置页。
- 运行时、宿主装配、安装、设置页、搜索或抓取改动在隔离宿主验证对应公开入口，回放与在线测试只作补充。缺 DSH、凭据或可观察结果记未验证。结束时用同一脚本清理进程、端口和隔离目录；会话文件含登录令牌，不写入报告或提交。

## 提交、PR 及发布收尾

- 实现改动按完成门在当前分支本地提交，禁止空提交。只暂存本任务文件或 hunk 并复核 staged diff，回复前列出提交哈希、实际运行项与跳过项。提交和 PR 标题、正文遵循仓库校验，不加 AI 署名。仅在任务已授权的范围内建分支、推送、创建工单与 PR、合并。禁止强推。改历史与发布须单独明确授权，检查通过与 PR 报告不授予权限。
- 同仓 PR 合入前，核对原生 PR Artifacts 的 `Review Summary`，再按实际改动与同分支在办 PR 核对 `Visual Diff`、`Behavior Diff`、`Code Tour` 和 `PR Collision Detector`。每一卷的 `commit_oid` 都须等于当前 `pr.head.sha`，并对应同一次最新检查和重试次数。缺失、过期或不匹配不合入，低、中风险按已授权流程压缩合入。高风险与未知路径交由维护者处理，代办须有当次明确委托。
- 发布只走手动 `workflow_dispatch`，从当前 `main` 的精确提交发起，确认该提交最新 `check.yml` push run 为 `completed:success`。只有 `publish=true` 才可创建 tag、GitHub Release 并发布 npm。拟发布 tarball 必须先通过 DSHQ 实际包门禁，其 mock 与 best-effort 结论不证明真实 DSH 兼容性。
- 收尾只清理本任务临时产物、验收隔离实例及归属明确的自建 worktree 与分支。用户分支和原目录保持不动，残留或归属不明时报告。
