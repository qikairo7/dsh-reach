# 文档规则

在 `docs/` 下新增、迁移或修改文档时阅读本文。根 [AGENTS.md](../AGENTS.md) 负责开发路由，本文件约束文档结构、权威事实归属与维护方式。

## 权威源地图

- 当前行为以 `src/` 实现和从公开入口取得可复核结果为准，文档记录结论并链接证据。
- 预期以 `.ael/*.k` 规格和 `tests/**/*.e2e.ts` 的行为断言为准；实现偏离时先说明差异与影响，不得改预期或断言掩盖。
- 配置以 `src/settingsSpec.ts`、`src/settings.ts`、`src/client/catalog.ts` 和 `src/client/locale.ts` 为源，[配置字段](configuration.md) 由生成器维护。
- 依赖声明以 `package.json` 为准，锁定版本看 `pnpm-lock.yaml`，用途、许可证与 [依赖说明](dependencies.md) 由 `.github/THIRD_PARTY_NOTICES.md` 和生成器核对。
- 门禁与规则以 `.github/workflows/`、`.ael/*.k`、`config/rule-manifest.ts`、`config/oxlint-contracts.mjs` 和 `scripts/` 检查器为准，[规则清单](rule-manifest.json) 是生成物。
- 重大取舍写入 [工程决策](decisions.md)（ADR）；Agent 规则只认根与白名单局部 `AGENTS.md`；审查口径以可信基准提交的 [REVIEW.md](../REVIEW.md) 为准。
- 发布以 `.github/workflows/publish.yml`、`scripts/release/prerequisites.ts` 及实际标签和发布记录为准；生成物、规则清单与派生索引不得反向拥有事实。

## 分类与归属

- 按任务路径组织的操作说明写成教程，按主题查值的说明写成参考；同一文档可包含两类小节，但不得把完整教程混入查值表。
- 一项事实只在一个文档维护。其他文档说明用途后链接到归属文档，不复制默认值、主机清单、命令列表或发布步骤。
- 面向用户的说明描述可复验的当前行为。版本变化写入 [CHANGELOG.md](../CHANGELOG.md)，设计理由写入 [docs/decisions.md](decisions.md)，工程约束写入 [docs/engineering.md](engineering.md)。
- 外部 GitHub Wiki 已迁移到仓库文档。当前事实只以 `docs/`、README 和生成源为准，不恢复指向外部 Wiki 的依赖。

## 结构与格式

- 文档放在 `docs/<主题>.md` 或 `docs/<主题>/<子页>.md`，目录最多一层。根 `AGENTS.md` 上限 80 行且 6144 字节，局部 `AGENTS.md` 50 行，`REVIEW.md` 60 行，普通文档 500 行；由 `scripts/rule-docs.ts` 强制执行，不得放宽既有门槛。
- 文档标题下先写“什么时候读本文：……时阅读本文。”说明触发场景；生成文档修改对应生成器模板。
- 一段使用一个物理行，使用短段落、列表和表格组织内容。标题层级从 `#` 开始，避免分隔线和有边框标题。
- 当前仓库文件使用相对 Markdown 链接，不加行号。外部链接只指向稳定资料，不把本机路径、凭据或私有日志写入文档。

## 生成与验证

- [配置字段](configuration.md) 与 [English configuration fields](configuration.en.md) 由 [scripts/config-reference.ts](../scripts/config-reference.ts) 生成，不手改生成区。
- [依赖说明](dependencies.md) 与 [工程维护](engineering.md) 的生成区分别由依赖和工程参考脚本维护；[规则清单](rule-manifest.json) 由 [config/rule-manifest.ts](../config/rule-manifest.ts) 生成。
- 修改配置或文档源后运行 `pnpm docs:generate`；规则变化运行 `node scripts/check-rules.ts --write`。
- `pnpm check:standards` 检查 AGENTS 白名单、文档目录深度、行数与首段说明；`pnpm check:readme` 检查生成物、命令、主机清单、本地链接和 PR 模板。
- [docs/usage.md](usage.md) 保留安装、检查、升级和卸载命令契约，[docs/safety.md](safety.md) 与 [docs/clash.md](clash.md) 的预设主机由 `scripts/check-wiki.ts` 对照 [scripts/topology.ts](../scripts/topology.ts) 校验。

## 维护边界

- 直接更新权威原章节并删除失效说明；同步相关链接与生成物，历史证据留在 Git，重大取舍写 ADR，不新建空壳说明页。
- 模块化规则以 60 行为目标，以职责拆分控制篇幅，不压行或转移复杂度。
- 修改业务不变量或审查口径时同步对应行为测试与 [REVIEW.md](../REVIEW.md)，不得在文档中把未执行检查写成已通过。
- 本地 PR 模板和议题模板保留现有结构；迁移文档时只替换失效链接，不删除模板字段或检查要求。
