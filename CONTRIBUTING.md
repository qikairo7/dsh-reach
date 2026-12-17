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

合入策略：拉取请求使用压缩合入，由维护者手工发起。版本发布只走手动 `workflow_dispatch`，普通提交不会触发自动发布。手动 `workflow_dispatch` 在 `publish=true` 时会同时创建 GitHub 发布版本并发布到 npm，并使用仓库密钥 `NPM_TOKEN` 作为凭据。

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
- 自动路由只走确认免费的路径，不增加付费兜底。
- 云端抓取必须显式开启，私网和签名链接不能绕过。
- 代码不写注释。新行为从公开入口验证。
- 文档生成区不手改。代码地图、字段表和出网主机表由脚本生成。
- 改品牌名、设置页名称或再分发说明时，读 [商标与归属](.github/TRADEMARKS.md)。
