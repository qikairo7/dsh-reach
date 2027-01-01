# 脚本与 CI 规则

什么时候读本文：修改 `scripts/`、`config/`、`.github/workflows/` 下的检查器、测试入口或 CI 工作流前阅读本文。

## 契约与检查

- 确定性规则的唯一来源是 `config/rule-manifest.ts`。`node scripts/check-rules.ts --write` 只生成 `docs/rule-manifest.json`，`pnpm check:rules` 检查生成物无漂移、每条规则指向的执行器与锚点存在，并确认 lint 规则在 `.oxlintrc.json` 中启用为 `error`。
- `AGENTS.md` 是人工维护的路由图，由 `scripts/rule-docs.ts` 检查行数与位置。规则生成器只写 `docs/rule-manifest.json`。
- `.oxlintrc.json` 通过 `jsPlugins` 加载 `config/oxlint-contracts.mjs`，由 `pnpm lint` 执行测试边界与服务端运行边界契约。脚本行为从子进程 CLI 核对退出码和公开输出。
- 本地先做具体场景验证。`scripts/e2e-run.ts` 默认放行指定测试文件、`--grep` 或 `--tag` 的定向测试，对未筛选的本地全量运行返回退出码 78。完整逻辑与桌面套件由发版前 `publish.yml` 触发 `e2e-agent.yml` 的 `full=true`，并由 `scripts/release/prerequisites.ts` 核对 `Full E2E verified` 步骤。
- 新增或改名工作流时同步 `scripts/check-standards.ts` 的 `ALLOWED_WORKFLOWS`。修改规则执行器时同步锚点与清单。

## 生成物维护

- `docs/engineering.md` 的“当前门槛”由 `scripts/engineering-reference.ts` 根据 `scripts/check-standards.ts` 的 `MAX_FILE_LINES` 生成，修改源头后运行 `pnpm docs:generate`。
- 配置参考、README、依赖参考与工程参考的生成内容从各自源头更新，保持生成区与来源一致。

## 进程托管

- Windows 短生命周期进程统一经 `scripts/windows-job-process.ts` 的 `spawnManagedProcess` 启动，取消经 `terminateManagedWindowsChild` 只终止持有的包装器句柄，由 Job Object 回收根进程及其专属后代；不得回退到裸 PID 或 `taskkill`。
- `terminateProcess` 对未托管的 Windows `ChildProcess` 直接忽略，不抛错也不降级；`abortChild` 捕获取消失败并记录，避免取消回调中断正常收尾。
- 包装器源码是 `scripts/windows-job-wrapper.cs`，运行时用系统自带 .NET Framework `csc.exe` 编译到每进程独立的临时目录，退出时清理；不提交二进制，不复用共享缓存。编译、入 Job 或包装器启动失败必须显式失败，不降级为未托管启动。
- `scripts/windows-job-wrapper.cs` 让包装器在创建业务根进程前加入只设置 `KILL_ON_JOB_CLOSE` 的 Job，保留原参数、环境、工作目录、stdio 与退出码；不要加入 breakaway 标志。
- `scripts/verify-live/live.ts` 启动的常驻宿主是专用长生命周期进程，不套用短生命周期包装器，避免启动命令退出时被父级 Job 连带回收；其会话 PID、启动时间字段和收尾协议保持不变。`scripts/e2e-host.ts` 直接启动 `verify-live` 也属于该专用路径。
- 回归入口为 `node scripts/dev-runtime.ts <command> [args...]`；定向验证至少覆盖退出码、stdio、根先退后代回收、取消隔离、嵌套 Job 与编译失败拒绝降级。
