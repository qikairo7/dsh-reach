# Changelog

本文件按发布版本记录 DSH-Reach 的用户可见变化。完整提交与比较记录见 [GitHub Releases](https://github.com/qikairo7/dsh-reach/releases) 和 [GitHub compare](https://github.com/qikairo7/dsh-reach/compare)。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## Unreleased

### 变更

- 重构设置页视觉与交互体系：基于 `@ui-sdk/core` 行为原语统一开关、勾选、单选与标签页组件，建立 4/8 间距网格、离散字阶与圆角令牌；模式选择与来源管理主次分明，来源列表只保留品牌与启用开关及必要异常提示，可选 Key 与高级参数渐进披露，首选来源改为直接点选，保存栏常驻并保留可撤销的凭据删除。
- 新增会话内来源注记：每次 `web_search` / `web_fetch` 在工具行展示实际提供结果的检索/提取服务与回退/缓存摘要，点击展开可核对各来源尝试结果、限流 HTTP 状态码与安全拦截原因，并区分检索服务与网页出处；注记不记录查询词、网址或密钥。
- 撤下 OCR 代码审查工作流，代码审核改由维护者在本地完成；保留 `pr-review.yml` 审查卡片与 `eval-llm.yml` 评测。

## v0.8.3 - 2027-01-01

### 许可证

- 项目许可证统一调整为标准 MIT（OSI 认可的开源许可证），`package.json` 声明更新为 `MIT`，并由版权人追溯授权本仓库所有历史版本（含曾按 `MITNC-1.0` 发布的版本）中 qikairo7 拥有版权的部分同样适用标准 MIT。
- 精简双语 README 的「许可与声明」小节并删除根目录 `robots.txt` 及其说明；项目自有代码与文档的 MIT 全文仍由 `LICENSE` 承载，第三方许可、修改说明与上游要求保留的 Crawl4AI 署名由 `.github/THIRD_PARTY_NOTICES.md` 与双语 README 的署名行承载。

### 研发与工程

- 测试与质量门禁转向用户行为层：不写单元测试、撤掉覆盖率百分比硬门槛与强制 `prove-fix`，删除基于多模型裁决、签名回执和绿/红线分类的自动合并审批机；改用 GitHub 原生自动合并，以确定性 Lint/契约检查、凭据安全扫描与公开接口/UI 集成行为测试全绿作为唯一合并条件。
- 文本规范代码化落地：规则统一收敛到 `config/rule-manifest.ts`，由 `scripts/check-rules.ts` 生成 `AGENTS.md` 清单表与 `docs/rule-manifest.json` 并校验执行器锚点一致性，oxlint 契约插件 `config/oxlint-contracts.mjs` 直接拦截单测、内部模块导入、服务端子进程与审批门禁回流。
- 关键流程测试收敛为高内聚集成测试文件（公开搜索/抓取集成、安全边界、会话与状态、设置页与工具浏览器流程、发布与契约冒烟）；发版前由 `release-explore.yml` 自动触发 LLM 扮演 QA 的探索测试，只产出报告供发版前清理问题。

- 新增可选的匿名内部错误上报（`sentryEnabled`，默认关闭）：开启后仅把插件内部非预期代码异常以脱敏形式异步发送至 Sentry，不外发密钥、查询词或网页正文，不挂钩宿主全局异常处理，上报失败不影响搜索与抓取。
- 本机限制收敛为仅拦全量 E2E：未指定具体测试文件或筛选条件的 `e2e-run` 及整包 `test:product`/`test:infra` 在非 GitHub Actions 环境拒绝运行（退出码 78，`DSH_LOCAL_E2E=1` 可显式放行）；指定测试文件、`test:changed`、`prove-fix` 与静态检查不受限制。
- 升级 E2E 测试工具链至 `e2e` `0.27.0-beta.2`，同步升级配套 `@e2e-dev/core`、`@e2e-dev/web` 与 `@e2e-dev/html-reporter`；适配目标引擎声明、`app` 配置迁移、`app.open`/`screen.navigate` 与 `context`/`screen` API 变更，客户端覆盖率采集由 Playwright 钩子切换为基于 CDP `Profiler` 的精确覆盖率采集，CI 浏览器缓存同步迁移到新版浏览器目录。
- 云端 OCR 报告核验在放行已删除文件排除时增加 Git 对象存在性核实（`git ls-tree`），拒绝把存活文件伪装成 `deleted` 跳过审查，并补齐漏检台账。

- 全量 E2E 收拢至发版前在 GitHub Actions 远端执行：日常 PR 与主线推送只跑远端增量测试，发版前自动核验目标提交与当前主线的全量 `Full E2E verified` 结果，缺失时自动触发远端全量；`eval-llm.yml` 在 `main` 上工具相关文件变更或每日定时自动运行。
- 本地提交钩子改为默认不安装，`pnpm install` 不再修改 `core.hooksPath` 或执行提交前检查；审查卡片工作流不再因触发提交过期报错退出，保留产物归档；云端 OCR 按官方契约接受文件删除排除并避免取消态连锁误报。
- `pnpm check` 默认改为屏幕单行摘要、脱敏子进程日志落盘（`DSH_VERIFICATION_VERBOSE=1` 可切回完整输出）；新增按改动目录选测试入口（`pnpm test:plan` 与 `pnpm test:changed`）和修 Bug 反向验证工具（`pnpm prove-fix`）。
- 新增内循环产品测试分层入口（`pnpm test:product` 与 `pnpm test:infra`）及验证闭环手册、漏检台账，清理纯静态字符串镜像断言并校准 `good` 标签。
- 修复多 Key 冷却切换时搜索与抓取缓存跨 Key 串用、Key 冷却迟到旧失败覆盖恢复状态、调用方取消或内部超时错误分类失真、配额冷却误用暂停文案与敏感查询缓存绕过等问题；云端拒绝带锚点 URL 时补充明确的去除片段提示。
- 恢复根 `AGENTS.md` 并增加服务端、客户端和脚本局部规则入口及 `REVIEW.md` 审查边界；审查器只读取基准提交上的 `REVIEW.md`，忽略分支对工作区规则的改写。
- 修复 Windows 下未收窄的全量逻辑 E2E 因测试文件路径列表超过命令行预算直接报错退出、无法执行 `pnpm e2e` 的问题：超预算时改为原生目标选择，并由运行前后的预检与结果集合一致性核对保证无遗漏或越界。
- 统一 E2E CLI 与 MCP 的智能体模型配置为 magpie 网关 `auto/minimax-m3.1-flash`（默认端口 `3425`），只有 `e2e explore`、`e2e mcp` 或显式 `DSH_E2E_AGENT=live|record` 才启用模型调用；删除预留模型端口但不启动模型服务的旧排查脚本 `scripts/e2e-inspect.ts`，新增统一隔离宿主入口 `scripts/e2e-live.ts`，支持零费用的本地 mock 模型和走真实公网搜索与抓取的 magpie 真实模型两种模式。
- 修复打包工具链离线测试在覆盖 `LOCALAPPDATA` 后丢失 Corepack 本机缓存目录而尝试联网下载 pnpm 的问题：测试环境显式透传宿主已有的 `COREPACK_HOME` 缓存路径，保留 `COREPACK_ENABLE_NETWORK=0` 严格断网断言。
- 删除离线评测中纯字符串模拟 `ego-browser` 的模拟器、标签页恢复场景与专属 skill/profile 素材，保留搜索参数与安全引用离线评测；真实界面验收统一使用隔离 DSH 宿主与 E2E MCP / `e2e` CLI。

### 宿主兼容性

- 开发基线与 README 复现入口更新为 DSH `0.4.0-rc.2`，同时保留 `0.4.1-alpha.1` 兼容目标。
- 使用 DSH `0.4.0-rc.2` 或 `0.4.1-alpha.1` 时，可以在插件设置中调整快速回退次数和各来源的搜索开关。保存后刷新页面，设置仍然保留。已在 Windows 上逐版验证。
- 补齐 `0.4.1-alpha.1` 及其 Cordis 依赖的版本声明，避免安装工具将该预发布版本判为范围外。

## v0.8.2 - 2026-12-29

### 搜索与抓取

- 修复 X 登录态只认 `DSH_REACH_X_COOKIE` 不认常见 `X_COOKIE` 环境变量、登录页数据脚本流解析漏掉无引号属性或多包嵌套结构的问题，并新增 X 服务可选 `xProxyUrl`（HTTPS CONNECT 隧道加端到端 TLS 校验，仅限 `x.com` 与 `api.fxtwitter.com` 白名单域名，隧道内固定 HTTP/1.1 ALPN），供 `x.com` 登录态与 FxEmbed 读取使用。

- 改进 X 检索、长文阅读和多来源结果排序，继续使用 `web_search` 和 `web_fetch`。
- 可选来源在首次使用时加载。单个来源加载失败时，其他可用来源仍能处理搜索请求，后续调用可重试加载。

### 验收与交付

- Linux 桌面验收在截图前检查简体中文字库。非界面改动展示实际文件差异，界面改动按场景对照截图。
- 更新中文问题表单和 PR 模板。独立审查结果绑定基准和提交，自动合并前复核签名及必过检查。

## v0.8.1 - 2026-12-29

### 搜索与抓取

- Exa 改用官方 REST API，未配置 Key 时跳过。移除天气和汇率的专用路由。
- 保留网页中的安全链接，长页面优先展示正文。搜索结果按章节区分来源，避免把不同小节的摘要合并到同一个链接。
- 同一轮读取长文档时，可复用符合缓存条件的公开页面。无法唯一定位章节时保留整页，避免截取错误正文。
- 通过 Firecrawl 官方服务读取已识别的动态页面时，从 HTML 提取正文，保留相邻标签的间隔和链接。

## v0.8.0 - 2026-12-26

### 宿主与设置

- 适配 DSH `0.4.0-alpha.2`。安装前可用 `dsh --version` 核对宿主，兼容范围见[安装要求](./README.md#安装)。
- 修复并发查询额度时旧响应覆盖新结果的问题，调整设置页布局和验证结果的显示。
- 限制 Windows 进程身份查询继承的环境变量，修复验证超时后的进程清理。

## v0.7.0 - 2026-12-26

### 搜索、抓取与安全

- 适配 DSH `0.4.0-alpha.1`。搜索结果去重时保留较完整的摘要，实时查询的缓存时长上限为 30 秒。
- 公开页面可复用抓取缓存，非 2xx 响应不进入缓存。遇到 HTTP 404 或 410 时停止向其他来源重复请求。
- 按 Key 分别处理限流冷却，合并同一来源的并发健康检查，切换账号后隔离原有抓取缓存。
- 加强云端抓取的凭据和重定向检查，防止向非官方主机发送服务凭据或跟随重定向访问私网。

### 文档与元信息

- 重写中英文 README，明确目标用户、使用场景、安装要求与首次验证。
- 将发布版本历史集中到本文件。
- 更新 npm 描述与关键词，补充 DSH 质量门禁和 MITNC-1.0 徽章。
- 增加供自托管网站或文档部署的 `robots.txt`。

## v0.6.0 - 2026-12-24

### 升级注意

- 启用、具备对应能力且配置了 Key 的来源会直接调用官方账户业务端点，已有 Key 升级后可能开始按服务商套餐扣费。
- `cloudFetchEnabled` 已移除。是否使用云端抓取由各服务的启用开关、抓取开关和抓取顺序共同决定。
- 刚发布的新版可能受 pnpm `minimumReleaseAge` 冷却影响，可显式指定版本安装。

### 新增与改进

- 增加多来源搜索抓取对比与评测预览入口。
- 接入隔离 DSH 宿主 E2E 和独立复核流程。
- 完善发布包质检、受保护环境与发布结果核对。

### 问题修复

- 修复账户路由、登录提示与隔离宿主中的同名插件加载。
- 修复 PR 审查续审、启动身份等待和并发拒绝处理。

### 工程变更

- 将剩余单测迁移为可执行行为规格。
- 按实际 PR 改动生成审查产物并限制自动合入。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.5.3...v0.6.0)

## v0.5.3 - 2026-12-21

### 问题修复

- 统一版本源并阻止版本漂移。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.5.2...v0.5.3)

