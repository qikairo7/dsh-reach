# 宿主兼容性

什么时候读本文：修改宿主兼容范围、`peerDependencies`、宿主适配代码或升级 DSH 开发基线前阅读本文。[兼容性配置](../config/compatibility.ts)列出目标版本。加入新宿主前，需在对应版本上核对安装、工具调用和浏览器交互。

## 版本矩阵

| DSH 版本        | 角色   | 验收状态             | 说明                                     |
| --------------- | ------ | -------------------- | ---------------------------------------- |
| `0.4.0-rc.2`    | 基线   | Windows 两种预设通过 | 当前开发依赖与 README 基线均指向该版本。 |
| `0.4.1-alpha.1` | 新目标 | Windows 两种预设通过 | 在保留原有范围的基础上精确补充。         |

## 支持层次与边界

- 安装声明：可安装版本以 [package.json](../package.json) 的 `engines.dsh` 和各宿主 peer 范围为准。该范围表达包管理器接受的版本，不表示其中每个宿主版本均已完成运行验收。npm 已发布的 `0.8.4` 包归档在 [#216](https://github.com/qikairo7/dsh-reach/pull/216) 中做过离线严格安装对照，旧 Cordis 范围在共用 `4.3.1-alpha.3` 时触发 `ERESOLVE`，修订后的归档安装成功；此证据只覆盖该安装边界。
- 实测支持：[#213](https://github.com/qikairo7/dsh-reach/pull/213) 记录了基线与目标版本的历史 Windows 验收。可回读的 [兼容性运行 53265294266](https://github.com/qikairo7/dsh-reach/actions/runs/53265294266) 对提交 `4547b787d739c9a2b7326bceb954dd8ff925ede5` 的目标宿主 `0.4.1-alpha.1`，分别运行 `standard` 和 `ptc` 设置页流程，各通过 3 项；通过结果仅绑定该提交、该宿主和这些流程。当前矩阵以 `config/compatibility.ts` 和后续工作流运行为准。
- 未验证范围：`engines.dsh` 接受范围内未由对应宿主验收记录覆盖的版本，不能据声明推定已支持。除记录明确列出的 Windows runner 外，其他操作系统未有本项目自动化验收证据。宿主安装、设置页打开与保存、刷新保持之外的流程，以及真实外部服务的可用性、账户额度和计费，均不由上述兼容验收证明。

通过 `node scripts/check-compatibility.ts --matrix` 查看当前 CI 目标。

## 已发布版本核验

2026-12-29 通过 `npm view <包名> versions --json` 核对以下五个包，均包含表中两个版本。

- `@deepseek-ai/dsh`
- `@deepseek-ai/dsh-credentials`
- `@deepseek-ai/dsh-tool-web`
- `@deepseek-ai/dsh-tools`
- `@deepseek-ai/dsh-web`

基线宿主 `0.4.0-rc.2` 使用 `@deepseek-ai/cordis` `4.3.0`。目标宿主 `0.4.1-alpha.1` 声明 `~4.3.1-alpha.1`，当前安装解析到 `4.3.1-alpha.3`，因此兼容范围仅额外追加精确版本 `4.3.1-alpha.3`，其余原有范围不变。

## Windows 验收记录

[PR #144](https://github.com/qikairo7/dsh-reach/pull/144) 的提交 [`7e1b412`](https://github.com/qikairo7/dsh-reach/commit/7e1b412aa70412178a9eaa4a04aa437bf94c689c) 在 [Windows 宿主验收](https://github.com/qikairo7/dsh-reach/actions/runs/52581052091) 中通过了两组场景。工作流将两个目标宿主分别安装到隔离目录，核对 CLI 版本后，在每个版本上执行以下检查。

- 直接调用模式（`standard`）通过 7 项，覆盖打开设置、保存快速回退次数、停用一项搜索能力后刷新检查其余服务，以及网页工具和连续调用。
- 程序调用模式（`ptc`）通过 4 项，覆盖相同的设置流程，以及在一次会话中通过 `run_code` 调用网页工具。

两版合计 22 项。宿主和浏览器实际运行，模型与网页响应由隔离环境提供。结果仅适用于上述提交与预设，不能据此判断外部供应商当前是否可用或是否计费。

后续提交的结果以 [Windows 兼容性工作流](../.github/workflows/compatibility.yml) 的对应运行为准。

### 会话就绪检查

`dismissDialogs` 通过 `agentPreset()` 读取环境变量 `DSH_E2E_PRESET`，未设置时 `0.4.1-alpha.1` 使用 `ptc`，其余版本使用 `standard`。显式值只接受 `standard` 和 `ptc`，其他值立即抛出带实际取值的 `Unexpected agent preset` 错误。

`dismissDialogs` 每轮先检查并关闭可见的引导弹窗，再检查当前预设的就绪控件。标准模式检查 `readinessControl` 的首个匹配项，PTC 模式检查 `composerInput` 匹配的中英文会话输入框。

就绪控件须连续两次可见才返回。关闭弹窗会重置连续次数。弹窗关闭与控件检查合计最多 150 轮，只有检查控件才递增 `checks`。耗尽上限仍未就绪时，`dismissDialogs` 抛出 `ReadinessTimeout`，携带 `preset`、`checks`、`dialogs` 和 `consecutive` 字段，不返回成功结果。

## 宿主验收

远端 `compatibility.yml` 在声明的目标宿主版本与两种预设上运行 [设置页主流程集成测试](../tests/settings-main-flow.e2e.ts)，验证设置页在真实宿主中可打开、保存并在刷新后保持。

## 会话工具调用

DSH Web 在 `0.4.0-rc.2` 默认使用 `standard`，模型可以直接调用 `web_search` 和 `web_fetch`。`0.4.1-alpha.1` 默认使用 `ptc`，模型通过 `run_code` 调用同名工具。后一种模式在轨迹中把网页请求显示为子工具。升级后看到 `run_code` 时，展开子工具即可核对来源、正文或拒绝原因。
