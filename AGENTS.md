# DSH-Reach

DeepSeek Harness 插件。用户通过 `web_search` 和 `web_fetch` 使用多来源搜索与抓取。新增来源时优先在现有工具内解决，避免让用户感知供应商差异。

- 首次贡献先看 [CONTRIBUTING.md](./CONTRIBUTING.md)。行为以 [src](./src) 为准，修改前用 `ael contract <文件>` 查组件边界和绑定验证器。
- 修改设置定义或界面文案时，按[维护文档](./CONTRIBUTING.md#维护文档)重新生成配置参考。
- 变更行为时，从公开入口验证用户能观察到的结果。对隐私和出网限制，同时检查哪些请求根本不该发生。
- 验证命令与适用范围见 [验证方式](./CONTRIBUTING.md#验证方式：e2e-一选到底)。局部逻辑用 `pnpm e2e --target logic --fast <测试文件>`，提交前跑 `pnpm check`，宿主交互或完整验收跑 `pnpm e2e`。`--fast` 关闭覆盖率采集与门槛，保留网络隔离，结果不能替代正式验收。
- 每个手写代码文件最多 500 行。索引只辅助定位，CodeGraph 查结构，codebase-memory 查调用关系，Serena 查 TypeScript 符号。关键结论回到源码和公开入口复验。
- 提 PR 前按[风险规则](./scripts/green-zone.ts)确定验证范围。仅经授权部署的独立审查流程可在全部门禁通过后自动合并。直接推送、手动合并、改写历史和正式发布仍须维护者当次明确授权。
