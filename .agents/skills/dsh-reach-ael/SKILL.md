---
name: dsh-reach-ael
description: "仅用于建立、修改或审查 DSH-Reach 的 AEL 契约、绑定或 pin。单独查询 ael contract 不触发。"
---

# DSH-Reach AEL 契约

设计阶段先列出受影响 AEL 实体、代码绑定和独立验证器。每次聚焦一个不可接受的后果，根据已确认需求写清触发条件、禁止出现的可观察结果和适用范围；意图不明时标记 `UNRESOLVED`，不把现有实现当成需求。

用 `ael contract <file>` 查归属和约束，必要时用 `ael inspect <id>` 展开。对照 `.ael/`、`src/`、`config/`、`package.json` 和现有验证器，复用已有实体，只补支撑这条规则的最小绑定。审查时只读，行为变更在实现时同步更新绑定与验证器引用。

- 用 `impl.Bind.code` 定位实现，用 `verified_by` 指向独立验证器；预期从已确认需求推导，不由生产实现生成答案。`ael check` 检查绑定和漂移，不执行验证器。
- 单独运行相关验证器，报告命令、结果和覆盖范围；未运行就标明未验证。
- 仅在证明检查器通过后报告形式证明成立，注明假设和模型范围。测试通过不能替代证明。

覆盖不全时保留已有 `verified_by`，在对应规则或操作的 `impl.Bind.unverified` 中用 `impl.Gap` 写明未测条件和可能漏掉的回归。

发现漂移时先说明变动及影响。`ael pin` 仍须在用户审阅差异并明确授权后运行，逐项核对 `.ael/ael.pins` 的变化。
