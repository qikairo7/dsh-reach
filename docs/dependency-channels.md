# 依赖更新通道

什么时候读本文：调整依赖版本、检查 E2E 更新候选、排查 `pnpm check:standards` 失败或维护依赖通道工作流时阅读本文。

## 职责边界

依赖更新的日常调度与责任分组以 [`.github/dependabot.yml`](../.github/dependabot.yml) 为唯一来源。生产依赖、宿主接口、普通开发依赖、主版本更新和 GitHub Actions 继续由既有 Dependabot 分组处理，本文的通道策略不限制这些依赖。

本文只约束以下四个 E2E 运行时包：

| 包                       | 当前职责                                       |
| ------------------------ | ---------------------------------------------- |
| `e2e`                    | E2E 测试运行器，与 `e2e-runtime` 组同通道更新  |
| `@e2e-dev/core`          | E2E 核心引擎，与 `e2e-runtime` 组同通道更新    |
| `@e2e-dev/html-reporter` | E2E HTML 报告器，与 `e2e-runtime` 组同通道更新 |
| `@e2e-dev/web`           | Web 目标引擎，与 `e2e-runtime` 组同通道更新    |

## 通道规则

| 通道    | 版本形态                       | main 允许                                | nightly 隔离验证                      |
| ------- | ------------------------------ | ---------------------------------------- | ------------------------------------- |
| 稳定版  | `X.Y.Z`                        | 四包同时处于稳定通道时允许               | 不适用                                |
| beta    | `X.Y.Z-beta.N`                 | 四包同属 beta 且 `beta.N` 序列一致时允许 | 不适用                                |
| nightly | `X.Y.Z-nightly-YYYYMMDDHHMMSS` | 禁止                                     | 四包 nightly 时间戳一致时进入隔离验证 |

离线检查会拒绝以下状态：

- 四个 E2E 包跨通道混用，例如三个 beta 加一个稳定版或 nightly。
- beta 组处于不同 `beta.N` 序列，或 nightly 组时间戳不一致。
- main 的任意 E2E 包使用 nightly。
- 清单不是精确版本，或 `package.json` 与 `pnpm-lock.yaml` 的 specifier、解析版本、`packages` 记录不一致。

其他依赖是否升级、使用何种版本范围以及归入哪个 Dependabot 分组，不受上述四包通道规则影响。

## 确定性与离线检查

入口命令：

```text
node scripts/check-dependency-channels.ts
```

该命令只读取仓库内的 `package.json` 和 `pnpm-lock.yaml`，不访问网络，不执行安装，不修改文件。四个包全部满足规则时退出码为 `0` 并输出 `check-dependency-channels: passed`；存在任一违规时退出码为 `1`，逐项列出问题。

集成方将 `node scripts/check-dependency-channels.ts` 串入 `package.json` 的 `check:standards` 命令后，`pnpm check:standards` 即可获得同一确定性门禁。规则判定由 `scripts/dependency-channel-policy.ts` 提供，离线清单与锁文件解析由 `scripts/check-dependency-channels.ts` 完成。

## 在线标签查询与 nightly 验证

工作流入口为 [`.github/workflows/dependency-channels.yml`](../.github/workflows/dependency-channels.yml)，由每日定时任务和手动 `workflow_dispatch` 触发。工作流只有 `contents: read` 权限，不引用仓库 secrets，`checkout` 使用 `persist-credentials: false`，运行在 `windows-latest` 且不向主线安装依赖。

工作流不使用 `pnpm/setup`、`actions/cache` 或会自动启用包缓存的 `actions/setup-node`。`actions/setup-node` 显式设置 `package-manager-cache: false`。单独的准备步骤执行 `node scripts/bootstrap-dependency-pnpm.ts --destination <runner 临时目录下的新目录>`，该脚本仅支持 Windows x64，先核对项目 `package.json` 的 `packageManager` 精确为 `pnpm@12.31.0`，再访问 npm 官方 registry，在给定 `RUNNER_TEMP` 目录下载 `@pnpm/exe.win32-x64@12.31.0` 的官方归档。归档必须匹配固定 SHA-512 `dist.integrity` 与 SHA-1 `dist.shasum`，只从中提取普通文件 `pnpm.exe` 并再次核对固定 SHA-512，写入后实际运行 `pnpm.exe --version` 核对 `12.31.0`；任一校验、下载、解包、写入或版本探测失败都会删除该临时目录并以非零退出。引导不通过 npm 安装包、不读取共享 npm/pnpm 缓存、不接收包管理器配置覆盖，也不复用已存在的目标目录。

