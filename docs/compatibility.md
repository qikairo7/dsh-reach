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

隔离宿主的[预设配置](../tests/support/e2e-host.patch.yml)读取 `DSH_E2E_PRESET`，未设置时使用 `standard`。配置将显式值原样传给宿主。[测试辅助函数](../tests/support/dsh.ts)在检查就绪状态时校验预设，只接受 `standard` 和 `ptc`。前者启用旧版模式，后者通过 `run_code` 调用工具。

打开会话时，`openDsh` 先等待插件入口，再关闭引导弹窗。标准模式检查模式按钮。PTC 检查会话输入框，中文和英文界面分别匹配「描述你想要构建的内容」和「Describe what you want」。输入框在点击「新建会话」前就应可见。新建会话后，测试会再次等待，确认只有一个匹配的输入框且可见，才会填写并发送任务。

就绪标识须连续两次可见。关闭弹窗会重置连续次数。关闭弹窗和检查控件合计最多 150 轮，只有检查控件才消耗单独设置的检查次数。超时错误会报告预设、关闭弹窗次数、控件检查次数和最后连续可见的次数。设置页和工具调用测试应在此处停止，避免继续点击或发送任务。

[浏览器回归](../tests/web-readiness.e2e.ts)只隐藏当前预设的就绪控件，保留插件入口。标准模式下，输入框仍应可见。PTC 模式下，输入框本身必须隐藏。两次检查后都应报告对应预设超时，弹窗关闭次数和连续可见次数均为零。恢复原控件后，同样两次检查应通过。

## 会话工具调用

DSH Web 在 `0.4.0-rc.2` 默认使用 `standard`，模型可以直接调用 `web_search` 和 `web_fetch`。`0.4.1-alpha.1` 默认使用 `ptc`，模型通过 `run_code` 调用同名工具。后一种模式在轨迹中把网页请求显示为子工具。升级后看到 `run_code` 时，展开子工具即可核对来源、正文或拒绝原因。
