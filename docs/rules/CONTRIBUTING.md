# 贡献规则

[English](CONTRIBUTING.en.md) | 中文

这份文件保存贡献的稳定规则：议题入口、提交流程、提交信息和合入条件。根目录的[参与贡献](../../CONTRIBUTING.md)只讲怎么把仓库跑起来。

## 贡献方式

- 报 Bug：用 [Bug 报告模板](https://github.com/qikairo7/dsh-reach/issues/new?template=bug_report.yml) 提交，写清复现步骤和环境。
- 提功能：用 [功能请求模板](https://github.com/qikairo7/dsh-reach/issues/new?template=feature_request.yml) 提交，描述使用场景和期望的行为。
- 改文档：文档有错、缺例子或者看不懂，直接提 PR，或者开 issue 指出是哪一页、哪一句。
- 提交代码：修 Bug、加功能、改性能，先读下面的提交流程。

用法问题先读[配置文档](../../CONFIGURATION.md)。

## 提交流程

1. Fork 仓库。
2. 从 `main` 切出分支：`git switch -c fix/short-description`。
3. 改代码，跑 `pnpm check`。
4. 提交。标题按下面的 Commit 规范写，正文末行写验证戳，用 `git commit -s` 给每个提交加 DCO 签名。
5. 把分支推到你的 fork。
6. 向本仓库的 `main` 发起 PR，PR 标题用同一套 `类型(范围): 摘要`。
7. 等 CI 和维护者审阅，通过后由维护者合入。

这个仓库接收所有人的 PR。CI 全绿、维护者审过之后，以 squash 提交合入 `main`，提交里的作者署名保留。

## Commit 规范

标题写成 `类型(范围): 摘要`。类型取修复、功能、优化、重构、文档、维护、验证之一，范围用中文写改动落在哪个区域，摘要一句话。正文可选，末尾并排两行：验证戳与 DCO 签名。

```text
<类型>(<范围>): <摘要>

<body>

Verified-by: <what you ran>
Signed-off-by: Your Name <your-email@example.com>
```

验证戳写成正文末行的 `Verified-by: 怎么验的`，比如 `pnpm check`、跑过的门禁、一次真实请求。没验就写 `Verified-by: none` 并附原因。缺这一行时 CI 在 PR 上给出提示。

### 类型

下面七个中文词是标题里的类型。英文关键字照样受理，给依赖机器人和外部贡献者用；中英两种都认，归到同一栏。

| 类型   | 用在哪         | 英文别名               |
| ------ | -------------- | ---------------------- |
| `修复` | 修 Bug         | `fix`                  |
| `功能` | 新功能         | `feat`                 |
| `优化` | 性能优化       | `perf`                 |
| `重构` | 重构，行为不变 | `refactor`             |
| `文档` | 文档           | `docs`                 |
| `维护` | 依赖、构建、CI | `chore`、`ci`、`build` |
| `验证` | 测试与门禁     | `test`                 |

### 范围

范围用中文，写受影响的区域，比如 `设置页`、`搜索路由`、`质量管线`、`贡献指南`。标题用英文别名时，范围可以用小写字母、数字和连字符，比如 `search-routing`、`deps-dev`。

### 示例

```text
功能(搜索路由): 新增按语言选择后端顺序
修复(设置页): 保存失败后重开设置页不再残留横幅
docs(contributing): rewrite the guide for the fork flow
```

### 发行说明

每条提交按类型归进四栏之一。

| 类型                   | 归到哪一栏 |
| ---------------------- | ---------- |
| `功能`                 | 新增功能   |
| `优化`、`重构`         | 体验优化   |
| `修复`                 | 问题修复   |
| `文档`、`维护`、`验证` | 其他变更   |

### DCO 签名

每个提交都要带 DCO 签名，也就是 `Signed-off-by: 姓名 <邮箱>` 这一行。`git commit -s` 会自动加。没有这一行的提交不会合入。

## 合入前检查

改完跑 `pnpm check`，退出码是 0 才算完。CI 的必过检查全过、维护者审过之后才合入。

## 真机验证

改设置页、宿主契约或出网路径后必须跑真机验证。

## 安全问题

发现漏洞不要开公开 issue，走 GitHub 的私密漏洞报告，步骤见[漏洞报告](https://github.com/qikairo7/dsh-reach/blob/main/.github/SECURITY.md)。

## 许可证

DSH-Reach 用 MIT 许可。贡献按同一许可发布，不收 CLA。见 [LICENSE](../../LICENSE)。
