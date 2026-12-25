# Changelog

本文件按发布版本记录 DSH-Reach 的用户可见变化。完整提交与比较记录见 [GitHub Releases](https://github.com/qikairo7/dsh-reach/releases) 和 [GitHub compare](https://github.com/qikairo7/dsh-reach/compare)。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## Unreleased

### 文档与元信息

- 重写中英文 README，明确目标用户、使用场景、安装要求与首次验证。
- 将发布版本历史集中到本文件。
- 更新 npm 描述与关键词，补充 DSH 质量门禁和 MITNC-1.0 徽章。
- 增加供自托管网站或文档部署的 `robots.txt`。

## v0.6.0 - 2026-12-24

### 升级注意

- 启用、具备对应能力且配置了 Key 的来源会直接调用官方账户业务端点，已有 Key 升级后可能开始按服务商套餐扣费。
- `cloudFetchEnabled` 已移除。是否使用云端抓取由各服务的启用开关、抓取开关和抓取顺序共同决定。
- 刚发布的新版可能受 pnpm `minimumReleaseAge` 冷却影响，可显式指定版本安装。

### 新增与改进

- 增加多来源搜索抓取对比与评测预览入口。
- 接入隔离 DSH 宿主 E2E 和独立复核流程。
- 完善发布包质检、受保护环境与发布结果核对。

### 问题修复

- 修复账户路由、登录提示与隔离宿主中的同名插件加载。
- 修复 PR 审查续审、启动身份等待和并发拒绝处理。

### 工程变更

- 将剩余单测迁移为可执行行为规格。
- 按实际 PR 改动生成审查产物并限制自动合入。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.5.3...v0.6.0)

## v0.5.3 - 2026-12-21

### 问题修复

- 统一版本源并阻止版本漂移。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.5.2...v0.5.3)

## v0.5.2 - 2026-12-21

### 文档

- 统一互联网访问层说明。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.5.1...v0.5.2)

## v0.5.1 - 2026-12-20

### 问题修复

- 适配 DSH `0.3.0-rc.4`。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.5.0...v0.5.1)

## v0.5.0 - 2026-12-19

### 新增与改进

- 完成桌面设置面板与搜索计次。

### 工程变更

- 接入 PR Artifacts 生成与独立复核。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.4.0...v0.5.0)

## v0.4.0 - 2026-12-18

### 新增与改进

- 加固云端抓取安全。
- 将测试与工程脚本迁移到 TypeScript。
- 收敛设置页间距并使用设计 token。

### 问题修复

- 适配 DSH `0.3.0-rc.3` 并对齐服务图标。

### 工程变更

- 完善双语使用指南和项目交接。
- 接入发布包质检并升级严格类型检查。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.3.4...v0.4.0)

## v0.3.4 - 2026-12-16

### 体验优化

- 移除已关闭的官方余额查询展示。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.3.3...v0.3.4)

## v0.3.3 - 2026-12-16

### 问题修复

- 深度模式先过滤已启用来源，再截取候选。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.3.2...v0.3.3)

## v0.3.2 - 2026-12-16

### 体验优化

- 配置 Key 后直接放行，不再预查服务余额。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.3.1...v0.3.2)

## v0.3.1 - 2026-12-16

### 问题修复

- 可用性探测覆盖全部已启用来源。
- 按官方余额字段解析预付费额度。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.3.0...v0.3.1)

## v0.3.0 - 2026-12-16

### 新增功能

- 接入 TinyFish 搜索与抓取。
- 支持按预付费余额放行账户搜索与抓取。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.2.1...v0.3.0)

## v0.2.1 - 2026-12-15

### 文档与工程

- 中文化提交规则与模板并补充英文 README。
- 改进面向中文读者的发布说明。
- 围绕 npm 安装重写项目首页。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.2.0...v0.2.1)

## v0.2.0 - 2026-12-15

### 新增功能

- 为各 Key 槽位增加独立的按量确认。
- 预留并优先使用已验证的月度免费额度。
- 支持按需查看已保存凭据的余额。
- 在拒绝复用已放弃的探测任务时避免重复请求。

### 问题修复

- 修复本地 tarball 发布路径。
- 修复槽位读数在预留提交后的缓存失效。
- 修复共享 Key 的额度结算与周期边界。
- 修复敏感参数在日志和回放中的脱敏。
- 保留服务商余额单位和计费范围。

### 工程变更

- 验证插件与 DSH `0.3.0-rc.2` 的兼容性。
- 改进架构检查、测试工具和发布产物复用。
- 统一仓库名称为 `dsh-reach`。
- 将首页改为以 npm 安装为主。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.1.0...v0.2.0)

## v0.1.0 - 2026-12-14

### 首次发布

- 提供 DeepSeek Harness 网页搜索与抓取插件。
- 支持多来源路由、凭据读取、失败回退与安全出网。
- 提供 npm 包、DSH 插件清单和基础设置界面。

[发布标签](https://github.com/qikairo7/dsh-reach/releases/tag/v0.1.0)
