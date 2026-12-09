# 错题本

这页记 DSH-Reach 自己的错题：夜审任务每天 03:30 Asia/Taipei 复盘过去 24 小时合入 `main` 的提交，把返工的、不该合的、验证太弱的判断写成条目。只给智能体读，只写中文，没有英文版。

- 谁更新：自动化任务 `schedule-662e4d33` 每晚在新会话里跑一次，只往本文件追加条目，开 PR 停在待合入，不直接合入 `main`。
- 条目格式：二级标题写一句能照做的规则；正文三行，`- 证据：` 写 PR 号、提交号、文件与行、命令输出，`- Seen：` 写次数与每次的日期和出处，`- 升级：` 写第二次出现时往哪走。做对的条目用 `- Done right：` 记次数，不参与升级。
- 升级规则：同一条教训出现 2 次（Seen 2×）就升级。能落成门禁或用例的，先做实现并开 PR；只能靠判断的，提一个把这条写进 `docs/rules/REVIEW.md` 的 PR。两种 PR 都停在待合入。
- 常设议题：#47“错题本夜审记录”。每晚的 PR 第一行写 `Refs #47`，不写 `Closes`。
- 只收真发生过的、有出处的教训；一次都没复现的猜测不进这里。

## L1 说“已经有门禁拦着”时，先造一次最小违规看它真拦不拦

- 证据：PR #34（2026-12-08，合入提交 `2bfc34b`）把评审规则从 44 条精简到 36 条，被删的 13 条逐条造最小违规跑门禁。8 条有阻断门禁接替（C01、C03、C05、D01、D05、D08、D09、D10）。5 条没有（B02、B07、B08、C02、D02）。B02 与 D02 只有观察模式门禁报，C02 的第一组红是夹具调用序号漂移、不算拦截。已按 `main` 原文加回，逐条变异表见 PR #34 正文与 `t1b-mutation.md`。第二次是 PR #49（2026-12-09，合入提交 `07a3147`）删评审规则 D02 时只变异了“effect 要返回清理”半句。这半句有 check-effect-cleanup 的 C164 接替。“客户端闭包不许藏可变状态”半句没有任何门禁接，Lead 核 diff 时拦下，只准删前一半。
- Seen：2×（2026-12-08，PR #34；2026-12-09，PR #49）。
- 升级：已升成确定性检查 C200：PR 的 diff 删掉或改写 `docs/rules/REVIEW.md` 规则行时，`scripts/pr-contract.mjs` 要求 PR 正文有一节标题含“变异”，且每个被删或改写的规则编号都在正文出现，否则红；见 `scripts/check-pr-contract.mjs` 的用例与 round3 的 `n5-retro-gates.md`。

## L2 消融或评测的派单要把禁令写进派单正文，不能只写在协议文件里

- 证据：2026-12-08 的文本审计消融实验，预登记文件写了“不许读证据目录”，前 16 次运行的派单末尾漏了这一条，评审任务的派单还要求把发现表存进证据目录。审计判 7 次无效（b-t2-2 与六格评审），同格补跑。“开跑后更正”两节把禁令逐字加进派单，见预登记文件第 311 行与第 321 行。
- Seen：1×（2026-12-08）。
- 升级：到 2 次时，做成派单模板检查（派单正文必须含全部禁令条目）；做不成再提 `docs/rules/REVIEW.md` 的派单规矩 PR。

## L3 做对了：合入 PR 用 `--match-head-commit` 锁定审过的提交

- 证据：PR #34（head `de3badab`，合入 `2bfc34b`，2026-12-08T08:18:24Z）的合入记录里，PR 的 head 与核过的提交一致。PR #42（head `3df2431`，合入 `078f19e`，2026-12-08T16:45:11Z）与 PR #44（head `fd20ba5`，合入 `15d501b`，2026-12-08T16:55:06Z）的合入记录也一样。审的过程中有人再推，合入直接失败，没审过的代码进不来。
- Done right：3×（PR #34、#42、#44）。

## L4 工作流改动要用一次真实事件验证，YAML 解析和手动触发证明不了触发器可用

