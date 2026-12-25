# DSH-Reach

DSH-Reach 向模型只暴露宿主的 `web_search` 和 `web_fetch`，内部协调多来源搜索与抓取，并负责凭据轮换、失败回退与安全出网。

## 事实源与按需读取

- 代码即事实源：行为、默认值与设置字段以 `src/` 为准（默认值看 `src/settings.ts` 的 `DEFAULT_SETTINGS`，来源能力与 `tier` 看 `src/catalog.ts`）。
- AEL 约束：修改 `.ael/` 覆盖的组件、变更公开契约或排查架构边界报错时，先读对应的 `.ael/*.k` 和 `ael contract <文件>` 输出。
- Wiki 背景：撰写使用说明、核对配置语义或理解架构取舍时，读 Wiki 的 [Usage](https://github.com/qikairo7/dsh-reach/wiki/Usage)、[Configuration](https://github.com/qikairo7/dsh-reach/wiki/Configuration)、[Safety](https://github.com/qikairo7/dsh-reach/wiki/Safety) 与 [Decisions](https://github.com/qikairo7/dsh-reach/wiki/Decisions)。Wiki 与 `src/` 冲突时以源码为准，并同步修正文档。
- 红线路径 SSOT：判断 PR 属于绿区还是红线时，读取 [`scripts/green-zone.ts`](./scripts/green-zone.ts) 的 `isRedLinePath`，保持单一来源。
- 环境脚本 SSOT：npm scripts 以 [`package.json`](./package.json) 的 `scripts` 为准，下面只列交付必经步骤与顺序。

## 改动与交付步骤

1. 确认现场：运行 `git status` 和 `git branch --show-current`。完成标准：当前分支符合任务要求，已有未提交改动的归属已确认。
2. 读取契约：对每个待改文件运行 `ael contract <文件>`。完成标准：命令 exit 0，已知悉所属组件、invariant 与绑定验证器。
3. 实现最小改动：按 `src/` 现有风格修改，代码、脚本、配置、YAML 保持 0 注释。完成标准：`pnpm check:comments` exit 0。
4. 红绿证伪：缺陷修复或新行为先在 `tests/**/*.e2e.ts` 写公开入口的外部行为断言，在修复前跑出失败（红），实现后跑出通过（绿）。完成标准：同一用例先失败后通过，并保留在仓库中。
5. 运行门禁：依次执行 `pnpm check`、`ael check --allow-spec-edit` 和 `node scripts/e2e-run.ts --target logic --no-coverage-gate`。完成标准：`pnpm check` exit 0、`ael check` 0 errors、logic E2E exit 0。局部子集必须带 `--no-coverage-gate`（全局覆盖率门槛按全量口径计算）；正式验收或涉及设置页、真实宿主工具链时跑 `pnpm e2e`（不带 `--no-coverage-gate`）并 exit 0。默认并行调度 logic 与最多 3 个隔离桌面宿主，可用 `--workers N` 调整。
6. 收尾审阅：运行 `node scripts/check-standards.ts` 并审阅完整 `git diff`。完成标准：标准检查 exit 0，diff 只含授权范围文件，报告写明实际运行的命令、退出码与未验证项（标 `not verified`）。

## 工程硬护栏

- 测试契约：用 `e2e` 包从公开入口断言外部可观察行为与安全不变量，预期独立推导。测试聚焦行为断言与已知正确样本，内部结构由类型与源码表达。
- 三道护栏：
  - 工程标准与 AEL：`check` 工作流运行 `pnpm check`、`ael check --allow-spec-edit` 与 `ael vet`，三者全部通过才算绿。
  - 覆盖率棘轮：[`config/coverage.ts`](./config/coverage.ts) 的 `COVERAGE_THRESHOLDS` 阈值只升不降。代码通过真实行为测试达标，正式验收保持覆盖率门槛开启。
  - E2E 行为验收：带 `smoke` 标签的测试每轮必跑。`e2e.config.ts` 的 `decisionFilter` 只在 PR `--changed-since` 时筛选非 `smoke` 用例，筛选失败或未配置凭据时跑全部候选；`main` 与发布始终全量。
- 白名单与文档分工：`scripts/check-standards.ts` 拒绝 `docs/`、`references/`、`proofs/`、`patches/` 等目录和未放行工作流。长篇使用说明、配置参考、安全清单与决策背景放 GitHub Wiki，发布版本历史放 `CHANGELOG.md`，详细提交记录放 git history。仓库内维护 `README.md`、`README.en.md`、`CHANGELOG.md`、`CONTRIBUTING.md`、`AGENTS.md` 和法律或包必需文件。
- 文档链接守卫：文档内相对链接指向仓库内真实文件（`tests/docs-links.e2e.ts` 校验）。README 用 npm 徽章显示已发布版本，不声明仓库开发版本。
- 产品边界：模型入口只有 `web_search` 和 `web_fetch`，provider 专用能力留在内部。
- 安全边界：Key 只发往官方 HTTPS endpoint（非官方 `baseURL` 停用 Key 请求）。抓取遇到私网目标、登录墙、人机验证或 HTTP 401/403 时按安全规则停止。插件加载与工具注册保持独立，不因单个来源故障阻塞大门。

## 风险分流、授权与发布

- 绿区 PR：不触及红线、非 draft、目标 `main` 且来自同仓分支时，由 `green-zone` 工作流在 `check`、`agent-e2e`、CodeQL 全部通过且无 CodeQL warning/failure 注解后启用 squash 自动合并。分支落后 `main` 时工作流会先更新分支再重跑检查。
- 红线 PR：触及 `scripts/green-zone.ts` 判定的任一路径（包括 `AGENTS.md`）即属红线。红线 PR 附影响面、回滚办法与验证记录，通过必过检查后由维护者人工审查批准并手动合并。
- 授权边界：合并、推送、`amend`、改写历史或正式发布先取得主人当次明确授权（已批准流程内的必要步骤不重复请示）。保持线性历史与分支保护，不强推、不绕过必过检查。commit、PR、issue 与 release notes 不加 AI 署名，内容不含真实凭据或本机绝对路径。
- 正式发布：只通过手动触发 `publish.yml`（GitHub Actions 的 `10. Publish` 工作流）执行。先以默认 `publish=false` 跑 dry-run 核对发布计划与产物，再由维护者明确批准后在 `main` 上以 `publish=true` 发布。发布按「npm 先行、tag 与 GitHub Release 幂等补齐、独立 verify 核对」执行；完成后核对版本、tag 与 Release 资产一致。
