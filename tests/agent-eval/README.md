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

## 报告元数据与费用

两套评测报告都记录 `dsh-evaluation-metadata-v1` 元数据：`runId`、`modelId`、`endpointAlias`、`startedAt`、`finishedAt`、Git revision 与 dirty 状态。Git 信息是评测启动时读取的快照。Agent 报告另含 profile 路径、用例集摘要和分组；工具评测报告记录已选场景。

`modelId` 是调用方配置的技术标识，只允许字母、数字、点、下划线、冒号、斜杠与连字符，不能包含 URL 协议、Windows 路径、反斜杠或邮箱；不合法时在发起模型请求前失败。`EVAL_LLM_ENDPOINT_ALIAS` 默认使用 `configured-endpoint`，只允许字母、数字、点、下划线与连字符，不能填入 URL、路径、密钥或邮箱。报告与日志不记录 `EVAL_LLM_BASE_URL`、`EVAL_LLM_API_KEY` 或工作区绝对路径，JSON 对象键也按同一规则脱敏。

Token 汇总来自 AI SDK 的 `usage`。端点省略 `total_tokens` 时，由输入与输出 token 求和；缺少输入或输出计数时，该步用量、汇总与费用保持 `null`，Markdown 显示「未知」，不按零计。评测不增加模型调用。

费用估算需要显式提供 `EVAL_LLM_PRICING`：

```bash
export EVAL_LLM_PRICING='{"version":"2026-12-fixture","currency":"USD","inputPerMillion":2,"outputPerMillion":4}'
```

四个字段均为必填。`version` 只允许字母、数字、点、下划线、加号和连字符，`currency` 必须是三个大写字母，两个单价必须是有限非负数，单位为每百万 token。配置无效时，在创建模型或启动子进程之前失败，不发起模型请求，也不生成报告。未提供价格时，价格、币种、费用均为未知值，不影响评分和放行判定。

估算费用只用于横向比较，不是供应商账单。配置价格的人负责核对模型、端点、币种和生效版本。模型请求仍按原有授权执行，价格配置本身不授予新的出网、凭据或付费权限。

报告文件和 Markdown 先写入同目录临时文件，再替换目标文件，避免写入中断后留下截断的报告。

本目录只保留网页搜索参数、引用与安全边界的离线素材评测，不模拟浏览器操作；浏览器和真实宿主界面验收统一使用 `scripts/e2e-live.ts` 配合 E2E MCP 或 `e2e run`/`e2e explore`。
