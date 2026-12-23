---
name: dsh-reach-explore
description: "在 DSH-Reach 中追查用户可见行为、正式宿主装配、provider 实现或相似代码时使用。"
---

# DSH-Reach 探索

先读 `docs/GLOSSARY.md`、`docs/CORE-FLOWS.md` 和 `docs/CODE-MAP.md`，再查源码。代码是行为事实源，以 `src/`、`config/`、`package.json` 为准；`tests/`、`e2e/` 是验证证据，不定义行为。

把可见现象落到公开入口，再沿 `src/index.ts` 的 `apply` 追到正式宿主、路由和 provider。区分 `src/providers/` 的生产实现与 `tests/`、`e2e/` 的 stub、夹具和测试上下文，找相似实现时核对能力登记与正式接线。

复用同工作树环境证据，只补缺口。用 CodeGraph 定位、codebase-memory 查关系前核对索引根与时效，已有 AEL 按需查。已读片段不重读，工具缺失直接回源码。结论区分意图、实现、验证和未决，未证实内容标未决或未验证。
