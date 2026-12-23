---
name: dsh-reach-development
description: "修改 DSH-Reach 的 search provider、fetch provider、设置、凭据、云端策略或宿主接线时使用。"
---

# DSH-Reach 开发

按任务读取源码：

- 宿主注册和 provider 组装：`src/index.ts`
- 自动搜索与抓取：`src/providers/router.ts`、`src/routingPolicy.ts`
- 预算、额度、预付余额和 keyed 路径：`src/freeBudget.ts`、`src/quota.ts`、`src/quotaStore.ts`、`src/catalog.ts`
- 云端抓取安全：`src/cloudPolicy.ts`
- 插件详情页的设置区：`src/client/`
- 默认接线：`config/cordis.patch.yml`
- 用户目标验收：`tests/*.e2e.ts`；确定性契约：`e2e/contracts/`；旧严格回放：`pnpm e2e:replay`

实现前确认用户可见入口、预算与额度、预付余额和 keyed 路径、出网影响及失败回退。修改后运行 `pnpm check` 和 `pnpm e2e`，涉及旧回放时补 `pnpm e2e:replay`。复杂设计先审，完成后由未参与实现的 agent 从公开入口独立运行验收；安全、费用、隐私、权限、CI 和发布另做专项核对。记录命令、退出码、观察结果和未运行项。

需要从代码分支选择 P0 反例或判断已有断言能否覆盖改动时，按[变更验证](../dsh-reach-verify/SKILL.md)核对。
