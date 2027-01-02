# 安装、升级与卸载

什么时候读本文：安装、核对、升级或卸载 DSH-Reach，以及处理发布冷却和旧配置迁移时阅读本文。

## 环境与安装

先核对 [README 安装要求](../README.md#安装) 中的 DSH、Node.js 和宿主网页工具包条件，并运行 `dsh --version` 确认当前宿主版本。标准 bundle 已包含 `@deepseek-ai/dsh-tool-web`，自定义 profile 需要自行提供。

以下命令中的 `web` 是示例 profile 名，执行前替换为实际名称。安装后重启 DeepSeek Harness，确认插件已启用。

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

如果找不到网页工具，先核对当前 profile 是否加载 `@deepseek-ai/dsh-tool-web`，再查询该 profile 实际安装的插件版本。

```bash
dsh plugin --profile web why @qikairo7/dsh-reach
```

## 升级前检查

先阅读 [版本变更](../CHANGELOG.md)，核对已有凭据、抓取权限和可能发生的费用。旧配置中的 `cloudFetchEnabled` 已移除；是否使用云端抓取由各来源的启用开关、搜索与抓取开关及顺序共同决定，具体字段见 [配置字段](./configuration.md)。

```bash
dsh plugin --profile web update @qikairo7/dsh-reach@latest
```

如果新版本刚发布却无法安装，检查当前 profile 和全局 pnpm 的 `minimumReleaseAge` 冷却设置。等待冷却结束、调整用户配置，或显式安装目标版本。仓库开发设置不会覆盖用户配置。

## 卸载

确认 profile 名称后执行卸载并重启宿主。若不再使用相关服务，另行撤销或移除已保存凭据，避免账户继续保留不必要的访问能力。

```bash
dsh plugin --profile web remove @qikairo7/dsh-reach
```

## 从源码运行

源码环境、离线回放、隔离桌面测试和提交检查入口见 [贡献指南](../CONTRIBUTING.md)。需要修改来源、搜索策略或排障时，继续阅读 [配置与排障指南](./configuration-guide.md) 和 [安全与数据出网](./safety.md)。
