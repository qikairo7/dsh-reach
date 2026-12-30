# 宿主兼容性

本页记录 DSH-Reach 对 DeepSeek Harness 的兼容基线、新增目标和验收状态。版本清单以 [config/compatibility.ts](../config/compatibility.ts) 为唯一事实源，包声明位于 [package.json](../package.json)。宿主声明变化时，同步更新本页、双语 README 安装要求和贡献指南，并运行 `node scripts/check-compatibility.ts`。

## 版本矩阵

| DSH 版本        | 角色   | 验收状态             | 说明                                         |
| --------------- | ------ | -------------------- | -------------------------------------------- |
| `0.4.0-rc.1`    | 原基线 | 既有基线             | 当前开发依赖与 README 复现入口均指向该版本。 |
| `0.4.0-rc.2`    | 新目标 | Windows 两种预设通过 | 由现有 `>=0.4.0-alpha.1 <0.5.0` 范围覆盖。   |
| `0.4.1-alpha.1` | 新目标 | Windows 两种预设通过 | 在保留原有范围的基础上精确补充。             |

`node scripts/check-compatibility.ts --matrix` 输出供 CI 使用的目标版本 JSON 数组，即 `["0.4.0-rc.2","0.4.1-alpha.1"]`。基线继续由开发依赖锁定并在常规检查中使用。

## 声明规则

- `engines.dsh` 与 `@deepseek-ai/dsh-tool-web` 保留原有版本并集，追加精确版本 `0.4.1-alpha.1`。
- `@deepseek-ai/dsh-credentials`、`@deepseek-ai/dsh-tools` 和 `@deepseek-ai/dsh-web` 保留 `<0.4.0 || >=0.4.0-alpha.1`，追加精确版本 `0.4.1-alpha.1`。
- `@deepseek-ai/cordis` 在两个宿主中分别为 `4.3.0` 与 `4.3.1-alpha.1`。预发布版本需要显式列入 peer 范围。
- 新增预发布宿主时，以宿主实际接口形状判断兼容性，不按版本号分支实现行为。
- 未完成对应宿主的安装、工具调用和浏览器验收前，不得将新目标标记为已通过。

## 已发布版本核验

2026-12-29 通过 `npm view <包名> versions --json` 核对以下五个包，均包含 `0.4.0-rc.1`、`0.4.0-rc.2` 和 `0.4.1-alpha.1`：

- `@deepseek-ai/dsh`
- `@deepseek-ai/dsh-credentials`
- `@deepseek-ai/dsh-tool-web`
- `@deepseek-ai/dsh-tools`
- `@deepseek-ai/dsh-web`

## Windows 验收记录

[PR #144](https://github.com/qikairo7/dsh-reach/pull/144) 的提交 [`7e1b412`](https://github.com/qikairo7/dsh-reach/commit/7e1b412aa70412178a9eaa4a04aa437bf94c689c) 在 [Windows 宿主验收](https://github.com/qikairo7/dsh-reach/actions/runs/52581052091) 中通过了两组场景。工作流将两个目标宿主分别安装到隔离目录，核对 CLI 版本后，在每个版本上执行以下检查。

- 直接调用模式（`standard`）通过 7 项，覆盖打开设置、保存快速回退次数、停用一项搜索能力后刷新检查其余服务，以及网页工具和连续调用。
- 程序调用模式（`ptc`）通过 4 项，覆盖相同的设置流程，以及在一次会话中通过 `run_code` 调用网页工具。

两版合计 22 项。宿主和浏览器实际运行，模型与网页响应由隔离环境提供。结果仅适用于上述提交与预设，不能据此判断外部供应商当前是否可用或是否计费。

后续提交的结果以 [Windows 兼容性工作流](../.github/workflows/compatibility.yml) 的对应运行为准。

### 会话就绪检查

隔离宿主的 [预设配置](../tests/support/e2e-host.patch.yml) 读取 `DSH_E2E_PRESET`。未设置时使用 `standard`。显式值只接受 `standard` 和 `ptc`。前者启用旧版模式，后者通过 `run_code` 调用工具。

打开会话时，`openDsh` 先等待插件入口，再关闭引导弹窗。标准模式检查模式按钮。PTC 检查会话输入框，中文和英文界面分别匹配「描述你想要构建的内容」和「Describe what you want」。输入框在点击「新建会话」前就应可见。新建会话后仍要重新等待输入框才能发送任务。

就绪标识须连续两次可见。关闭弹窗会重置连续次数。关闭弹窗和检查控件合计最多 150 轮，只有检查控件才消耗单独设置的检查次数。超时错误会报告预设、关闭弹窗次数、控件检查次数和最后连续可见的次数。设置页和工具调用测试应在此处停止，避免继续点击或发送任务。

[浏览器回归](../tests/web-preset.e2e.ts) 只隐藏当前预设的就绪控件，保留插件入口。标准模式还会确认输入框依然可见。两次检查后应报告对应预设的超时。恢复控件后，同样两次检查应通过。

2026-12-30 使用同一份 Windows 工作流对比了两个提交。两次都在 `0.4.0-rc.2` 和 `0.4.1-alpha.1` 上分别通过 7 项标准模式和 4 项 PTC 验收，共 22 项。以下记录早于新增的隐藏控件场景。

- 已合并基线 [PR #156](https://github.com/qikairo7/dsh-reach/pull/156) 的提交 [`9596c0f`](https://github.com/qikairo7/dsh-reach/commit/9596c0f0756e75a377b301f72aaade64ca2b1954) 在 [双版本验收](https://github.com/qikairo7/dsh-reach/actions/runs/52725189710) 中用时 835 秒。
- [PR #148](https://github.com/qikairo7/dsh-reach/pull/148) 的候选提交 `fc40a3b` 在 [同一工作流的验收作业](https://github.com/qikairo7/dsh-reach/actions/runs/52727841352/job/163189539051) 中通过两种预设，工作流用时 304 秒。

候选提交 `ac29df9` 增加了隐藏整页的回归场景。[双版本验收](https://github.com/qikairo7/dsh-reach/actions/runs/52734814585/job/163213117304) 用时 294 秒，每个版本均通过 8 项标准模式和 5 项 PTC 验收，共 26 项。这一轮未覆盖单独隐藏控件的场景。

## 会话工具调用

DSH Web 在 `0.4.0-rc.2` 默认使用 `standard`，模型可以直接调用 `web_search` 和 `web_fetch`。`0.4.1-alpha.1` 默认使用 `ptc`，模型通过 `run_code` 调用同名工具。后一种模式在轨迹中把网页请求显示为子工具。升级后看到 `run_code` 时，展开子工具即可核对来源、正文或拒绝原因。

隔离验收在直接调用场景中启用旧版模式，以便在新宿主中继续核对原有行为。兼容性工作流还会在两种预设下分别执行同一会话，检查搜索来源、读取官方正文和拒绝回环地址。模拟模型只负责发出工具调用，网页夹具不消耗供应商额度。工作流不会更改个人配置。

## 检查命令

- `node scripts/check-compatibility.ts`：检查版本清单、`package.json` 范围与开发基线、双语 README 安装要求、本页版本记录和贡献指南引用是否一致。
- `node scripts/check-compatibility.ts --matrix`：输出目标版本字符串数组 JSON。
- `pnpm docs:generate`：同步受生成器管理的双语 README 安装要求和依赖说明。
