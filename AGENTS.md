# DSH-Reach 开发地图

在仓根执行下列命令。按改动范围选择对应入口。

## 宿主与插件

- DSH 宿主提供 `web_search` 和 `web_fetch`，插件向宿主注册搜索和抓取来源。
- `src/index.ts` 的 `apply` 在宿主进程内装配单个 Cordis 插件实例，资源随实例释放。
- 服务端负责来源选择、凭据、配额和网络策略。客户端负责设置草稿与调用批注。
- 新增来源沿用现有路由和请求预算，确保切换来源后仍受同一次调用的限制。

## 服务端

修改工具、来源或出网策略时读 [服务端边界](src/AGENTS.md)。

- 注册来源看 `src/providers/registry.ts`。
- 搜索选路看 `src/providers/autoSearch.ts`，抓取回退看 `src/providers/router.ts`。
- 请求预算看 `src/attemptPolicy.ts` 和 `src/deadline.ts`。
- 凭据解析看 `src/credentials.ts`，出网与重定向校验看 `src/host.ts` 和 `src/http.ts`。
- X 会话看 `src/providers/xSession.ts`，登录态响应与公共缓存隔离。

## 设置与界面

- 改配置先核对 `src/settings.ts` 和 `src/settingsSpec.ts`。
- 改设置页或批注时读 [客户端边界](src/client/AGENTS.md) 和 [界面设计](docs/ui-design.md)。
- 编辑中的值由 `src/client/draft.ts` 和 `src/client/page-state.ts` 管理。
- 管理接口看 `src/routes.ts`，批注接口看 `src/callAnnotationRoute.ts`。

## 工程与契约

- 改检查脚本、配置或工作流时读 [脚本与 CI](scripts/AGENTS.md)。
- 改业务不变量时核对 `.ael/*.k` 和对应的行为测试。
- 改规则或执行器时从 `config/rule-manifest.ts` 追踪锚点。
- 改宿主版本范围时读 [兼容矩阵](docs/compatibility.md)。
- 提交 PR、核对合并条件或准备发布时读 [工程维护](docs/engineering.md)。
- 代码审查、复审或 PR 意见裁决时读 [审查边界](REVIEW.md)。

## 本地 Agent 工作流

- 本地任务起始与交接先运行 `pnpm dev:doctor:tools`，核对 CodeGraph 同步状态、查询结果与本地 MCP 配置。该命令仅用于本机具备 CodeGraph 与 Codex 的环境，普通贡献者与 CI 不依赖个人 MCP。
- 读源码前显式执行 `codegraph sync`，以项目绝对路径调用 CodeGraph 查询目标并完整读取相关输出，改动后再次同步。不要自动建索引或重建；失败、索引缺失或不可用时报告缺口并回源。
- CodeGraph 是唯一主索引。同步 MCP 不可用或结果有疑问时明确报告缺口，改用 CodeGraph CLI 并回源；CLI 健康不能替代实际会话验证。
- 首次使用 Serena 先调用 `initial_instructions`，再以只读精确符号查询复核；经授权仅可增加 `rename_symbol`、`replace_symbol_body` 做精确符号编辑，Shell、Memory、`replace_content` 等其他工具保持关闭。本地设置要求与恢复步骤见 [工程维护](docs/engineering.md)。

## 业务逻辑重构

- 后续业务逻辑先判断抽象是否有效，仅消除无效抽象。按同一业务范围（计入拆出或迁移的辅助函数）对比重构前后，力争分支数与有效代码行数各降至原来的 1/2～1/4，未达须说明原因。
- 不得压行或转移复杂度，保留业务语义、安全边界、错误处理与有效断言。
- 优先使用严格类型、可区分联合与穷尽处理，拒绝断言绕过与滥用可选字段。
- 审查 AI 生成代码的 Lint 结果，新增门禁须用反例确认其能拒绝违规实现。

## 安装与检查

使用 `.node-version` 指定的 Node.js 和 `package.json` 的 `packageManager` 指定的 pnpm。

- 安装依赖用 `pnpm install --frozen-lockfile`。
- 日常类型、规范和 lint 检查用 `pnpm quick`。
- 本地综合检查用 `pnpm check`，覆盖类型、规范、构建、文档与格式，行为测试另跑。
- 更新配置、README、依赖与工程参考文档用 `pnpm docs:generate`。
- 同步规则清单用 `node scripts/check-rules.ts --write`，生成 `docs/rule-manifest.json` 并校验锚点用 `pnpm check:rules`。

## 行为验证

从公开工具、浏览器或脚本 CLI 验证行为。逻辑套件用 `logic`，桌面宿主流程用 `desktop`。

- 搜索用 `pnpm e2e --target logic --workers 1 tests/web-search-integration.e2e.ts`。
- 抓取用 `pnpm e2e --target logic --workers 1 tests/web-fetch-integration.e2e.ts`。
- 凭据与出网用 `pnpm e2e --target logic --workers 1 tests/security-boundaries.e2e.ts`。
- 清单与发布契约用 `pnpm e2e --target logic --workers 1 tests/release-and-contract-smoke.e2e.ts`。
- 桌面流程需可用的 DSH 宿主与 Chromium，设置页用 `pnpm e2e --target desktop --workers 1 tests/settings-main-flow.e2e.ts`。
- 发布前全量流程见 `.github/workflows/e2e-agent.yml` 的 `full` 输入。
