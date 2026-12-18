<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/wordmark-light.png">
  <img src="https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/wordmark.png" alt="DSH-Reach" width="300">
</picture>

### 在 DeepSeek Harness 中搜索网页、读取原文、核对出处

[快速开始](#快速开始) · [使用示例](#使用示例) · [配置与安全](#配置与安全) · [文档](#文档) · [English](README.en.md)

</div>

DSH-Reach 是 DeepSeek Harness 的搜索与抓取插件。它保留宿主的 `web_search` 和 `web_fetch`，接入多个来源，让 Agent 能搜索网页、读取正文并返回可核对的来源链接。

- 默认无需 Key 即可开始使用。匿名通道仍受每日免费额度或服务端限流约束，自动路由没有额外付费兜底。
- 搜索支持逐步补源、逐家快速查找和多来源综合。
- 抓取先尝试本机直连，再按配置使用云端正文抽取。云端抓取默认关闭。

### DSHQ 99/100

本仓库的 DSHQ 2.1.3 本地门禁得分为 99/100，运行条件为 `mock` 和 `best-effort` 隔离。这个分数不代表真实 DSH 兼容性，`compatibility` 仍为 `untested`，也没有运行兼容矩阵。

门禁使用 `@dshq/core` 2.1.3 的项目补丁，补丁只把 `connection.authentication` 加入 `DSH_SERVICES`。原版 DSHQ 2.1.3 会把该服务报为 `graph/missing-service`，对当前包得 69/100。复测运行 `pnpm check:dshq`。查看[项目补丁](https://github.com/qikairo7/dsh-reach/blob/main/patches/@dshq__core@2.1.3.patch)和 [DSHQ 官方仓库](https://github.com/Seramys/dshq)。

## 快速开始

<!-- gen:facts start -->

需要 DSH `>=0.2.2-rc.5 <0.4.0-0 || 0.3.0-rc.2 || 0.3.0-rc.3`、Node `^22.19.0 || >=24.0.0` 和 pnpm 11.28.5。
<!-- gen:facts end -->

从 npm 安装。`dsh plugin` 会转发给当前 profile 目录里的 pnpm，不需要预先全局安装插件。

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

`web` 是示例 profile。换成实际使用的 profile 后运行命令，再重启 DSH。在插件详情页打开设置，确认 DSH-Reach 已启用，云端抓取保持关闭。

### 快速验证

在 DSH 新会话中发送以下任务。

```text
搜索 DeepSeek Harness 的插件安装文档，读取最相关页面的原文，并在结论后附上来源链接。
```

DSH-Reach 接通后，会话会返回搜索结果、可打开的来源链接和对应引用。只出现工具名或链接，不能证明抓取成功。

## 使用示例

搜索并核对技术资料：

```text
核对 DSH 当前支持的 Node.js 版本。优先阅读官方文档，并逐项给出链接。
```

读取指定页面：

```text
读取 https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.md，提炼安装、检查和提交步骤，并保留命令原文。
```

## 配置与安全

搜索默认使用 `auto`，抓取默认使用 `fast`，云端抓取默认关闭。设置入口、默认值和路由说明见[配置参考](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md)。

- Key 由宿主凭据库管理。配置文件只保存引用名，读取不到凭据时才使用同名环境变量。已保存的 Key 不回显，也不写入缓存键或日志。
- 搜索词和网址只在对应来源实际执行请求时离开本机。启用云端抓取后，公开网址才会发送给所选的云端来源。
- 云端抓取拒绝私网地址、解析到私网的域名、带凭据或签名的链接、登录墙和挑战页。安全拒绝之后不会换一家云端来源绕过限制。
- `DSH_WEB_HTTP_ALLOW_PRIVATE` 只用于调试直连抓取，不放开云端授权。普通使用不要启用。

完整出网主机和发送内容见[安全边界](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md)。真实配置与验收步骤见[操作指南](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md)。

## 文档

- [操作指南](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md)
- [配置参考](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md)
- [安全边界](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md)
- [参与贡献](https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.md)
- [问题反馈](https://github.com/qikairo7/dsh-reach/issues)

项目使用 [MIT 许可](https://github.com/qikairo7/dsh-reach/blob/main/LICENSE)。
