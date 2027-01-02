# 项目依赖说明

本页由 [依赖文档脚本](../scripts/dependency-reference.ts) 生成。修改依赖后按[本地开发命令](../CONTRIBUTING.md#本地开发命令)更新，请勿直接编辑本页。

新增或更新依赖、核对依赖用途与许可证时阅读本文。安装范围来自 [package.json](../package.json)，锁定版本来自 [pnpm-lock.yaml](../pnpm-lock.yaml)。许可证标识取自对应版本的包清单。移植源码和随包分发的许可见[第三方声明](../.github/THIRD_PARTY_NOTICES.md)。

## 运行依赖

[插件入口](../src/index.ts)和[正文清洗](../src/clean.ts)会加载这些包。升级后检查设置校验、特殊字符、链接和表格。

- [`@deepseek-ai/schemastery`](https://www.npmjs.com/package/@deepseek-ai/schemastery) `3.21.0`（MIT）。在插件入口定义设置结构和校验规则。声明范围为 `>=3.18.1-rc.1 <4 || ~3.20.2-alpha.4`。
- [`entities`](https://www.npmjs.com/package/entities) `9.0.1`（BSD-2-Clause）。解码正文和链接中的 HTML 实体，重建表格时转义单元格文本。
- [`parse5`](https://www.npmjs.com/package/parse5) `8.1.1`（MIT）。在本机解析 GitHub 源文件和 X 页面，不执行脚本或加载子资源。

## 宿主接口

DSH 提供以下接口。版本号是开发环境锁定的版本，宿主范围是插件声明的兼容条件。升级后在真实宿主中复查工具注册、凭据读取和请求隔离。

- [`@deepseek-ai/cordis`](https://www.npmjs.com/package/@deepseek-ai/cordis) `4.3.0`（MIT）。提供插件上下文和服务注入接口。宿主范围为 `>=4.0.5-alpha.1 <5 || ~4.2.2-alpha.3 || 4.3.1-alpha.1 || 4.3.1-alpha.3`。
- [`@deepseek-ai/dsh-credentials`](https://www.npmjs.com/package/@deepseek-ai/dsh-credentials) `0.4.0-rc.2`（MIT）。创建凭据引用，供插件向宿主查询密钥。宿主范围为 `<0.4.0 || >=0.4.0-alpha.1 || 0.4.1-alpha.1`。
- [`@deepseek-ai/dsh-tool-web`](https://www.npmjs.com/package/@deepseek-ai/dsh-tool-web) `0.4.0-rc.2`（MIT）。宿主提供 `web_search` 和 `web_fetch` 的工具包；插件核对 profile 是否加载它，测试用其注册函数挂载工具。宿主范围为 `>=0.2.2-rc.3 <0.4.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || >=0.4.0-alpha.1 <0.5.0 || 0.4.1-alpha.1`。
- [`@deepseek-ai/dsh-tools`](https://www.npmjs.com/package/@deepseek-ai/dsh-tools) `0.4.0-rc.2`（MIT）。为轮次跟踪和调用注记补充 `tools/execute` 事件与工具调用上下文类型。宿主范围为 `<0.4.0 || >=0.4.0-alpha.1 || 0.4.1-alpha.1`。
- [`@deepseek-ai/dsh-web`](https://www.npmjs.com/package/@deepseek-ai/dsh-web) `0.4.0-rc.2`（MIT）。定义搜索和抓取接口、结果结构与错误类型。宿主范围为 `<0.4.0 || >=0.4.0-alpha.1 || 0.4.1-alpha.1`。

[设置页](../src/client/index.ts)通过 DSH Web 的模块加载器使用宿主提供的 `react`。控件基于内联打包的 `@ui-sdk/core` 行为原语和 `--dsw-alias-*` 主题令牌实现。升级宿主后应检查设置页能否打开、交互和保存，以及工具调用注记能否显示。

## 开发工具

这些包用于构建、测试、文档和发布。开发环境也安装上面的宿主包，本节不重复列出。间接依赖由锁文件记录，版本覆盖规则见 [pnpm 工作区配置](../pnpm-workspace.yaml)。

- [`@ai-sdk/openai-compatible`](https://www.npmjs.com/package/@ai-sdk/openai-compatible) `3.0.112`（Apache-2.0）。为评测脚本和 E2E 智能体配置创建兼容 OpenAI 接口的模型客户端。
- [`@ai-sdk/typesafe-ai`](https://www.npmjs.com/package/@ai-sdk/typesafe-ai) `3.0.59`（Apache-2.0）。当前仓库没有直接消费者，保留为开发依赖。
- [`@dshq/cli`](https://www.npmjs.com/package/@dshq/cli) `2.1.3`（MIT）。检查插件包的质量评分，验证未知服务能否被识别并拒绝。
- [`@e2e-dev/core`](https://www.npmjs.com/package/@e2e-dev/core) `0.27.0-beta.2`（Apache-2.0）。满足 Web 测试适配器对测试核心的 peer 依赖。
- [`@e2e-dev/html-reporter`](https://www.npmjs.com/package/@e2e-dev/html-reporter) `0.0.5-beta.2`（Apache-2.0）。输出可在浏览器中查看的测试报告。
- [`@e2e-dev/web`](https://www.npmjs.com/package/@e2e-dev/web) `0.18.0-beta.2`（Apache-2.0）。在隔离的宿主网页中执行交互测试。
- [`@jridgewell/trace-mapping`](https://www.npmjs.com/package/@jridgewell/trace-mapping) `0.3.31`（MIT）。当前仓库没有直接消费者，保留为开发依赖。
- [`@types/node`](https://www.npmjs.com/package/@types/node) `26.6.12`（MIT）。为 Node.js 内置接口提供类型声明。
- [`@types/react`](https://www.npmjs.com/package/@types/react) `19.3.4`（MIT）。为设置页的 React 组件调用提供类型声明，运行时不加载。
- [`@types/semver`](https://www.npmjs.com/package/@types/semver) `7.8.0`（MIT）。为版本比较和范围判断提供类型声明。
- [`@ui-sdk/core`](https://www.npmjs.com/package/@ui-sdk/core) `0.1.0-beta.26`（Apache-2.0）。提供开关、复选框、单选组、标签页和渲染器行为原语，随设置页打包。
- [`ai`](https://www.npmjs.com/package/ai) `7.1.23`（Apache-2.0）。在模型评测脚本和智能体测试运行时中调用模型；插件运行时不依赖它选源。
- [`conventional-commits-parser`](https://www.npmjs.com/package/conventional-commits-parser) `7.1.6`（MIT）。解析提交记录，为发布计划提取变更类型。
- [`e2e`](https://www.npmjs.com/package/e2e) `0.27.0-beta.2`（Apache-2.0）。运行行为测试并汇总结果。
- [`fast-check`](https://www.npmjs.com/package/fast-check) `5.0.1`（MIT）。生成并收缩 Key 冷却边界的公开接口随机属性测试。
- [`knip`](https://www.npmjs.com/package/knip) `6.59.0`（ISC）。检查运行入口未引用的文件、导出与依赖。
- [`marked`](https://www.npmjs.com/package/marked) `18.4.5`（MIT）。解析 Markdown，供文档预览、链接检查和发布计划核对 CHANGELOG 标题。
- [`marked-gfm-heading-id`](https://www.npmjs.com/package/marked-gfm-heading-id) `4.1.5`（MIT）。生成与 GitHub 风格一致的标题锚点，供文档预览和页内链接检查使用。
- [`oxlint`](https://www.npmjs.com/package/oxlint) `1.100.0`（MIT）。检查代码规范与潜在错误。
- [`oxlint-tsgolint`](https://www.npmjs.com/package/oxlint-tsgolint) `7.1.2000`（MIT）。为 Oxlint 类型感知规则提供 TypeScript 类型检查后端。
- [`prettier`](https://www.npmjs.com/package/prettier) `3.10.3`（MIT）。统一代码和文档格式，并格式化生成内容。
- [`react`](https://www.npmjs.com/package/react) `19.3.1`（MIT）。开发时提供宿主 React 的类型与模块解析；发布包把 `react` 外部化，由宿主模块表提供。
- [`rolldown`](https://www.npmjs.com/package/rolldown) `1.6.0`（MIT）。解析源码语法树，检查仓库工程约束。
- [`semver`](https://www.npmjs.com/package/semver) `7.8.6`（ISC）。比较版本、判断兼容范围并计算发布版本。
- [`tla`](https://www.npmjs.com/package/tla) `0.0.37`（MIT）。为状态与安全约束运行形式化模型检查。
- [`tsdown`](https://www.npmjs.com/package/tsdown) `0.23.13`（MIT）。分别构建 Node.js 插件和浏览器设置页。
- [`typescript`](https://www.npmjs.com/package/typescript) `7.1.2`（Apache-2.0）。检查插件、脚本和测试的类型。
- [`yaml`](https://www.npmjs.com/package/yaml) `2.9.1`（ISC）。读取工作流、锁文件和测试宿主配置。
