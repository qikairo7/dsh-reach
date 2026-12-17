---
name: dsh-reach-development
description: "修改 DSH-Reach 的 search provider、fetch provider、设置、凭据、云端策略或宿主接线时使用。"
---

# DSH-Reach 开发

按任务读取源码：

- 宿主注册和 provider 组装：`src/index.ts`
- 自动搜索与抓取：`src/providers/router.ts`、`src/routingPolicy.ts`
- 免费预算和额度：`src/freeBudget.ts`、`src/quota.ts`、`src/quotaStore.ts`
- 云端抓取安全：`src/cloudPolicy.ts`
- 插件详情页的设置区：`src/client/`
- 默认接线：`config/cordis.patch.yml`
- 行为用例：`e2e/`

实现前确认用户可见入口、免费边界、出网影响和失败回退。修改后运行 `pnpm check` 和 `pnpm e2e`。每个受影响的公开入口都要从真实入口验证，并记录命令、退出码、观察结果和未运行项。

需要从代码分支选择 P0 反例或判断已有断言能否覆盖改动时，按[变更验证](../dsh-reach-verify/SKILL.md)核对。
