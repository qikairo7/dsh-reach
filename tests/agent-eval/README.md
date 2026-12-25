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
