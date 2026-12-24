# 开发与验收流程

代码是行为事实源。文档只保存业务术语、关键流程、设计决定和授权边界。`src/`、`config/`、脚本和 `package.json` 冲突时，以代码为准并修正文档。

## 从需求到 PR

1. 先查工作树、[业务术语](GLOSSARY.md)、[关键流程](CORE-FLOWS.md)和代码地图，再读受影响源码。复杂功能写一页短设计，包含意图、公开入口、行为、边界、AEL 实体、费用与隐私影响、验证和回滚。
2. 按 [.github/ISSUE_TEMPLATE/delivery.md](../.github/ISSUE_TEMPLATE/delivery.md) 写明目标、行为规格和可判对错的验收标准。实现前集中确认文案、组件、产品行为和技术取舍。
3. 每张工单使用独立 worktree。先从公开入口复现，再做最小改动。第三方库或大版本迁移按库名和版本查 Context7 与 DeepWiki，回到同版源码核实。简单改动不注入全量文档。
4. 新行为写入 `tests/*.e2e.ts`。`agent.act` 执行用户目标，`screen` 与浏览器断言核对结果。实现者不把自编单元测试当作功能正确的证明。
5. 交付前跑完整检查和适用的运行验收。独立子代理审查 PR 设计、完整 diff 和运行证据，安全、费用、隐私、权限、CI 与发布另做专项核对。
6. 合入后检查主线、工单、进程、分支和临时产物，完成复盘。同类错误出现两次时，优先用类型、结构、CI、hook 或 AEL 消除。

## 本机准备

开发验证需要 Node、pnpm 和 DSH。Node 与 pnpm 版本以 `package.json` 的 `engines` 与 `packageManager` 字段为准，宿主版本见 `engines.dsh`。

```bash
pnpm install --frozen-lockfile
pnpm exec e2e-web install chromium
npm install -g @deepseek-ai/dsh@0.3.0-rc.4
git config core.hooksPath .githooks
pnpm check
```

钩子只提供本地反馈，CI 仍强制检查。不要通过 `--no-verify`、跳过测试或抑制错误换取通过。

## agent E2E

`pnpm e2e` 启动隔离 DSH，构建并安装当前候选包，运行 `tests/*.e2e.ts`，最后在 `finally` 中停止实例并删除登录文件。`pnpm e2e:replay` 运行原有严格离线回放，两者不能互相替代。

真实录制使用 OpenAI-compatible 环境变量。

```bash
E2E_MODEL_BASE_URL=https://your-endpoint.example/v1
E2E_MODEL=your-model-id
E2E_MODEL_API_KEY=...
pnpm e2e
```

密钥只从环境或凭据工具读取。没有这些变量时，配置只提供本机回环占位模型。缓存缺失会在本机失败，不会访问外部模型。

`pnpm e2e:mcp` 启动同一套隔离宿主和 e2e MCP 服务。编码代理可以通过 MCP 操作真实页面、读取 a11y、录制操作并生成测试行。chrome-devtools MCP 用于补充网络请求、控制台、脚本执行和截图证据。两者只用于本地验收，不用于外部登录态网站。

CI 使用 `CI=true`，只读 `.e2e/cache` 并严格回放。已确认录制可以提交，`.e2e/run`、日志、会话文件和登录令牌不得提交。缓存过期或缺失都失败。真实模型与真实供应商另行手动验收，结果单独记录。

## 测试职责

| 位置             | 职责                                         |
| ---------------- | -------------------------------------------- |
| `tests/*.e2e.ts` | 代理执行用户目标，精确断言核对公开结果       |
| `e2e/contracts/` | 确定性不变量、安全边界、反例与工程契约       |
| `e2e/oracles/`   | 独立预期和独立模型，不使用生产判断生成答案   |
| `e2e/replay.ts`  | 严格离线回放，缺录制、错配或多余录制直接失败 |
| `proofs/`        | 明确假设和范围内的形式模型                   |

迁移旧测试时先列去向。公开入口已有等价保护的可以删除重复项，没有等价保护的先迁移再删除旧入口。私网、凭据、费用、公共契约和发布保护不得因改名而减弱。

## AEL

设计阶段列出受影响的 AEL 实体。实现时同步更新代码绑定、独立验证器和未验证缺口，再运行：

```bash
ael check --strict --no-daemon
ael vet --no-daemon
```

绑定或验证器有意变化时，审阅差异后运行 `ael pin`，逐项核对 pin。AEL 不执行测试，也不证明 prose。Lean 只证明列明假设下的模型，TS/Wasm/机器码对照只证明对应输入和指令。

## 证据与放行

运行验收记录测试 ID、命令、退出码、缓存模式、会话边界、网络拦截、a11y、截图和未测范围。PR Artifacts 绑定同一提交、基线、检查与重试次数。缺证据、失败、跳过或状态未知都不放行。

高风险路径写明影响面、回滚和独立验伪。独立审查记录与独立运行验收分开保存，模型结论不授予合并、发布或权限。
