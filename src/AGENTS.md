# 服务端规则

什么时候读本文：修改 `src/`（不含 `src/client/`）下的工具、Provider、路由、配置、凭据、缓存、配额或安全策略前阅读本文。

## 硬边界（由 Lint、静态检查与集成测试自动执行）

- 服务端唯一装配入口是 `src/index.ts` 的 `apply`；工具、来源注册与管理路由在这里挂接，不在客户端实现服务端业务。
- 服务端运行代码禁止引入 `child_process` 或 `worker_threads`，禁止 `eval`；遵守 `scripts/source-boundary.ts` 的依赖方向。
- 公网 URL 入站与云端代抓必须经私网/内网守卫；API Key、Cookie 只允许发往该凭据所属官方 HTTPS 域，不跟随跨域跳转。
- 凭据与登录态响应不进公共缓存键值；搜索/抓取回退与重试有明确预算上限，不用空 catch 掩盖不可恢复错误。
- 测试只通过公开入口（`src/index.ts` 的 `apply` 挂载后调用 `web_search`/`web_fetch`，或真实浏览器界面）验证行为，禁止 import 内部实现文件。

## 配置维护

- 配置定义和默认值单一来源在 `src/settings.ts` 与 `src/settingsSpec.ts`；修改配置项后运行 `pnpm docs:generate` 更新生成文档。
- 业务不变量与安全契约维护在 `.ael/*.k`，新增或变更行为时同步更新对应契约说明。
