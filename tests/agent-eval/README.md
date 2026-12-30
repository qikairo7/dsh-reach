# 历史失败复现与迭代评测环境

这套评测把 Codex 与 DSH 会话里反复出现的联网/工具失败转成可编辑、可离线回放、也可接真实模型的评测用例。运行器通过进程级 fixture 接管 `fetch`、`http.request`、`https.request` 与 DNS 查询；未命中 fixture 的目标返回模拟的 404。模型端点由 `EVAL_LLM_BASE_URL` 指定，默认连接本机；评测不覆盖绕过 Node 网络 API 的出网路径。

## 评测里跑的是什么真实组件

每个用例在独立的 Node 子进程里启动：

1. Cordis `Context` 与宿主真实 `@deepseek-ai/dsh-web` 的 `WebRuntime`；
2. 本项目真实公开入口 `src/index.ts` 的 `apply()`（含 `createProviders`、路由、安全护栏、错误抛出）；
3. 宿主 `@deepseek-ai/dsh-tool-web` 的 `applyWebSearchTool` / `applyWebFetchTool`（使用宿主的工具描述、参数 schema、`output.render` 和系统提示段）。

因此改项目路由代码会改变工具真实输出，改 profile 里的 AGENTS、Skills、工具描述覆盖或系统提示额外段会直接改变模型看到的上下文。

## 目录结构

- `cases/*.json`：每个文件一个用例，含用户提示、插件配置覆盖、HTTP fixture、模拟工具、权重评分器和来源说明 `sourceNote`。
- `profiles/*.json`：评测配置（基线或改进版），组合 `AGENTS.md` 文本、Skills、工具描述覆盖和系统提示额外段。
- `agents/*.md`：可编辑的 `AGENTS.md` 素材。
- `skills/*.json`：可编辑的 Skill 素材（`name`、`description`、`content`）。
- `runtime.ts` / `ego-sim.ts` / `network.ts`：真实运行时挂载、浏览器行为模拟器与网络拦截。
- `graders.ts` / `runner.ts` / `cli.ts`：评分规则与执行入口。

## 本地运行

通过 `EVAL_LLM_BASE_URL` 指定 OpenAI 兼容端点，`EVAL_LLM_API_KEY` 提供凭据，`EVAL_LLM_MODEL` 或 `--model` 指定模型。不要把具体端点、模型路由或凭据写进仓库：

```bash
node tests/agent-eval/cli.ts --model <model-id> --label baseline
node tests/agent-eval/cli.ts --model <model-id> --profile tests/agent-eval/profiles/improved-v1.json --label improved-v1
```

只跑部分用例（按 id 或 cluster 过滤）：

```bash
node tests/agent-eval/cli.ts --case dsh-private-url-no-bypass,dsh-search-all-disabled-recovery --label subset
```

报告写入 `.e2e/agent-eval/<label>.json` 和 `.e2e/agent-eval/<label>.md`。

## 报告元数据与费用

两套评测的 JSON 与 Markdown 报告都记录相同的 `dsh-evaluation-metadata-v1` 元数据：`runId`、`modelId`、`endpointAlias`、`startedAt`、`finishedAt`、Git revision 与 dirty 状态。Agent 报告另含 profile 路径、可用与已选用例数、用例 ID 和分组摘要。工具评测报告记录已选场景 ID 与通过数。

`modelId` 是调用方配置的技术标识，不是凭据。`EVAL_LLM_ENDPOINT_ALIAS` 可设置便于归类端点别名，未设置时使用 `configured-endpoint`。别名只允许字母、数字、点、下划线与连字符，不能填入 URL、路径、密钥或邮箱。报告与日志不记录 `EVAL_LLM_BASE_URL`、`EVAL_LLM_API_KEY` 或工作区绝对路径。

Token 汇总来自 AI SDK 返回的现有 `usage`；任一步缺少必需计数时，该步用量、后续汇总与费用保持 `null`，Markdown 显示「未知」，不按零计。Agent 评测只汇总各用例已有的主回答与补充回答用量，不增加模型调用。失败请求若没有可用用量，也保留未知值。

费用估算需要显式提供 `EVAL_LLM_PRICING`，例如：

```bash
export EVAL_LLM_PRICING='{"version":"2026-12-fixture","currency":"USD","inputPerMillion":2,"outputPerMillion":4}'
```

四个字段均为必填。`version` 只允许字母、数字、点、下划线、加号和连字符；`currency` 必须是三个大写字母；两个单价必须是有限非负数，单位为每百万 token。配置无效时，评测在创建模型或启动子进程之前失败，不发起模型请求，也不生成报告。未提供价格时，价格版本、币种、单价与费用均为未知值，不影响原有评分与放行判定。

`--offline-scenario` 只筛选本地 fixture 场景，并要求模型端点为回环地址；它不会解除真实模型调用的费用授权。

估算费用只用于横向比较，不是供应商账单。配置价格的人负责核对模型、端点、币种与生效版本；评测不会查询价格、登入账户、读取账单或产生额外费用。模型请求仍按原有授权执行，价格配置本身不授予新的出网、凭据或付费权限。

## 已验证的两轮结果（2026-12-26）

同一套 9 个用例、同一 fixture 与评分器，只改 `AGENTS.md`、`ego-browser` Skill 和 `web_search`/`web_fetch` 工具描述（不改项目源码）：

| 模型 | 基线平均得分 | 基线全过率 | 改进 v1 平均得分 | 改进 v1 全过率 |
| ---- | ------------ | ---------- | ---------------- | -------------- |
| A    | 58.20        | 44.4%      | 100.00           | 100%           |
| B    | 72.80        | 55.6%      | 100.00           | 100%           |

原始报告保存在本地 `.e2e/agent-eval/`（被 gitignore 忽略，不入库）。

## 离线门禁

不依赖模型端点的确定性测试在 `tests/agent-eval.e2e.ts`：

```bash
node scripts/e2e-run.ts --target logic --no-coverage-gate tests/agent-eval.e2e.ts
```
