---
name: dsh-reach-acceptance
description: "验收 DSH-Reach 的用户安装、插件详情页的设置区、web_search、web_fetch、云端抓取或发布包时使用；需要证明插件装进隔离真实宿主后的用户行为时也使用。"
---

# DSH-Reach 验收

先读[操作指南的真实验收](../../../docs/GUIDE.md#真实验收)。`pnpm e2e` 启动隔离 DSH，构建并安装当前候选包，运行 `tests/*.e2e.ts`，最后停止实例并删除登录文件。`pnpm e2e:replay` 是旧严格离线回放，`pnpm e2e:ci` 是无模型严格回放，都不能替代运行验收。

## agent 验收与取证

- `tests/*.e2e.ts` 用 `agent.act` 执行用户目标，用 `screen`、角色、标签、状态和 `expect` 做确定性断言。设置页要等加载态结束，首次使用引导先完成或关闭。
- `pnpm e2e:mcp` 启动同一隔离宿主和 e2e MCP。需要现场调查时，用 chrome-devtools MCP 采集 a11y 快照、网络请求、脚本结果和截图，并记录测试 ID、命令、退出码、缓存模式、会话边界和未测范围。
- 复杂设计先审，完成后由未参与实现的 agent 独立运行验收；安全、费用、隐私、权限、CI 和发布另做专项核对。

## 真实供应商手动验收

需要真实供应商接口时手动运行 `pnpm e2e:live --with-env`。缺少 Key、DSH 或可观察结果时，对应条目只能记为未验证。

需要直接观察隔离宿主时，运行：

```bash
pnpm exec tsx scripts/verify-live.ts --live --claim <主张名>
```

只有日志确认实例已经就绪，且脚本打印的会话文件可用时，才继续验收。单凭 `INCONCLUSIVE` 或退出码 2，不能判断就绪，也不能判断验收通过。会话文件包含登录令牌，只可用于本机验收，不要把内容贴进报告或提交。

在隔离实例中分别使用 `web_search` 和 `web_fetch`，检查公开结果、错误码、安全拒绝和工作树版本。`pnpm e2e:replay` 只能提供补充证据，不能替代真实宿主验收。

每项都记录命令、退出码、观察结果、未运行项和原因。需要前后对比时，写明基线、处理、差值和阈值。

## 留证、判决与清理

把证据写入临时文件。`<判决>` 从 `VERIFIED`、`NOT VERIFIED`、`INCONCLUSIVE` 里选一个，含空格的值要加引号。

```bash
pnpm exec tsx scripts/verify-live.ts --verdict '<判决>' --evidence <证据文件> --claim <主张名>
```

只有真实宿主中的适用条目都完成，且观察结果支持主张时才选 `VERIFIED`。证据不足、环境不对或条目未跑完时选 `INCONCLUSIVE`。脚本把结论写到产物目录的 `verdict.md`。

需要保留结论或截图时，先复制到产物目录之外。

```bash
pnpm exec tsx scripts/verify-live.ts --teardown <会话文件>
```

清理会停进程、核对端口并删除隔离目录。清理末行 `VERIFIED` 只表示进程、端口和目录已经收干净，不能当作验收通过。清理仍有残留时，记录未解决项并标为 `NOT VERIFIED`。
