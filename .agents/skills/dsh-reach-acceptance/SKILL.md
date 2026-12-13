---
name: dsh-reach-acceptance
description: "验收 DSH-Reach 的用户安装、插件详情页的设置区、web_search、web_fetch、云端抓取或发布包时使用。"
---

# DSH-Reach 验收

先读 [操作指南的真实验收](../../../docs/GUIDE.md#真实验收) 和根目录 `CONTRIBUTING.md`。

验收从公开入口执行，记录命令、退出码、观察结果和未运行项。实现者说明与回放只能解释结果，不能代替真实入口。

插件详情页的设置区、`web_search`、`web_fetch` 和云端策略至少覆盖成功、失败、取消与安全拒绝。结束后清理隔离实例、进程、端口和临时目录。