## v0.5.2 - 2026-12-21

### 文档

- 统一互联网访问层说明。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.5.1...v0.5.2)

## v0.5.1 - 2026-12-20

### 问题修复

- 适配 DSH `0.3.0-rc.4`。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.5.0...v0.5.1)

## v0.5.0 - 2026-12-19

### 新增与改进

- 完成桌面设置面板与搜索计次。

### 工程变更

- 接入 PR Artifacts 生成与独立复核。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.4.0...v0.5.0)

## v0.4.0 - 2026-12-18

### 新增与改进

- 加固云端抓取安全。
- 将测试与工程脚本迁移到 TypeScript。
- 收敛设置页间距并使用设计 token。

### 问题修复

- 适配 DSH `0.3.0-rc.3` 并对齐服务图标。

### 工程变更

- 完善双语使用指南和项目交接。
- 接入发布包质检并升级严格类型检查。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.3.4...v0.4.0)

## v0.3.4 - 2026-12-16

### 体验优化

- 移除已关闭的官方余额查询展示。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.3.3...v0.3.4)

## v0.3.3 - 2026-12-16

### 问题修复

- 深度模式先过滤已启用来源，再截取候选。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.3.2...v0.3.3)

## v0.3.2 - 2026-12-16

### 体验优化

- 配置 Key 后直接放行，不再预查服务余额。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.3.1...v0.3.2)

