# DSH-Reach

DSH-Reach 是 DeepSeek Harness 的统一互联网访问层。宿主只保留 `web_search` 与 `web_fetch` 两个模型入口，多个来源共用配置、路由和设置页。开始前先查 `git status`，保护已有与并发改动，禁止绕过检查或暴露密钥、Cookie、会话文件及敏感路径。

代码是行为事实源。运行时看 `src/`，构建与工具看 `config/`、`scripts/` 和 `package.json`，验证看 `tests/` 与 `e2e/`。文档冲突时修正文档，不把测试观察当作产品定义。

## 导航

- 产品与术语。[README](README.md)、[操作指南](docs/GUIDE.md)、[业务术语](docs/GLOSSARY.md)、[关键流程](docs/CORE-FLOWS.md)、[代码地图](docs/CODE-MAP.md)。
- 贡献与验证。[贡献指南](CONTRIBUTING.md)、[工程流程](docs/ENGINEERING.md)、[桌面设计](docs/DESIGN.md)、[配置参考](docs/CONFIGURATION.md)、[安全边界](docs/requirements/SAFETY.md)。
- 项目 Skill 按需加载。定位用 `dsh-reach-explore` 与 `dsh-reach-dependencies`，结构和影响用 `dsh-reach-architect` 与 `dsh-reach-impact`，实现用 `dsh-reach-development` 与 `dsh-reach-agent-experience`，桌面交互用 `dsh-reach-ui`，验证用 `dsh-reach-verify`、`dsh-reach-acceptance` 与 `dsh-reach-ael`，发布用 `dsh-reach-release`。文字、文档和精简分别用 `dsh-reach-prose`、`dsh-reach-docs` 与 `dsh-reach-simplify`。

## 需求与边界

- 已配置凭据的服务按对应官方接口和账户套餐使用，可能消耗余额。未配置时不静默转入付费，无 Key 时只保留支持的公开通道。
- 每家服务和搜索、抓取能力分别控制，不再使用独立的云端抓取总开关。私网、本机、凭据、签名、普通查询、片段和访问限制不能借云端绕过，直连调试权限不授予云端出网权限。
- 网页标题、摘要、正文和来源网址只按文本处理。provider-specific 工具、MCP 或 CLI 不暴露给模型。
- 意图、边界或验收条件未定时标 `UNRESOLVED`，先确认，不把现有实现当成需求。

## 任务交接

- 按[工单交付流程](CONTRIBUTING.md#按工单交付)衔接需求、规格、拆单和验证。每张 GitHub 工单使用独立工作树和一份 PR。
- 多步、并行或跨会话任务建立清单。交接引用任务记录与证据，不复制敏感信息。仓库不写当前进度或本机绝对路径。
- 主会话负责目标、接口、拆分、集成和终审。子代理只更新自己的范围、负责人、状态、修订、证据、阻塞和下一步，完成后标待复核。

## 设计与实现

- 复杂功能先写一页短设计，说明意图、公开入口、行为、边界、AEL 实体、费用与隐私影响、验证和回滚。第三方库或大版本迁移按库名与版本查 Context7 和 DeepWiki，简单改动不全量注入文档。
- 改动前查完整引用，优先复用现有结构与轻量库，保持公共契约兼容。CodeGraph 或 codebase-memory 只作索引，结果回到源码核实，失效时用 `rg`。
- 生成文件只改生成源。文档生成区用 `pnpm docs:gen` 和 `pnpm docs:check`，代码地图用 `pnpm code:map`。
- 类型、断言和抑制不得掩盖错误。零注释由 `pnpm check:comments` 执行，测试断言必须能推翻错误实现，不得放宽预期。
- 修复回归先通过公开入口复现，再用同一用例转绿。预期来自需求，反例用于推翻结论，不能用生产判断生成测试答案。
- 本项目只面向桌面浏览器 DSH Web。UI 变化在真实宿主核对减少动效、强制色彩、键盘焦点和中英文双语，工具描述、设置词条与状态同步维护双语。

## 风险与验证

- 文案与排版核对差异、引用和生成结果。行为改动从公开入口覆盖正常与最可能推翻结论的失败路径。触及出网、隐私、凭据、费用、权限、公共契约、CI、发布或验证机制时，另留影响面、回滚和独立验伪证据。
- 新增用户行为写入 `tests/*.e2e.ts`，用 `agent.act` 执行目标、`screen` 做确定性断言。独立代理使用 e2e MCP 和 chrome-devtools MCP 在运行环境验收，证据包含适用的 a11y、网络、脚本和截图。
- 交付运行 `pnpm check`、`pnpm e2e` 和适用的 `pnpm e2e:replay`。回放缺录制、错配、缓存过期或调用真实通道都直接失败，禁止跳过、删断言或抑制错误换通过。
- AEL 检查规格绑定与漂移，Oracle 比较独立预期，Lean 只证明所列假设下的模型。三者都不替代公开入口、网络和真实宿主观察，检查器未通过不宣称证明成立。
- 独立子代理审查完整 PR diff、设计与运行证据，记录绑定 PR、base/head、run/attempt。缺记录、范围不符、意见未解决或命令未通过时停止合入。

## 提交、PR 与发布

- 实现改动按完成门本地提交，禁止空提交。只暂存本任务文件并复核 staged diff。提交、推送、建分支、建 Issue、建 PR、合并和发布均按已有授权执行，不强推、不改写历史、不加 AI 署名。
- 合入前核对原生 PR Artifacts，`Review Summary` 必有，其余四份按实际改动生成。每一卷的 `commit_oid` 等于当前 `pr.head.sha`，并对应同一次最新检查和重试次数。缺失、过期或不匹配时不合入。
- 合入从与最新 `main` 一致的干净可信检出运行项目入口，不绕过保护、必过检查或权限。任何 PR 不自动合并，CI、hooks、数据库迁移和高风险路径交由维护者或当次委托处理。
- 发布只走手动 `workflow_dispatch`，从当前 `main` 的精确提交发起，并确认该提交最新检查成功。拟发布 tarball 必须先通过实际包门禁，mock 与 best-effort 结论不证明真实 DSH 兼容性。
- 收尾只清理本任务临时产物、隔离实例及归属明确的自建 worktree 与分支。用户分支和原目录保持不动，残留或归属不明时报告。
