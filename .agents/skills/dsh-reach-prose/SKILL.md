---
name: dsh-reach-prose
description: "仅当主目标是润色、压缩、审校或编辑 DSH-Reach 的文档句子、工具描述、UI 文案与错误提示，且不改变语义、行为或契约时使用。"
---

# DSH-Reach 文字编辑

保留完整事实、条件、否定范围、例外与失败后果，删减不减少信息。先定位文字所属的最小源文件，再以 `src/`、`config/`、`package.json` 为事实源核对。

## 项目判断

- 从 `src/settings.ts` 核对 `anysearchFetchEnabled` 等抓取字段，从 `src/providers/router.ts` 核对路由。直连调试变量 `DSH_WEB_HTTP_ALLOW_PRIVATE` 和网址限制见 `src/host.ts`，云端请求和结果复核见 `src/cloudPolicy.ts`。
- 工具双语范围、上限与参数名核对 `src/providers/router.ts` 与相关 provider 描述，保留 `web_search`、`web_fetch` 等标识并保持中英文一致。
- 保存失败与冲突核对 `src/client/locale.ts`，保留 `saveFailed`、`saveConflict` 与普通拒绝、冲突的区分。
- 不可恢复的安全拒绝核对 `src/errors.ts` 与 `src/host.ts`，保留 `WEB_PRIVATE_URL`、`isRecoverable` 等标识，不给重试建议。

## 保留与删减

- 保留限制、兼容承诺和必要的局部事实。不编造日期、数字、时限、能力、因果或保证，不确定表达保持原强度。
- 文档、示例、工具描述、UI 和错误提示不写真实 Key、Cookie、会话文件、个人路径或敏感内网信息。
- 删除推理过程、执行旁白、重复劝说和装饰性表述，只保留读者需要的事实与动作。
- 诊断写清失败对象或路径和违反的规则。确有可恢复动作时再给下一步，不强制每条提示都带重试。保留错误码、`{status}` 等占位符、命令和字段名原样。
- 生成区与 `docs/CODE-MAP.md` 由脚本维护。改措辞时修改所属生成源，再运行对应生成命令。

## 入口与验证

- 按主目标只选一个入口。混合任务由行为、文档或契约入口负责，本 Skill 不自动串行加载，只复用已有证据。
- 语义、契约、结构或行为需要变化，或文档、代码与公开承诺冲突时停下，保留原文并报告差异。
- 纯措辞改动核对最终 diff、引用和受影响的生成结果。工具描述、UI 或错误提示需同时核对所属公开入口或快照。
- 修订、输入、依赖和主张一致且已有记录可核验时复用证据，否则只重验受影响部分。
