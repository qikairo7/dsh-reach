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
- 当前行为、预期、配置、依赖、门禁、决策与发布的归属见 [权威源地图](docs/AGENTS.md#权威源地图)；修改、暂存与提交约束见 [贡献指南](CONTRIBUTING.md#修改与提交)。
- 文档预算由 `scripts/rule-docs.ts` 强制执行，数值上限见 [文档规则](docs/AGENTS.md#结构与格式)，既有门槛不得因统一预算而放宽。

## 本地 Agent 工作流

- 本地任务起始与交接先运行 `pnpm dev:doctor:tools`；CodeGraph 逐次同步、完整读取查询结果、缺口处理及 Serena 工具边界见 [本地 Agent 环境](docs/engineering.md#本地-agent-环境)。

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
