# 参与贡献

本文是通用贡献者开发、检查和提交的唯一入口。Agent 有文件改动的实现另守 [AGENTS.md](AGENTS.md) 的完成门。安装使用见 [README](README.md)，任务配置与真实验收见 [操作指南](docs/GUIDE.md)。

## 本地环境

```bash
git clone https://github.com/qikairo7/dsh-reach-next.git
cd dsh-reach-next
pnpm install --frozen-lockfile
pnpm check
```

提交前可先运行 `pnpm quick`。它执行类型检查和 lint，不替代完整的 `pnpm check`。

版本范围以 [README](README.md) 的生成事实为准。仓库不要求安装本地 Git hook，CI 负责执行检查。

## 修改

1. 先运行 `git status`，保护已有改动。
2. 从 `main` 创建分支，做与问题直接相关的修改。
3. 行为测试放在 `e2e/`。契约检查放在 `e2e/contracts/`，由 `pnpm check` 统一发现。`pnpm e2e` 保持离线回放。运行时改动按 [操作指南](docs/GUIDE.md) 做公开入口验收。
4. 生成文档变化运行 `pnpm docs:gen`，再运行 `pnpm docs:check`。
5. 导入或导出变化运行 `pnpm code:map`。
6. 交付前运行 `pnpm check` 和 `pnpm e2e`，报告实际结果与未运行项。

合入策略（仓库设置待启用）：PR 建议使用 Squash 合入，由维护者手工发起。版本发布只走手动 `workflow_dispatch`，不会由普通提交自动发布。

## 报告问题

- Bug 使用 [Bug 报告模板](https://github.com/qikairo7/dsh-reach-next/issues/new?template=bug_report.yml)。
- 功能请求使用 [功能请求模板](https://github.com/qikairo7/dsh-reach-next/issues/new?template=feature_request.yml)。
- 安全问题按[漏洞报告](.github/SECURITY.md)走私密渠道，不要开公开 issue。

不要把真实 Key、Cookie、会话文件或个人路径写进代码、夹具、截图和 PR。

## 项目约定

- 保留宿主的 `web_search` 与 `web_fetch`。
- 自动路由只走确认免费的路径，不增加付费兜底。
- 云端抓取必须显式开启，私网和签名链接不能绕过。
- 代码不写注释。新行为从公开入口验证。
- 文档生成区不手改。代码地图、字段表和出网主机表由脚本生成。
