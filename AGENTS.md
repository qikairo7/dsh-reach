# DSH-Reach

保留宿主的 `web_search` 与 `web_fetch`。先用 `git status` 保护既有改动。实现有改动时，回复前按[完成门](CONTRIBUTING.md#完成门)在当前分支本地提交。禁止空提交。仅凭本次明确授权推送，禁止自动推送或强推。

## 导航

- 改代码、跑检查或提交时读 [CONTRIBUTING.md](CONTRIBUTING.md)。运行 `pnpm check` 和 `pnpm e2e`。
- 改 provider、设置页行为或实现、凭据、云端策略或宿主接线时加载 [开发技能](.agents/skills/dsh-reach-development/SKILL.md)。
- 只改文档、工具描述、UI 或错误提示的措辞，加载 [文字编辑技能](.agents/skills/dsh-reach-prose/SKILL.md)。
- 在真实宿主验收安装、设置页、搜索、抓取或发布包时加载 [验收技能](.agents/skills/dsh-reach-acceptance/SKILL.md)。
- 按主问题只选一个项目入口。设计功能结构、判断规则、状态归属或依赖方向时加载 [架构技能](.agents/skills/dsh-reach-architect/SKILL.md)。评估拟议变化或 diff 的后果、隐藏影响、事实反例或最小实证时加载 [影响分析技能](.agents/skills/dsh-reach-impact/SKILL.md)，不替代验收。
- 判断改动该测什么、哪些证据可复用、还缺哪些反例或何时停止验证时加载 [变更验证技能](.agents/skills/dsh-reach-verify/SKILL.md)。影响分析、AEL 契约维护和真实宿主验收各用对应入口。
- 可见行为、宿主装配、provider 实现或相似代码的定位，以及宿主兼容、认证费用隐私、npm 依赖或工具版本的核对，只在成为独立主问题时加载 [探索技能](.agents/skills/dsh-reach-explore/SKILL.md) 或 [依赖技能](.agents/skills/dsh-reach-dependencies/SKILL.md)，精确声明直读，不叠全局。作为设计或影响分析的子问题，由当前技能直接查源码与测试。
- 仅在主任务是建立、修改或审查 AEL 契约、绑定或 `pin` 时加载 [AEL 技能](.agents/skills/dsh-reach-ael/SKILL.md)。只查 `ael contract` 时沿用当前入口。
- 用户配置见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。出网边界见 [docs/requirements/SAFETY.md](docs/requirements/SAFETY.md)。代码地图见 [docs/CODE-MAP.md](docs/CODE-MAP.md)。
- 不要手改生成区。

## 事实来源

代码行为以 `src/` 和 `e2e/` 为准。版本、脚本与宿主范围以 `package.json` 为准。
