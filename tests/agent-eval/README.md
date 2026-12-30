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