- 证据：PR #25（`0482b19`）给依赖自动合入用 `pull_request_target`，合入后三个已开 PR 上都是 `startup_failure`（run 47942585917、47950519651、47955454949），注解为 `GitHub restricts pull_request_target on public repositories by default`；3 小时后 PR #29（`dfaf929`）换成 `.github/workflows/dependabot-auto-merge.yml` 第 4-5 行的 `workflow_run: workflows: ['01. Checks']`。原 PR 的验证只有 11 个工作流 YAML 解析通过和本 PR 的 CI 全过，没有一次真实事件。
- Seen：1×（2026-12-08，PR #25 → #29）。
- 升级：到 2 次时写一个触发器核对检查（列出 `.github/workflows/*` 的 `on:`，对照平台对公开仓库默认禁用的触发器表），做不成再提 `docs/rules/REVIEW.md` 规则。

## L5 用例里的死地址写字面 IP，别写域名

- 证据：PR #46（`aaf0678`）在 `scripts/provider-contract/cases-tools.mjs` 的 E6 用例写入两条死链 `https://i0.hdslb.com/bfs/subtitle/dead.json` 与 `aborted.json`，每次运行都要真实 DNS。PR #61（`a926056`）改成 `https://1.1.1.1/...`（现第 325、338 行），正文实测注入 lookup 计数：字面地址 lookup 0 次、主机名 `https://example.invalid/x` 1 次，改后同门禁连跑 30 次 0 失败、max 835 ms，不再有 568 ms 级单点。
- Seen：1×（2026-12-09，PR #46 → #61）。
- 升级：到 2 次时加一条扫描 e2e/ 与 scripts/ 用例 URL 的门禁，主机名必须走字面 IP 或白名单；做不成再提 `docs/rules/REVIEW.md` 规则。

## L6 门禁的解析器改写后，要用每一种合法写法各造一条最小违规

- 证据：`77b2e04`（2026-12-07 15:05）把 `scripts/check-method-signatures.mjs` 改成 token 扫描，只认 `Identifier` 紧跟 `(`；PR #61 补上泛型方法、`#私有名`、字符串字面量名、getter 返回类型、setter 参数五类，现第 153 行的 `NAME_KINDS` 才是本次扩成的三种。16 条语料里 G5、G7、G8、G9、G16 改前 PASS、改后 FAIL，全量 src 从 4 组 123 方法变成 11 组 185 方法，并暴露 `src/providers/zhihu.ts` 两个子类 getter 返回类型不一致。
- Seen：1×（2026-12-09，`77b2e04` → PR #61）。
- 升级：到 2 次时把“解析器形状语料”做成新增门禁的必带项（泛型、私有名、字面量名、get/set 各一条），或加一条检查；做不成再提 `docs/rules/REVIEW.md` 规则。

## L7 搬移测试接缝时，别把只为门禁存在的导出留在生产代码里

- 证据：PR #51（`71a8c88`）把三个站点工具的发送骨架并进 `src/tools/wire.ts`，`setSenderForTests` 随接口与实现一起搬（`git show 71a8c88 -- src/tools/wire.ts` 里有 `+ setSenderForTests(fn: WireSender): () => void;`）；1 小时后 PR #57（`84f33b3`）删掉它，改成 `createWireSender(config, sender?)` 构造注入（现第 52 行），`git grep setSenderForTests -- src` 从 2 处降到 0，`check-orphan-exports` 的 gate-only 白名单从 4 项降到 3 项。
- Seen：1×（2026-12-09，PR #51 → #57）。
- 升级：到 2 次时加一条门禁：`src/` 不允许导出名字带 `ForTests` 的符号，或要求 gate-only 导出登记理由与清理计划；做不成再提 `docs/rules/REVIEW.md` 规则。

## L8 做对了：复核新分支时先问“这个分支有没有被任何探针执行”

- 证据：PR #57 的钉地址验证只证明拦截路径（改后 `loopbackHits=0`、请求发往钉住的地址后失败），正向路径没有被任何探针跑过。Lead 复核 diff 时发现，另写探针在回环服务器上跑通钉地址发送、响应包装、读回与解析的 GET 与 POST，才合入。
- Done right：1×（2026-12-09，PR #57）。
