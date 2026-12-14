# DSH-Reach

保留宿主的 `web_search` 与 `web_fetch`。先用 `git status` 保护既有改动。实现有改动时，回复前按[完成门](CONTRIBUTING.md#完成门)在当前分支本地提交。禁止空提交。仅凭本次明确授权推送，禁止自动推送或强推。

## 导航

- 改代码、跑检查或提交时读 [CONTRIBUTING.md](CONTRIBUTING.md)。运行 `pnpm check` 和 `pnpm e2e`。
- 改 provider、设置页、凭据、云端策略或宿主接线时加载 [开发技能](.agents/skills/dsh-reach-development/SKILL.md)。
- 在真实宿主验收安装、设置页、搜索、抓取或发布包时加载 [验收技能](.agents/skills/dsh-reach-acceptance/SKILL.md)。
- 用户配置见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。出网边界见 [docs/requirements/SAFETY.md](docs/requirements/SAFETY.md)。代码地图见 [docs/CODE-MAP.md](docs/CODE-MAP.md)。
- 不要手改生成区。

## 事实来源

代码行为以 `src/` 和 `e2e/` 为准。版本、脚本与宿主范围以 `package.json` 为准。
