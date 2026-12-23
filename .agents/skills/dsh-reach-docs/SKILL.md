---
name: dsh-reach-docs
description: "编写、修改或审阅 DSH-Reach 用户与贡献者公开文档的语义、结构或事实时使用。仅润色、压缩、审校文字且不改语义时用 dsh-reach-prose；内部开发、UI 文案、验收或其他 Skill 不触发。"
---

# DSH-Reach 公开文档

只处理用户与贡献者公开文档，不接管内部开发、UI 文案、验收或其他 Skill。先看 `AGENTS.md`、`CONTRIBUTING.md` 和目标正文。事实源是 `src/`、`config/` 和 `package.json`；`tests/`、`e2e/` 是验证证据，不定义行为。

## 入口与事实

- 业务术语、关键流程和代码入口以 `docs/GLOSSARY.md`、`docs/CORE-FLOWS.md`、`docs/CODE-MAP.md` 导航。
- 安装与首次使用归 `README.md`，贡献流程归 `CONTRIBUTING.md`，配置、排障与真实验收归 `docs/GUIDE.md`，配置参考与安全边界说明分别归 `docs/CONFIGURATION.md` 与 `docs/requirements/SAFETY.md`；与代码冲突时按代码修正。
- 版本、脚本与宿主兼容性以 `package.json` 为准，不在文档复制范围。承诺与实现不符时，已确认的写为缺陷，未决交用户，不为贴合实现弱化承诺。
- 仅当现有证据不足以判断实现是否兑现文档承诺时，按[变更验证](../dsh-reach-verify/SKILL.md)核对公开入口和反例。

## 生成区

生成区与 `docs/CODE-MAP.md` 由脚本维护，不手改。先改事实来源，再运行 `pnpm docs:gen` 或 `pnpm code:map`。

## 隐私与边界

公开文档、示例、截图和 PR 不写真实 Key、Cookie、会话文件、个人路径或敏感内网信息。示例用占位符，凭据只写引用名。隐私、出网与凭据表述以 `src/`、`config/` 和 `docs/requirements/SAFETY.md` 为准；冲突时按代码修正文档，不把未验证承诺写成已实现。

## 兼容性与校验

改标题、文件名或相对链接后同步引用与锚点，不新增 `.en.md` 或 `.zh.md` 副本。文档改动运行 `pnpm docs:check`，涉及 `.agents/` 或路径边界时运行 `pnpm exec tsx scripts/check-boundary.ts`。报告实际运行项与跳过项。
