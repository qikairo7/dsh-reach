# 宿主兼容性

本页记录 DSH-Reach 对 DeepSeek Harness 的兼容基线、新增目标和验收状态。版本清单以 [config/compatibility.ts](../config/compatibility.ts) 为唯一事实源，包声明位于 [package.json](../package.json)。宿主声明变化时，同步更新本页、双语 README 安装要求和贡献指南，并运行 `node scripts/check-compatibility.ts`。

## 版本矩阵

| DSH 版本        | 角色   | 验收状态           | 说明                                         |
| --------------- | ------ | ------------------ | -------------------------------------------- |
| `0.4.0-rc.1`    | 原基线 | 既有基线           | 当前开发依赖与 README 复现入口均指向该版本。 |
| `0.4.0-rc.2`    | 新目标 | Windows 设置页通过 | 由现有 `>=0.4.0-alpha.1 <0.5.0` 范围覆盖。   |
| `0.4.1-alpha.1` | 新目标 | Windows 设置页通过 | 在保留原有范围的基础上精确补充。             |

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

在 Windows 隔离目录分别安装两个目标宿主并核对 CLI 版本。每个版本均通过打开设置、保存快速回退次数、关闭第二项搜索能力后刷新并检查其他服务三项验收。双版本兼容性验收仅在 Windows 运行，结果以对应提交的 [兼容性工作流](../.github/workflows/compatibility.yml) 为准。设置页验收不覆盖所有供应商或真实计费场景。

## 会话工具调用

DSH Web 在 `0.4.0-rc.2` 默认使用 `standard`，模型可以直接调用 `web_search` 和 `web_fetch`。`0.4.1-alpha.1` 默认使用 `ptc`，模型通过 `run_code` 调用同名工具。后一种模式在轨迹中把网页请求显示为子工具。升级后看到 `run_code` 时，展开子工具即可核对来源、正文或拒绝原因。

隔离验收在直接调用场景中启用旧版模式，以便在新宿主中继续核对原有行为。兼容性工作流还会在两种预设下分别执行同一会话，检查搜索来源、读取官方正文和拒绝回环地址。模拟模型只负责发出工具调用，网页夹具不消耗供应商额度。工作流不会更改个人配置。

## 检查命令

- `node scripts/check-compatibility.ts`：检查版本清单、`package.json` 范围与开发基线、双语 README 安装要求、本页版本记录和贡献指南引用是否一致。
- `node scripts/check-compatibility.ts --matrix`：输出目标版本字符串数组 JSON。
- `pnpm docs:generate`：同步受生成器管理的双语 README 安装要求和依赖说明。
