# 贡献规则

[English](CONTRIBUTING.en.md) | 中文

这份文件只讲提交流程与合入条件。提交信息的格式见[提交信息格式](COMMIT.md)。根目录的[参与贡献](../../CONTRIBUTING.md)只讲怎么把仓库跑起来。

议题入口见根目录的[参与贡献](../../CONTRIBUTING.md)。

## 提交流程

1. Fork 仓库。
2. 从 `main` 切出分支：`git switch -c fix/short-description`。
3. 改代码，跑 `pnpm check`。
4. 写提交信息，格式见[提交信息格式](COMMIT.md)。标题形状与正文末行的验证戳都在那里。
5. 用 `git commit -s` 提交，给每个提交加 DCO 签名。
6. 把分支推到你的 fork。
7. 向本仓库的 `main` 发起 PR，PR 标题用同一套 `类型(范围): 摘要`。
8. 等 CI 和维护者审阅，通过后由维护者合入。

这个仓库接收所有人的 PR。CI 全绿、维护者审过之后，以 squash 提交合入 `main`，提交里的作者署名保留。

## 仓库内的流程脚本

仓库内的改动走两条命令，固定步骤交给脚本。`pnpm pr:open` 依次建子议题、设成 Task 类型、挂到跟踪议题、开 PR，打印子议题号、PR 号与链接；`pnpm pr:land` 核对 PR 为 OPEN、`mergeStateStatus` 为 CLEAN、检查全绿之后，按锁头提交 squash 合入，再把本地 `main` 快进。

```bash
pnpm pr:open --title '功能(范围): 摘要' --body-file body.md --label gates --milestone '里程碑名' --tracking 107 --branch fix/short-description
pnpm pr:land --pr 512 --body-file merge.md
pnpm pr:land --pr 512 --body-file merge.md --what-if
```

`pr:land` 只核对不合入时加 `--what-if`。

## 合入前检查

改完跑 `pnpm check`，退出码是 0 才算完。CI 的必过检查全过、维护者审过之后才合入。

- lint、类型检查和测试没全过之前不做代码审查，先让检查变绿再送审。
- 修缺陷先写一条能跑红的用例再改代码，看见它先红后绿才算修对。
- 一个 PR 的改动不超过 400 行，超了要在正文写 `超出行数` 小节并附红绿输出或实测数据。
- 代码评审者的模型厂商不能与作者相同，不同厂商才不容易漏掉同一类问题。

## 代码风格

代码风格与测试口径见根目录 [AGENTS.md](../../AGENTS.md)。

## 真机验证

改设置页、宿主契约或出网路径后必须跑真机验证。真机验证怎么跑见 `node scripts/verify-live.mjs --help`。改到 `src/client/` 界面冒烟走 `pnpm e2e:ui <会话文件>`（会话文件由同一脚本 `--live` 打印）。

## 安全问题

发现漏洞不要开公开 issue，走 GitHub 的私密漏洞报告，步骤见[漏洞报告](https://github.com/qikairo7/dsh-reach/blob/main/.github/SECURITY.md)。

## 许可证

DSH-Reach 用 MIT 许可。贡献按同一许可发布，不收 CLA。见 [LICENSE](../../LICENSE)。
