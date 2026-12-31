# 工程维护与合并门槛

什么时候读本文：核对 PR 合并权限、规则清单维护或发布验收门槛时阅读本文。

## 自动合并原则

这是一个单人维护、由 AI 主力开发的项目。合并依据是确定性的机器检查全绿，不是人工审批仪式或模型评审回执：

- 仓库已开启 GitHub 原生自动合并（`allow_auto_merge=true`）。`.github/workflows/auto-merge.yml` 在 PR 打开或更新时自动执行 `gh pr merge --squash --auto`。
- `main` 分支保护要求下列检查全部通过且分支与 `main` 同步（`strict` 或 GitHub auto-merge 自动处理）：
  - `check`（`check.yml`）：类型、oxlint 契约插件、自定义 AST 规范、规则清单一致性（`check-rules.ts`）、代码行数、零注释、AEL 契约。
  - `integration-behavior`（`e2e-agent.yml`）：远端公开工具与集成行为测试。
  - `agent-e2e`（`e2e-agent.yml`）：聚合集成测试分片结果。
  - `qa-security`（`qa-security.yml`）：Gitleaks 凭据扫描与核心安全/搜索/抓取集成套件。
- 任何改了脚本、工作流、配置或核心安全逻辑的 PR，只要上述确定性门禁全绿同样自动合并，不再有绿区/红线分类，也不再有签名回执或 24 小时有效期限制。

## 规则清单与文本规范代码化

- 规则的唯一机器可读来源是 `config/rule-manifest.ts`。
- `node scripts/check-rules.ts --write` 生成 `AGENTS.md` 中的规则表格与 `docs/rule-manifest.json`。
- `node scripts/check-rules.ts`（已并入 `check:standards`）校验生成物无漂移，并逐条核对每条规则的执行器文件和锚点是否存在、对应的 oxlint 契约规则是否已启用为 `error`。
- 模型写代码时只需阅读精简的 `AGENTS.md` 清单表，确定性约束由 oxlint 插件与检查脚本直接拦截。

## 测试门槛与覆盖率

- 仓库不设行/分支/函数百分比覆盖率硬门槛（`config/coverage.ts` 已移除）。覆盖率百分比不能证明测试能抓错。
- 测试只保留公开接口、集成行为和 UI 用户流程测试，避免测内部函数、内部 JSON 字段或报错文案细节。
- 变异/反向验证（`pnpm prove-fix`）仅在需要确认某个关键测试确实能抓出特定缺陷时按需使用。

## 发布前全量与探索验收

- 发布由 `publish.yml` 在 GitHub Actions 远端执行：先由 `scripts/release/prerequisites.ts` 检查目标提交是否已通过全量 `e2e-agent`（含 `Full E2E verified` 步骤），缺失时自动派发 `full=true` 全量运行并等待成功；全量失败则中止发布。
- 发版前同时触发 `release-explore.yml`（也可手动或每周定时触发）：由 LLM 在隔离宿主与网络 fixture 环境中扮演真实 QA 探索设置页与工具调用流程，输出 `REPORT.md` 和 trace 到 artifact 与 Step Summary，供发版前集中修复，不单独阻断发布。
- 当前手写代码文件最大行数见下节。

## 当前门槛

每个手写代码文件最多 500 行。第 501 行会被 `pnpm check:standards` 拒绝。

自动化质量门槛以静态 Lint、类型检查、契约一致性与公开接口/集成行为测试为准，不设行数覆盖率百分比硬门槛，不以覆盖率百分比代替用户行为验证。

补充说明：自动代码审查分为两类非门禁辅助产物——`pr-review.yml` 汇总 CI 检查状态并上传 HTML 审查卡片 artifact；`ocr-review.yml` 按 OpenCodeReview 官方推荐固定版本 composite action（`v1.15.7`）产出 PR 行内建议、汇总评论和原始 JSON artifact。两者均只提供审查参考与产物，不作为分支保护必过检查，也不阻断自动合并。`eval-llm.yml` 在主干工具定义变更与每日定时自动运行，使用 `ANTDIGITAL_API_KEY`、`ANTDIGITAL_BASE_URL`、`ANTDIGITAL_MODEL` 配置的模型做真实工具调用评测。
