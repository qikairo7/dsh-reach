# 服务端规则

什么时候读本文：新增或修改 `src/`（不含 `src/client/`）下的工具、Provider、路由、配置、凭据、缓存、配额、错误分类或安全策略前阅读本文。

## 模块与依赖方向

- 服务端唯一装配入口是 `src/index.ts` 的 `apply`；工具、来源注册与管理路由在这里挂接，不在客户端实现服务端业务。
- 遵守 `scripts/source-boundary.ts` 的依赖方向：运行时禁止 `node:child_process`、`eval`、MCP SDK/端点；客户端只能引用白名单纯契约文件；`src/providers/` 内部模块不被外部绕过入口直接引用。
- Provider 在 `src/providers/registry.ts` 声明能力、可用性与加载方式，在 `src/catalog.ts` 维护 ID 与能力目录；新增或调整来源时同步单一来源清单，不在视图层另抄 ID 列表。

## 业务与安全不变量

- 搜索/抓取尝试、失败分类回退、尝试预算、熔断冷却和截止时间统一走 `src/providerRunner.ts`、超时截止与重试策略模块；Provider 内不散落绕过预算的无限重试。
- 公网 URL 入站与云端代抓必须经过 `src/cloudPolicy.ts` 和 `src/host.ts` 的私网/内网守卫；登录态凭据只允许发往该凭据所属官方域，不跟随跨域重定向。
- Cookie、API Key 和带签名/临时令牌的 URL 查询参数不进日志、错误外发或公共缓存键值；敏感请求与登录态响应绕过公共缓存。
- 对外路由与管理接口返回稳定的结构化错误字段（错误码、HTTP 状态、可公开原因码）供客户端映射文案；英文 `message` 只作诊断文本，客户端不得用正则反解析它。

## 配置、状态与验证

- 配置定义和默认值单一来源在 `src/settings.ts`、`src/settingsSpec.ts` 与入口 schema；外部输入在入口做运行时校验并收窄类型，不靠 `as` 断言假造类型。
- 互斥状态用判别联合；不可恢复的不变量失败显式抛出带错误码的 `webError`，不用空 catch 或默认值掩盖。
- 改动行为必须走公开入口写 `tests/*.e2e.ts`（禁止 import `src/` 内部文件，仅允许按现有规则引用 `src/index.ts` 公开导出）；修复 Bug 附去掉修复后同一用例失败的反向验证证据。
- 新失败路径补不含敏感内容的诊断上下文（如 `reason` 分类、provider ID、阶段），用户可见行为或配置变化同步更新受影响文档与 `pnpm docs:generate` 生成物。