准备步骤只把校验后可执行文件的绝对路径写入步骤输出 `pnpm-bin`，审计步骤仅通过该输出设置 `PNPM_BIN`。审计脚本继承的隔离环境不会转发 runner 的环境变量、引导目录或 npm/pnpm 共享缓存给子进程。构建代理信息与下载依赖的公开归档在 runner 临时目录的权限边界内，引导不运行任何 npm 生命周期脚本。

执行脚本：

```text
node scripts/dependency-channels.ts --report <report.json> --summary <report.md>
```

脚本对上述四个包逐个执行 `npm view <package> dist-tags --json`，查询 npm 官方注册表返回的真实 `latest`、`beta`、`nightly` 标签。三个标签都必须完整且满足对应通道的组一致性；缺失标签、标签指向错误通道、beta 序列分裂或 nightly 时间戳分裂都会生成失败报告并以非零退出码结束，不会进入安装阶段。

nightly 组验证全部在系统临时目录下的独立副本中进行，主线检出、清单、锁文件和依赖目录不会被改写。隔离副本只复制 Git 可枚举的跟踪文件与非忽略文件，不复制 `.env`、现有依赖目录或本地产物。验证流程如下：

1. 在隔离副本的 `package.json` 中把四个 E2E 包精确设置为 npm `nightly` 标签返回的版本，其他依赖保持不变。
2. 使用独立空配置目录、隔离 npm 缓存、隔离 pnpm store 与 state 目录执行 `pnpm install --no-frozen-lockfile --ignore-scripts --registry=https://registry.npmjs.org/`，生命周期脚本保持禁用，不写入共享缓存。
3. 读取隔离副本中实际安装的四个包版本，确认与 nightly 标签版本逐项完全一致。
4. 执行 `pnpm run check:types`，覆盖服务端与客户端 TypeScript 配置。
5. 执行 `pnpm run e2e --target logic --workers 1 tests/dev-runtime-process-cleanup.e2e.ts`，核对 E2E 报告只选择该文件且全部通过；Windows 运行器要求结果为 `2/2`。

所有子进程使用最小环境白名单：不转发 token、密码、凭据或自定义 npm/pnpm 配置，`HOME`、缓存、state、Corepack 目录均指向隔离临时目录。验证结束或失败后都会删除临时目录，并复核主线 `package.json` 与 `pnpm-lock.yaml` 的 SHA-256 未变化。

## 报告与接入

脚本向标准输出打印 Markdown 摘要，并在指定路径写出结构化 JSON 与 Markdown 报告。JSON 报告包含：

- `main`：主线当前四个 E2E 包版本。
- `tags`：npm `latest`、`beta`、`nightly` 的实际标签版本。
- `candidates`：每个标签组的通道、版本序列与一致性问题。
- `validation`：nightly 候选版本、实际安装版本、`install`/`types`/`e2e` 阶段状态及 E2E 通过数量。
- `isolation`：隔离工作目录、禁用生命周期脚本、凭据不转发、无共享缓存写入的执行属性。

工作流无论验证成功或失败都会把 Markdown 报告写入 GitHub Step Summary，并上传名为 `dependency-channels-report-<run_id>` 的 JSON 与 Markdown artifact。

集成时需要完成三项入口登记：

- 在 `package.json` 的 `check:standards` 中追加 `node scripts/check-dependency-channels.ts`。
- 在 `scripts/check-standards.ts` 的 `ALLOWED_WORKFLOWS` 中加入 `dependency-channels.yml`。
- 在 Knip 入口配置中保留被工作流直接调用的 `scripts/bootstrap-dependency-pnpm.ts` 与 `scripts/dependency-channels.ts`，并确保 `scripts/dependency-channel-sandbox.ts` 与 `scripts/dependency-channel-policy.ts` 可达。

该流程没有外部写入权限和持久状态；回滚时撤销工作流、通道脚本、测试及入口登记即可，不涉及数据迁移或远端资源清理。
