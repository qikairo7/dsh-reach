# 只读审计

这一页写给做只读审计的智能体与仓库维护者：审计只出报告，不碰工作区，也不碰 git 历史。开工前读这一页，跑构建或门禁前先记快照。

## 允许的命令

- 读文件、列目录，以及 `git log`、`git show`、`git diff`、`git blame`、`git grep`、`rg`、`fd` 这类只读检索。
- 仓库里已经有的 lint、类型检查、测试、构建命令，条件是它们不把缓存或产物写进源码树。
- 只读的代码索引查询，例如 CodeGraph 的 `explore` 与 codebase-memory 的 `search_graph`。
- 出网查询：`gh api`、`web_search`、`web_fetch`。它们不写工作区。

## 禁止的写入类操作

- 带写入语义的 flag：`--fix`、`--write`、`-w`、`prettier --write`、`eslint --fix`、`oxlint --fix`。
- 包管理器安装类命令：`install`、`add`、`ci`、`restore`、`update`。
- 改 git 的命令：`git add`、`commit`、`stash`、`checkout`、`restore`、`reset`、`clean`、`worktree`、`push`、`tag`。
- 在仓库里新建、修改、删除任何文件。报告写在仓库外，并注明路径。
- 会把缓存写进源码树的命令。必须跑构建时，改用 `git archive` 导出的副本或复制到临时目录，报告里注明结论来自副本。

## 快照与比对

- 开工前记一次快照：`git status --porcelain` 与 `git rev-parse HEAD`。
- 脚本化用 `node scripts/audit-snapshot.mjs`，它打印指纹、HEAD 与工作区条目。
- 收尾跑 `node scripts/audit-snapshot.mjs --compare <指纹>`：一致退出码 0；不一致退出码 1，并打印 HEAD 的变化与当前工作区条目。
- 指纹由 HEAD 提交号与 `git status --porcelain` 文本算出。被 `.gitignore` 忽略的产物（`dist/`、`node_modules/`）不在指纹里，收尾要手工清掉。
- 快照不一致时先还原：删掉审计新建的文件，用 `git checkout -- <文件>` 还原被改动的已跟踪文件，再跑一次 `--compare` 确认回到原指纹。

## 跑构建或门禁之前

- 先记一次 `git status --porcelain`，跑完清掉生成的产物与缓存，再记一次，两条输出要一致。
- 命令不可避免地污染源码树时，改到副本里跑，并在报告里写明。
- 跑不起来、缺工具、要联网或凭据的，记「未验证」并写清卡在哪一步。不现场装工具，不改配置，不改测试让它通过。

## 结论口径

- 每条结论给文件与行号，或配置项名与命令输出。三种状态分清楚：已确认存在、已确认缺失、未检查。
- 已确认缺失要写检索范围：搜了哪些路径、哪些文件类型、什么模式。写不出范围就降级为未检查。
- 分支保护、必过检查、部署凭据这类平台侧事实不在仓库文件里。文件里查不到的，单列成「需在平台侧确认」，不推断。
- 报告默认只在对话里输出。要落盘时写仓库外，并写清路径。
