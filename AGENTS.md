# DSH-Reach

保留宿主的 `web_search` 与 `web_fetch`。先运行 `git status`，保护工作树。

## 导航

- 开发、检查和通用提交流程只读 [CONTRIBUTING.md](CONTRIBUTING.md)。Agent 有文件改动的实现另守[完成门](#完成门)。
- 改 provider、设置页、凭据或宿主接线时加载 [`.agents/skills/dsh-reach-development/SKILL.md`](.agents/skills/dsh-reach-development/SKILL.md)。
- 做运行时验收时加载 [`.agents/skills/dsh-reach-acceptance/SKILL.md`](.agents/skills/dsh-reach-acceptance/SKILL.md)。
- 用户配置见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)，出网边界见 [docs/requirements/SAFETY.md](docs/requirements/SAFETY.md)。

## 完成门

本节只约束 Agent，通用贡献者仍按 [CONTRIBUTING.md](CONTRIBUTING.md)。有文件改动的实现必须在最终回复前创建本地提交，只读任务没有改动时不创建空提交。

1. 任务前运行 `git status`。既有或并发改动归用户，保持原样；与任务冲突时停下，报告路径。
2. 审阅最终 `git diff`，按风险验证。检查失败或缺少必需证据时，不报告完成。
3. 只暂存本任务的文件或 hunk，复核 `git diff --cached` 没有夹带。提交标题用 `type(scope): summary`，默认英文并写具体；同类修复统一 scope，不加署名行。
4. 禁止自动 `push` 和强推。仅当次明确指令允许推送，旧授权无效。合回 `main` 前，仅在本任务临时分支整理为一条或少量有意义提交；未明确要求时不执行 `amend`、不改写历史、不擅自合并。
5. 编排者只清理本任务创建的 worktree，包括子代理及其专属分支。已合入后移除。未合入时，先提交归属明确的任务改动，确认 `archive/<worktree-name>` tag 已存档，再移除 worktree 和专用分支。用户分支和原目录保持原样；归属不明或待定冲突保留，报告路径和原因。

最终回复列出提交 hash、实跑项和跳过项。项目没有 Cargo，使用“专属构建产物”。

## 事实来源

代码行为以 `src/` 和 `e2e/` 为准。版本、脚本和宿主范围以 `package.json` 为准。生成文档只改生成区之外的说明，不手改生成表。
