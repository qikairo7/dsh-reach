# 参与贡献

[English](docs/CONTRIBUTING.en.md) | 中文

DSH-Reach 是 DeepSeek Harness 的搜索与抓取插件。这份指南讲怎么报问题、怎么把仓库跑起来、怎么提交改动。

## 贡献方式

- 报 Bug：用 [Bug 报告模板](https://github.com/qikairo7/dsh-reach/issues/new?template=bug_report.yml) 提交，写清复现步骤和环境。
- 提功能：用 [功能请求模板](https://github.com/qikairo7/dsh-reach/issues/new?template=feature_request.yml) 提交，描述使用场景和期望的行为。
- 改文档：文档有错、缺例子或者看不懂，直接提 PR，或者开 issue 指出是哪一页、哪一句。
- 提交代码：修 Bug、加功能、改性能，流程在下面。

用法问题先读[配置文档](https://github.com/qikairo7/dsh-reach/blob/main/docs/configuration.md)。

## 仓库结构

```text
dsh-reach/
├── .github/
├── .i18n/
├── assets/
├── config/
├── docs/
├── locale/
├── scripts/
├── src/
├── AGENTS.md
├── CONTRIBUTING.md
├── LICENSE
└── README.md
```

`src/` 放插件源码。`scripts/` 放门禁和文档生成脚本。`docs/` 放配置文档、安全边界、漏洞报告和英文文档。`config/` 放构建配置和 bundle patch。`.i18n/` 放中英配对记录。`locale/` 放界面文案。`assets/` 放 README 图片和图标。`.github/` 放 issue 模板、PR 模板和工作流。

## 开发前置

<!-- gen:facts start -->

需要 DSH `>=0.2.2-rc.5 <0.4.0-0`、Node `^22.19.0 || >=24.0.0` 和 pnpm 11.28.5。
<!-- gen:facts end -->

想在宿主里试，先装好 `dsh` 命令。

## 拉起本地开发环境

Fork 仓库，克隆你的 fork：

```bash
git clone https://github.com/YOUR_USERNAME/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` 退出码是 0，环境就准备好了。它跑类型检查、构建、语法检查、lint、格式、不变量门禁和文档一致性。

想装进 DeepSeek Harness 试，按 README 的「从源码装」做一次。[配置文档](https://github.com/qikairo7/dsh-reach/blob/main/docs/configuration.md)写了每个字段的意思。

## 真机验证

`scripts/verify-live.mjs` 把「起一个隔离实例，看设置页和两个工具在真实宿主里长什么样」固化成命令。默认只跑离线两层，动到设置页或宿主契约时再起实例。

```bash
node scripts/verify-live.mjs
node scripts/verify-live.mjs --live
node scripts/verify-live.mjs --verdict VERIFIED --evidence evidence.md
node scripts/verify-live.mjs --teardown <session file>
```

- 默认跑 `scripts/check-invariants.mjs` 与 `e2e/replay.mjs`，每个检查项打一行「基线、处理、差值、阈值」，最后一行是 `VERIFIED`、`NOT VERIFIED` 或 `INCONCLUSIVE` 之一，退出码依次为 0、1、2。
- `--live` 在 `%TEMP%\dsh-reach-verify\<主张名>\` 下建隔离 home，构建并打包插件，装进隔离 profile，起 `dsh web --no-open --port 0`，把地址、进程号与临时目录写进会话文件并打印路径；冒烟清单在同目录的 `verify-live/features.mjs`。
- `--verdict` 把证据与结论写进产物目录；`--teardown` 先看会话文件里的端口：端口还在监听才按进程号停实例，端口已经不监听就按实例已退出处理，不结束任何进程；随后删临时目录与产物目录，再核对端口已释放。三种失败（找不到 dsh、端口被占用、安装包不存在）都会给出原因并以 `INCONCLUSIVE` 收尾。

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

验证戳写成正文末行的 `Verified-by: 怎么验的`，比如 `pnpm check`、跑过的门禁、一次真实请求。没验就写 `Verified-by: none` 并附原因。缺这一行时 CI 在 PR 上给出提示。评审规则见[评审规则](docs/REVIEW.md)。

### type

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

### scope

范围用中文，写受影响的区域，比如 `设置页`、`搜索路由`、`质量管线`、`贡献指南`。标题用英文别名时，范围可以用小写字母、数字和连字符，比如 `search-routing`、`deps-dev`。

### 示例

```text
功能(搜索路由): 新增按语言选择后端顺序
修复(设置页): 保存失败后重开设置页不再残留横幅
docs(contributing): rewrite the guide for the fork flow
```

### 发行说明

`scripts/release-notes.mjs` 按类型把每条提交归进四栏之一。

| 类型                   | 归到哪一栏 |
| ---------------------- | ---------- |
| `功能`                 | 新增功能   |
| `优化`、`重构`         | 体验优化   |
| `修复`                 | 问题修复   |
| `文档`、`维护`、`验证` | 其他变更   |

## 代码风格

源码由 oxlint、prettier 和 tsc 守着，命令都在 `pnpm check` 里。

- 不写代码注释，意图靠命名、函数和类型表达。
- 不写单元测试。行为与功能测试放 `e2e/`，跑真实用户路径，优先真实接口而不是桩。
- 结论要有真跑出来的数据，改动前后用表格对照差异。
- 改了 `src/catalog.ts` 或 `src/settings.ts`，跑 `pnpm docs:gen`。
- 文档中英成对，一次 PR 里把两边都改掉。

## DCO 签名

每个提交都要带 DCO 签名，也就是 `Signed-off-by: 姓名 <邮箱>` 这一行。`git commit -s` 会自动加。没有这一行的提交不会合入。

提交前确认 Git 里的姓名和邮箱是真实的：

```bash
git config user.name "Your Name"
git config user.email "your-email@example.com"
```

## 安全问题

发现漏洞不要开公开 issue。凭据泄漏、私网绕过、页面内容被当成指令执行，都算安全问题。走 GitHub 的私密漏洞报告，步骤见[漏洞报告](https://github.com/qikairo7/dsh-reach/blob/main/docs/SECURITY.md)。查询会发往哪些主机、直连抓取拦了什么，见[安全边界](https://github.com/qikairo7/dsh-reach/blob/main/docs/SAFETY.md)。

## 许可证

DSH-Reach 用 MIT 许可。贡献按同一许可发布，不收 CLA。见 [LICENSE](LICENSE)。
