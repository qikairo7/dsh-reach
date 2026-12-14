---
name: dsh-reach-acceptance
description: "验收 DSH-Reach 的用户安装、插件详情页的设置区、web_search、web_fetch、云端抓取或发布包时使用；需要证明插件装进隔离真实宿主后的用户行为时也使用。"
---

# DSH-Reach 验收

先读[操作指南的真实验收](../../../docs/GUIDE.md#真实验收)和根目录 [CONTRIBUTING.md](../../../CONTRIBUTING.md)，按其中的命令跑确定性检查。`pnpm e2e` 是严格回放。需要真实供应商接口时，再运行 `pnpm e2e:live --with-env`。缺少 Key 的用例只能记为未验证。

## 启动隔离实例

运行下面的命令。

```bash
node scripts/verify-live.mjs --live --claim <主张名>
```

脚本会构建、打包、安装并启动隔离实例。构建、安装或启动失败时，末行也会是 `INCONCLUSIVE`、退出码 2。只有前面的日志确认实例已经就绪，且脚本打印的会话文件可用时，才继续验收。单凭 `INCONCLUSIVE` 或退出码 2，不能判断就绪，也不能判断验收通过。

脚本打印的会话文件包含登录令牌，只可用于本机验收。不要把会话内容贴进报告或提交。

## 执行验收

先跑设置页自动化，用下面的命令。

```bash
pnpm e2e:ui <会话文件>
```

再按[功能地图](../../../scripts/verify-live/features.mjs)完成本次适用的全部条目。设置页要等加载态结束再判断。首次使用引导会遮挡操作，先完成或关闭引导。

`web_search` 和 `web_fetch` 必须在隔离实例的真实会话中调用，检查公开结果、错误码和安全拒绝。没有模型凭据或无法观察结果时，把对应条目记为未完成。`e2e/replay.mjs` 只能提供补充证据，不能替代真实宿主验收。

每项都记录命令、退出码、观察结果、未运行项和原因。需要前后对比时，写明基线、处理、差值和阈值。

## 留证、判决与清理

把证据写入一个临时文件。`<判决>` 从 `VERIFIED`、`NOT VERIFIED`、`INCONCLUSIVE` 里选一个，含空格的值要加引号，再运行下面的命令。

```bash
node scripts/verify-live.mjs --verdict '<判决>' --evidence <证据文件> --claim <主张名>
```

只有真实宿主中的适用条目都完成，且观察结果支持主张时才选 `VERIFIED`。证据不足、环境不对或条目未跑完时选 `INCONCLUSIVE`。脚本把结论写到产物目录的 `verdict.md`。

需要保留结论或截图时，先复制到产物目录之外。然后运行下面的命令。

```bash
node scripts/verify-live.mjs --teardown <会话文件>
```

清理会停进程、核对端口并删除隔离目录。清理末行 `VERIFIED` 只表示进程、端口和目录已经收干净，不能当作验收通过。清理仍有残留时，记录未解决项并标为 `NOT VERIFIED`。
