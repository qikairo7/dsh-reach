---
name: dsh-reach-ui
description: "修改或验收 DSH-Reach 的桌面设置页、DSH 官方组件、主题、保存读回、双语文案、键盘操作、减少动效或强制色彩时使用。"
---

# DSH-Reach 桌面设置页

只面向桌面浏览器 DSH Web。界面约束见 [AGENTS.md 的桌面面板设计](../../../AGENTS.md#桌面面板设计)。真实验收命令见[操作指南](../../../docs/GUIDE.md#真实验收)，隔离宿主、留证和清理按[真实验收入口](../dsh-reach-acceptance/SKILL.md)执行。

## 实现入口

- 宿主模块位于 `src/client/index.ts` 和 `src/client/host.ts`。客户端只加载 `react` 与 `@deepseek-ai/dsh-client-ui-primitives`，页面沿用宿主提供的 `SettingsForm`、`SettingsValueField`、`SettingsSecretField`、`SegmentedControl`、`Switch`、`Menu`、`Tooltip` 等组件。
- 页面、草稿和字段目录位于 `src/client/page.ts`、`src/client/draft.ts`、`src/client/catalog.ts`。
- 主题与样式位于 `src/client/style.ts`。颜色、边框和焦点环使用 `--dsw-*` 宿主变量，样式限定在 `.dshws-page`。保留 `:focus-visible`，在 `prefers-reduced-motion: reduce` 下关闭过渡与动画，在 `forced-colors: active` 下保留边框、选中标记和焦点环。
- 保存读回通过 `ConfigForm.getSnapshot()`、`subscribe()` 和 `mutate(operations, expectedRevision)` 完成。保存、冲突、拒绝、不可达和凭据失败都要保留草稿并显示对应反馈，修改后核对保存、重载或重进以及冲突恢复。
- 双语文案在 `src/client/locale.ts` 同步维护 `en` 与 `zh`，工具描述、设置词条和状态提示一起改。

## 核对首次使用

从真实桌面首屏检查一次搜索和抓取。先看用户能否找到模式、各服务的抓取开关、凭据入口和验证结果，再决定是否需要说明文字。可选 Key 的提示应指向本服务的「Key 与服务参数」。收费条件靠近凭据，网址外发范围靠近对应服务的抓取开关。用文字和宿主状态标记共同说明错误或选中状态。检查最长中英文提示、空槽、无效草稿、滚动和保存冲突。

优先用间距和对齐表达分组。边框、颜色、动效各自传达明确状态，切换时核对运动途中与结束后的布局。按需参考 [Vercel 的设计指南](https://vercel.com/design.md) 中有关信息顺序、真实内容、动效和无障碍的原则。视觉规范沿用本项目与 DSH 宿主。

## 验证入口

- 先运行 `pnpm check:invariants`，覆盖 UI 契约、双语文案键和样式约束。
- 在隔离真实宿主中运行 `pnpm e2e:ui <会话文件>`。脚本核对中英文切换与重载、强制色彩、保存后重载、双页冲突、键盘 `Enter`、`Space`、`Escape`、`Tab`、深色主题、减少动效和焦点环。
- `e2e/contracts/check-ui-contract.ts` 与 `scripts/check-ui-dictionary.ts` 补充检查控件行为和双语词条。真实宿主缺少可观察结果时记为未验证。
- 验收截图只保留真实、单一的桌面 Web 视口。完成真实宿主验收后按[真实验收入口](../dsh-reach-acceptance/SKILL.md)清理进程、端口和隔离目录。
