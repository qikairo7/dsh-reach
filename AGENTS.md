# DSH-Reach 开发规则

什么时候读本文：在本仓库定位代码、修改文件、运行验证、提交或审查前，先读本文并按路由表读取命中的局部规则或短文档。

## 仓库定位

本仓库是 DeepSeek Harness（DSH）的多来源网页搜索与抓取插件，核心交付 `web_search` 和 `web_fetch`。后端是运行在宿主进程内的单个 Cordis 插件实例，浏览器客户端只提供设置页与调用批注，不新建独立后台进程。

## 按需阅读

| 改动或场景                                   | 先读                                             | 本地验证入口                                                                              |
| -------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| 任意任务环境搭建、提交钩子                   | [CONTRIBUTING.md](./CONTRIBUTING.md)             | CI `check.yml` 远端检查                                                                   |
| 服务端工具、路由、来源、配额、凭据或出网策略 | [src/AGENTS.md](./src/AGENTS.md)                 | `node scripts/e2e-run.ts --target logic --no-coverage-gate <测试文件>`                    |
| 设置页、交互状态、样式变量、图标或文案       | [src/client/AGENTS.md](./src/client/AGENTS.md)   | `node scripts/e2e-run.ts --target desktop --no-coverage-gate <测试文件>`                  |
| 检查脚本、测试选择、钩子或 CI 工作流         | [scripts/AGENTS.md](./scripts/AGENTS.md)         | `pnpm check:standards`                                                                    |
| 代码审查、复审或 PR 意见裁决                 | [REVIEW.md](./REVIEW.md)                         | `pnpm review:quality`                                                                     |
| 站点路由、X 访问方式或私网安全边界           | [docs/native-web.md](./docs/native-web.md)       | `node scripts/e2e-run.ts --target logic --no-coverage-gate tests/network-security.e2e.ts` |
| 宿主版本范围或 peerDependencies 兼容         | [docs/compatibility.md](./docs/compatibility.md) | `node scripts/check-compatibility.ts`                                                     |
| 合并权限、绿区规则、审查证据或发布恢复       | [docs/engineering.md](./docs/engineering.md)     | `pnpm check`                                                                              |
| 修改设置项、依赖或许可证说明                 | [CONTRIBUTING.md](./CONTRIBUTING.md)             | `pnpm docs:generate` 后 `pnpm check:readme`                                               |
| PR 交付验收与发版前全量验收                  | [CONTRIBUTING.md](./CONTRIBUTING.md)             | 远端 GitHub Actions；全量 E2E 仅发版前运行                                                |

## 通用约束

- 一个可独立验收与回退的垂直变更使用一个分支和一个 PR，不往主干合入半成品；后续修正提交到同一分支。
- 单次业务源码（`src/` 下手写 TypeScript）新增与修改合计不超过 1500 行；纯删除行、测试、生成区块和锁文件不占该额度，总非锁文件差异上限 4500 行。纯删除清理任务不拆碎，超预算的新增功能按完整垂直切片拆分。
- 业务规则收口在服务端单一归属，视图层不写业务规则与网络写入；有限互斥状态用字符串字面量联合与判别联合（受 `erasableSyntaxOnly` 约束不使用 TS `enum`），独立二值属性可用布尔值。
- 界面颜色优先用宿主 `--dsw-alias-*` 变量，自有 `--dshws-*` 只管间距、字号、行高、圆角和动效；有背景填充不叠装饰边框（输入框边界、焦点环、`forced-colors` 除外），显隐过渡遵守 `prefers-reduced-motion`。
- 紧凑且语义唯一的辅助动作可用纯图标（必须有 `aria-label`）；保存、验证、清除凭据等有后果的动作保留文字。
- 每个手写代码文件不超过 500 行；TypeScript、脚本和 YAML 零注释；文档每篇不超过 500 行、最多一层子目录（`docs/<主题>/<子页>.md`）并在首句写明何时阅读。
- 规则入口只准使用 `AGENTS.md`，审查规则只准使用根 `REVIEW.md`；禁止新增 `CLAUDE.md`、`.cursorrules`、`AGENTS.override.md` 等平行规则文件。规则只写机器难判的边界与阅读路由，能写成检查器的重复错误直接写进检查器。
- 新功能和 Bug 修复在同一变更补齐回归测试、必要日志/诊断埋点（脱敏且不记录密钥或完整敏感 Cookie）与受影响文档；禁止编写单元测试，回归测试必须经 E2E 入口从公开入口或 CLI 子进程验证真实行为；文档无契约变化时在 CHANGELOG 记修复，不凑新文档。
- 给人看的界面文案进 `src/client/locale.ts` 与 `locale-zh.ts` 成对维护；代码标识符、错误码和内部状态键用稳定英文，不用本地化文案做控制分支匹配。
- 同一错误第二次复发时优先补行为回归测试、类型约束或确定性 AST 检查；新增检查报错必须给出违规位置和具体修法。
- 验证必须附真实运行证据（提交 SHA、实际命令、退出码、报告或日志路径与摘要），禁止只写“已测通过”；局部 `--fast` 或无覆盖率运行不得冒充全量验收。

## 安全与授权卡点

- 凭据只经 `ctx.credentials` 或环境变量解析，Cookie 与密钥不写入日志、截图、测试输出或公开查询；本插件 SSRF 私网拦截、出网限制和凭据隔离不得削弱。
- X 登录态 Cookie 只发往 `x.com`，FxEmbed 只接收公开帖子 ID 且不带 Cookie，登录态内容不写入公共缓存。
- 内部废弃代码、死导出和转发垫片直接删干净；对外公开契约（`engines.dsh`、peerDependencies、已发布的用户配置键与持久格式）变更须先取得主人批准。
- 常规本地实现与测试在独立 worktree 自主推进；提交不加 AI 署名，不提交无关改动。
- 日常实现与 PR 验证一律交由 GitHub Actions 远端执行，不在开发者本机运行 E2E、测试套件、`test:changed` 或 `prove-fix`；`scripts/local-e2e-gate.ts` 在非 GitHub Actions 环境硬拒绝本机运行（退出码 78），仅主人明确要求本地复现并显式设置 `DSH_LOCAL_E2E=1` 才放行。全量 E2E 只在发布前由 `publish.yml` 在远端触发并核验。
- 远端 push、创建或合并 PR、改写历史、修改 GitHub 仓库/分支保护设置、访问或轮换凭据、正式发布及红线合并，必须取得主人当次明确授权；已获授权的绿区长期授权按既有条件执行。

## 维护本文件

- 根 `AGENTS.md` 不超过 80 行，局部白名单 `AGENTS.md` 不超过 50 行，`REVIEW.md` 不超过 60 行；超限时把细则移入对应主题文档或局部规则，只在这里保留触发链接。
- 规则与代码冲突时以已确认需求和代码事实核对后同步修正，不擅自放宽安全断言或检查器通过条件。
