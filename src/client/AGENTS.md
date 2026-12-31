# 客户端界面规则

什么时候读本文：修改 `src/client/` 下的设置页、状态模型、组件原语、样式、图标、文案或批注展示前阅读本文。

## 分层职责

- 纯视图渲染文件（`page-backend.ts`、`page-services.ts`、`page-fields.ts`、`page-advanced.ts`、`primitives.ts`）只接 props 渲染与透传事件，不直接 `fetch`、调用凭据写入、读写存储、查询 DOM 尺寸或实现服务可用性规则。
- 交互状态与草稿归 `draft.ts` 和 `page-state.ts`；纯派生计算放无 IO 的 model 函数；HTTP 探测、批注请求与凭据保存分别收口到对应客户端通信/保存模块。
- 后端来源注册与卡片数据只通过 `ctx.configForms`、`ctx.remote` 和受信管理路由访问；密钥值不进入持久表单配置，配置写入与凭据写入部分成功时用明确状态展示剩余待重试项。

## 状态与类型

- 生命周期互斥状态（读取中/就绪/失败、保存中/部分成功/已保存/失败）用 `{ status: '...' }` 判别联合或字符串字面量联合，不用多个布尔拼出非法组合；`disabled`、`readOnly` 等独立属性可用布尔。
- 禁用 TS `enum`（`erasableSyntaxOnly`）；异步响应更新状态沿用序号或请求归属校验，防止旧响应覆盖新状态。
- 新增代码禁止 `@ts-ignore`、非空断言 `!` 和 `as unknown as` 双重强转；HTTP `response.json()` 结果先经类型守卫再使用；函数签名优先使用宿主真实 React / 模块类型而非宽松索引签名垫片。

## 设计变量与界面

- 颜色、背景、文字和状态色用宿主 `--dsw-alias-*`；自有 `--dshws-*` 变量统一定义在覆盖页面与外部批注的作用域，新增样式引用变量而不散落裸颜色或尺寸。
- 允许例外：`1px` 输入框/必要控件边界、键盘 `:focus-visible` 焦点环、`@media (forced-colors: active)` 边界、无障碍屏幕阅读器隐藏几何与 `prefers-reduced-motion` 下的零动效。
- 背景填充区域不叠装饰边框；折叠展开保留高度/透明度过渡；Tab 切换、`[hidden]`、窄屏导航层级与即时校验提示允许即时显隐。
- 纯图标按钮只用于语义唯一的紧凑辅助动作，必须带 `aria-label`（必要时 `title`）且 `primitives.ts` 的按钮原语透传它；破坏性或有歧义的动作保留可见文字。
- 界面文案在 `locale.ts`（英文）和 `locale-zh.ts`（中文）成对添加，键名保持一致；不在代码中拼接多语言句子或写死中文展示串。
