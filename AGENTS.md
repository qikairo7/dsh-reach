# DSH-Reach

DSH-Reach 是 DeepSeek Harness 的搜索与抓取插件：`web_search` 和 `web_fetch` 仍是宿主的那两个工具，插件在它们背后接入多家搜索与抓取来源。

## 通用约束

- 改完跑 `pnpm check`，退出码 0 才算完成。
- 行为与功能测试放 `e2e/`，优先真实接口，桩是最后手段。
- 结论要有真跑出来的数据支撑，改动前后用表格对照。
- 文档只写代码现在怎么做，不写计划与承诺。
- 改出网与密钥边界先读 [安全边界](docs/requirements/SAFETY.md)。
- 提交前自审或评审别人的改动读 [评审规则](docs/rules/REVIEW.md)。
- 提交或评审前读 [错题本](docs/rules/LESSONS.md)，同一条教训第二次出现就按文件开头的规则升级。
- 提交流程见 [贡献规则](docs/rules/CONTRIBUTING.md)，提交信息格式见 [提交信息格式](docs/rules/COMMIT.md)。
- 审查与取证类任务先走代码索引取簇结构，再定点读文件。
- 读结构先看根目录的 [代码地图](CODE-MAP.md)；改了 import 或导出后跑 `pnpm code:map` 重新生成。
- 做只读审计前读 [只读审计](docs/rules/AUDIT.md)。
- 改到 `src/client/` 的 PR 必须先用 `node scripts/verify-live.mjs --live` 起隔离实例、再跑 `pnpm e2e:ui <会话文件>`，三条冒烟全过，结果贴进 PR 的验证节。

## 强制完成门

- 动手前先看 `git status`，把任务开始前就存在的改动当成别人的，不碰。
- 只暂存本任务的文件，提交前复核 `git diff --cached`。
- 提交标题用 `类型(范围): 摘要`，类型取修复、功能、优化、重构、文档、维护、验证七个中文词，范围用中文，提交带 `-s` 签名。
- 队友把分支推到远端、开好子议题与 PR 后停手，不合入。
- 模板、标签、文案错字这类一个提交能说清的琐碎改动，由 Lead 直接推 `main`。不开 PR，不开议题。要评审、跨文件或用户看得见的改动才开 PR。
- 在 worktree 里做的任务，结束前删掉该 worktree 及其分支；确需保留的，在回复里写明路径与原因。
- 最终回复只报告真正跑过的检查，跳过的项要说明。
