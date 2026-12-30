# 历史失败复现

这里的工作区指令和技能是隔离评测素材。先用本地场景检查工具和输入隔离。

```bash
node scripts/e2e-run.ts --target logic --no-coverage-gate tests/agent-eval.e2e.ts tests/standards-cli.e2e.ts
```

## 运行模型评测

网页响应取自本地样本。模型请求会把问题、所选材料和工具结果发送至配置的端点，可能计费。确认授权后，通过环境变量提供 `EVAL_LLM_BASE_URL`、`EVAL_LLM_API_KEY` 和 `EVAL_LLM_MODEL`。

```bash
node tests/agent-eval/cli.ts --label defaults
node tests/agent-eval/cli.ts --profile tests/agent-eval/profiles/improved-v1.json --label improved-v1
```

省略 `--profile` 时，各场景使用自己的默认配置。显式指定后，整组使用所选配置。报告位于 `.e2e/agent-eval/`。报告里的 `availableSkills` 列出可选技能，`openedSkills` 只计入工具实际返回正文的调用。

两套评测的 JSON 与 Markdown 报告都记录 `dsh-evaluation-metadata-v1` 元数据：`runId`、`modelId`、`endpointAlias`、`startedAt`、`finishedAt`、Git revision 与 dirty 状态。Agent 报告另含 profile 路径、可用与已选用例数、用例 ID、分组摘要、Token 与费用；工具评测记录已选场景 ID 与通过数。

`modelId` 是调用方配置的技术标识，只允许字母、数字、点、下划线、冒号、斜杠与连字符，不能包含 URL 协议、Windows 路径、反斜杠或邮箱；不合法时在发起模型请求前失败。`EVAL_LLM_ENDPOINT_ALIAS` 可设置端点别名，未设置时使用 `configured-endpoint`。别名只允许字母、数字、点、下划线与连字符，不能填入 URL、路径、密钥或邮箱。报告与日志不记录 `EVAL_LLM_BASE_URL`、`EVAL_LLM_API_KEY` 或工作区绝对路径，JSON 对象键也按同一规则脱敏。Token 用量缺少必需计数时保持 `null`，不按零计。

费用估算需要显式提供 `EVAL_LLM_PRICING`：

```bash
export EVAL_LLM_PRICING='{"version":"2026-12-fixture","currency":"USD","inputPerMillion":2,"outputPerMillion":4}'
```

`version`、`currency`、`inputPerMillion` 与 `outputPerMillion` 均为必填。币种必须是三个大写字母，单价必须是非负数，单位为每百万 token。配置无效时在发起模型请求前失败，不生成报告。未提供价格时价格与费用保持未知，不影响评分与放行判定。估算费用只用于比较，不是供应商账单。

`--offline-scenario` 只筛选本地 fixture 场景，并要求模型端点为回环地址；它不会解除真实模型调用的费用授权。依赖加载失败只报告模块与原因，不产生评分报告，也不记录凭据或私有路径。