## v0.3.1 - 2026-12-16

### 问题修复

- 可用性探测覆盖全部已启用来源。
- 按官方余额字段解析预付费额度。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.3.0...v0.3.1)

## v0.3.0 - 2026-12-16

### 新增功能

- 接入 TinyFish 搜索与抓取。
- 支持按预付费余额放行账户搜索与抓取。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.2.1...v0.3.0)

## v0.2.1 - 2026-12-15

### 文档与工程

- 中文化提交规则与模板并补充英文 README。
- 改进面向中文读者的发布说明。
- 围绕 npm 安装重写项目首页。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.2.0...v0.2.1)

## v0.2.0 - 2026-12-15

### 新增功能

- 为各 Key 槽位增加独立的按量确认。
- 预留并优先使用已验证的月度免费额度。
- 支持按需查看已保存凭据的余额。
- 在拒绝复用已放弃的探测任务时避免重复请求。

### 问题修复

- 修复本地 tarball 发布路径。
- 修复槽位读数在预留提交后的缓存失效。
- 修复共享 Key 的额度结算与周期边界。
- 修复敏感参数在日志和回放中的脱敏。
- 保留服务商余额单位和计费范围。

### 工程变更

- 验证插件与 DSH `0.3.0-rc.2` 的兼容性。
- 改进架构检查、测试工具和发布产物复用。
- 统一仓库名称为 `dsh-reach`。
- 将首页改为以 npm 安装为主。

[完整比较](https://github.com/qikairo7/dsh-reach/compare/v0.1.0...v0.2.0)

## v0.1.0 - 2026-12-14

### 首次发布

- 提供 DeepSeek Harness 网页搜索与抓取插件。
- 支持多来源路由、凭据读取、失败回退与安全出网。
- 提供 npm 包、DSH 插件清单和基础设置界面。

[发布标签](https://github.com/qikairo7/dsh-reach/releases/tag/v0.1.0)
