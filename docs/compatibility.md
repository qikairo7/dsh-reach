# 宿主兼容性

[兼容性配置](../config/compatibility.ts)列出目标版本。加入新宿主前，需在对应版本上核对安装、工具调用和浏览器交互。

## 版本矩阵

| DSH 版本        | 角色   | 验收状态             | 说明                                         |
| --------------- | ------ | -------------------- | -------------------------------------------- |
| `0.4.0-rc.1`    | 原基线 | 既有基线             | 当前开发依赖与 README 复现入口均指向该版本。 |
| `0.4.0-rc.2`    | 新目标 | Windows 两种预设通过 | 由现有 `>=0.4.0-alpha.1 <0.5.0` 范围覆盖。   |
| `0.4.1-alpha.1` | 新目标 | Windows 两种预设通过 | 在保留原有范围的基础上精确补充。             |

通过 `node scripts/check-compatibility.ts --matrix` 查看当前 CI 目标。

## 已发布版本核验

2026-12-29 通过 `npm view <包名> versions --json` 核对以下五个包，均包含表中三个版本。

- `@deepseek-ai/dsh`
- `@deepseek-ai/dsh-credentials`
- `@deepseek-ai/dsh-tool-web`
- `@deepseek-ai/dsh-tools`
- `@deepseek-ai/dsh-web`

两个目标宿主的 `@deepseek-ai/cordis` 版本分别为 `4.3.0` 和 `4.3.1-alpha.1`。

## Windows 验收记录

[PR #144](https://github.com/qikairo7/dsh-reach/pull/144) 的提交 [`7e1b412`](https://github.com/qikairo7/dsh-reach/commit/7e1b412aa70412178a9eaa4a04aa437bf94c689c) 在 [Windows 宿主验收](https://github.com/qikairo7/dsh-reach/actions/runs/52581052091) 中通过了两组场景。工作流将两个目标宿主分别安装到隔离目录，核对 CLI 版本后，在每个版本上执行以下检查。

- 直接调用模式（`standard`）通过 7 项，覆盖打开设置、保存快速回退次数、停用一项搜索能力后刷新检查其余服务，以及网页工具和连续调用。
- 程序调用模式（`ptc`）通过 4 项，覆盖相同的设置流程，以及在一次会话中通过 `run_code` 调用网页工具。

两版合计 22 项。宿主和浏览器实际运行，模型与网页响应由隔离环境提供。结果仅适用于上述提交与预设，不能据此判断外部供应商当前是否可用或是否计费。

后续提交的结果以 [Windows 兼容性工作流](../.github/workflows/compatibility.yml) 的对应运行为准。

### 会话就绪检查

`dismissDialogs` 通过 `agentPreset()` 读取环境变量 `DSH_E2E_PRESET`，未设置时使用 `standard`。显式值只接受 `standard` 和 `ptc`，其他值立即抛出带实际取值的 `Unexpected agent preset` 错误。

`dismissDialogs` 每轮先检查并关闭可见的引导弹窗，再检查当前预设的就绪控件。标准模式轮询模式按钮的首个匹配项，避免多匹配触发定位器严格模式错误；PTC 模式检查 `composerInput` 匹配的中英文会话输入框。输入框定位也复用在 `runDshToolTask` 中，填写任务前须通过数量为一且可见的断言。

就绪控件须连续两次可见才返回。关闭弹窗会重置连续次数。弹窗关闭与控件检查合计最多 150 轮，只有检查控件才递增 `checks`。耗尽上限仍未就绪时，`dismissDialogs` 抛出 `ReadinessTimeout`，携带 `preset`、`checks`、`dialogs` 和 `consecutive` 字段，不返回成功结果。

[浏览器回归](../tests/web-readiness.e2e.ts)断言当前预设的 `readinessControl` 只有唯一匹配，再给它加上临时属性 `data-dsh-readiness` 并隐藏。标准模式下，输入框仍可见；PTC 模式下，输入框隐藏。以 `maxChecks=2` 调用 `dismissDialogs` 必须捕获到 `ReadinessTimeout`，且其字段为 `{ preset, checks: 2, dialogs: 0, consecutive: 0 }`。用例在捕获断言失败时也会恢复原样式并清除临时属性，恢复后再次调用 `dismissDialogs` 须成功返回。

## 会话工具调用

DSH Web 在 `0.4.0-rc.2` 默认使用 `standard`，模型可以直接调用 `web_search` 和 `web_fetch`。`0.4.1-alpha.1` 默认使用 `ptc`，模型通过 `run_code` 调用同名工具。后一种模式在轨迹中把网页请求显示为子工具。升级后看到 `run_code` 时，展开子工具即可核对来源、正文或拒绝原因。
