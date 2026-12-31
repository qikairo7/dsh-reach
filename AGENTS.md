# DSH-Reach 开发规则

什么时候读本文：在本仓库定位代码、修改文件、运行验证、提交或审查前，先读本文。机器可判的规则已收敛在下方规则清单中，由代码自动执行，模型不需逐条背诵散文细节。

## 仓库定位

本仓库是 DeepSeek Harness（DSH）的多来源网页搜索与抓取插件，核心交付 `web_search` 和 `web_fetch`。后端是运行在宿主进程内的单个 Cordis 插件实例（`src/index.ts` 的 `apply`），浏览器客户端提供设置页与调用批注。

## 按需阅读

| 改动或场景                             | 先读                                         | 验证方式                                         |
| -------------------------------------- | -------------------------------------------- | ------------------------------------------------ |
| 服务端工具、来源、凭据、配额、网络策略 | `src/AGENTS.md`                              | GitHub Actions 远端集成测试                      |
| 设置页、交互、样式变量、文案           | `src/client/AGENTS.md`                       | GitHub Actions 远端浏览器流程                    |
| 检查脚本、测试入口、CI 工作流          | `scripts/AGENTS.md`                          | `node scripts/check-rules.ts` 与远端 `check.yml` |
| 契约规则清单与锚点维护                 | `config/rule-manifest.ts`                    | `node scripts/check-rules.ts`                    |
| 合并、发布与发版前探索                 | [docs/engineering.md](./docs/engineering.md) | GitHub 原生自动合并与 `publish.yml`              |

## 通用约束

- 一个垂直变更一个分支和一个 PR，后续修正提交到同一分支；CI 全绿后由 GitHub 自动合并，不需要维护者逐次口头批准。
- 单次业务源码新增与修改合计不超过 1500 行；每个手写代码文件不超过 500 行；TypeScript、脚本和 YAML 零注释；文档不超过 500 行并在首段写明何时阅读。
- 界面颜色用宿主 `--dsw-alias-*` 变量；界面文案在 `src/client/locale.ts` 与 `locale-zh.ts` 成对维护。
- 规则入口只准使用白名单 `AGENTS.md`，禁止 `CLAUDE.md`、`.cursorrules`、`AGENTS.override.md` 等平行文件。

## 安全与授权卡点

- 凭据只经 `ctx.credentials` 或环境变量解析，Cookie 与密钥不写入日志、截图或测试输出；SSRF 私网拦截与凭据隔离不得削弱。
- X 登录态 Cookie 只发往 `x.com`；登录态内容不写入公共缓存。
- 远端 push、发布或修改仓库安全设置须取得主人明确授权；已批准方案的 PR 开启 GitHub 原生自动合并后由 CI 自动合入。

## 契约规则清单（由 scripts/check-rules.ts 生成，禁止手改）

<!-- RULE_MANIFEST:BEGIN -->

| ID                      | 规则                                     | 执行层 | 执行器                             | 行为承诺                                                                                               |
| ----------------------- | ---------------------------------------- | ------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------ |
| no-unit-tests           | 禁止单元测试，只保留集成与端到端行为测试 | lint   | `config/oxlint-contracts.mjs`      | 测试必须从公开入口、宿主或浏览器验证用户可观察行为；禁止 node:test/vitest/jest，禁止 import 内部模块。 |
| cli-process-tests       | 脚本测试只走子进程 CLI                   | lint   | `config/oxlint-contracts.mjs`      | 测试脚本行为时通过子进程调用脚本入口核对退出码与公开输出，不 import scripts/ 内部函数。                |
| server-purity           | 服务端运行时不启动子进程                 | lint   | `config/oxlint-contracts.mjs`      | src/ 下业务代码禁止引入 child_process 与 worker_threads；浏览器宿主集成由隔离测试运行器负责。          |
| no-approval-bureaucracy | 禁止审批回执与绿区分类机器回流           | lint   | `config/oxlint-contracts.mjs`      | 合并只看确定性 CI 检查是否全绿；禁止绿区/红线审批、签名回执、覆盖率百分比门禁。                        |
| module-direction        | 模块依赖方向与文件行数上限               | check  | `scripts/check-standards.ts`       | 服务端不依赖客户端；运行时文件不超 500 行；仓库文件与目录在白名单内。                                  |
| official-endpoint-keys  | 凭据只发往对应官方端点                   | test   | `tests/security-boundaries.e2e.ts` | 非官方 baseURL 或伪装域名绝不携带 API Key、Cookie 或登录令牌。                                         |
| private-network-guard   | 私网与回环地址默认拦截                   | test   | `tests/security-boundaries.e2e.ts` | 公网抓取与云端代抓拒绝私网、回环与内网解析地址，云代抓不携带站点登录态跨域跳转。                       |
| opt-in-telemetry        | 匿名错误上报默认关闭且脱敏               | test   | `tests/session-and-state.e2e.ts`   | 未经用户在设置页显式开启，不向外部错误平台发送任何请求；开启后仍脱敏本地路径与凭据。                   |
| manifest-consistency    | 规则清单与执行器锚点一致                 | check  | `scripts/check-rules.ts`           | AGENTS.md 的规则区块与 rule-manifest.json 由清单生成，每条规则的执行器位置与锚点必须真实存在。         |

<!-- RULE_MANIFEST:END -->
