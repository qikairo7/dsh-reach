### 参与贡献

#### 反馈问题

普通问题请在 [Issues](https://github.com/qikairo7/dsh-reach/issues) 附上插件版本、宿主版本、最小复现步骤、预期和实际结果。安装见[使用说明](./README.md)，配置键见[配置字段](./docs/configuration.md)。

疑似漏洞或凭据泄漏请按[安全政策](./.github/SECURITY.md)走[私密报告入口](https://github.com/qikairo7/dsh-reach/security/advisories/new)。入口不可用时请等待恢复。请从日志、截图和样本中移除密钥、Cookie、账号信息、会话和本机路径。

#### 本地开发

使用 [.node-version](./.node-version) 指定的 Node.js 和 [项目清单](./package.json) 指定的 pnpm。将 [AEL 0.3.0](https://github.com/0xff-ai/ael/releases/tag/v0.3.0) 加入 `PATH`。在克隆目录安装依赖。桌面验收需要 Chromium，缺少浏览器时再执行第二条命令。

```bash
pnpm install --frozen-lockfile
pnpm exec e2e-web install chromium --with-deps
```

##### <a name="验证方式：e2e-一选到底"></a>验证方式：E2E 一选到底

```bash
pnpm check
pnpm e2e
```

要单独复现某个逻辑场景，运行 `node scripts/e2e-run.ts --target logic --no-coverage-gate <测试文件>`。局部运行没有全量覆盖率结论。桌面失败时打开 `.e2e/run/report.html`。需要交互排查时运行 `node scripts/e2e-inspect.ts`，用 E2E MCP 连接隔离宿主，结束后关闭会话并按回车停止宿主。

用 `good` 标签筛选好测试。这些场景曾暴露真实缺陷、阻止错误交付，或在重构后保留了同一回归的检查。复验时可运行以下命令。

```bash
node scripts/e2e-run.ts --tag good --workers 1 --no-coverage-gate
```

PR 中的原始失败记录和复验结果可用于判断哪些用例适合标记。合并后，仍能检出原有回归的场景保留标签。默认套件和覆盖率要求保持不变。

默认验收使用隔离环境。另行录制模型操作会把页面观察发给所选模型，可能计费。请勿使用个人登录页面。历史场景的运行方法见[离线评测](./tests/agent-eval/README.md)。

##### 维护文档

运行 `pnpm docs:generate` 更新配置、依赖、安装要求和工程门槛，再用 `pnpm check:readme` 检查。修改 Wiki 后，运行 `pnpm check:wiki <Wiki克隆目录>`。

- 宿主版本见 [config/compatibility.ts](./config/compatibility.ts)，验收记录见 [docs/compatibility.md](./docs/compatibility.md)。运行 `node scripts/check-compatibility.ts` 核对声明。
- 更换依赖或移植源码时，请核对[依赖用途](./docs/dependencies.md)、上游版本和[第三方许可声明](./.github/THIRD_PARTY_NOTICES.md)。许可原文需要人工复核。

#### 提交审查

按 [PR 模板](./.github/PULL_REQUEST_TEMPLATE.md) 说明用户能观察到的变化、验证结果、剩余风险和恢复办法。契约调整请附上 `ael pin` 差异和原保障仍然有效的证据。提交、PR 和发布说明不加 AI 署名。

将完整变更路径保存为 JSON 数组，连同基准和待审提交的完整 SHA 一起传给分类命令。

```bash
node scripts/green-zone.ts <paths.json> <base-sha> <head-sha> --explain
```

工作流自身发生变化时，请独立核对可信基准和真实运行记录。直接推送、手动合并、改写历史和发布均需维护者当次明确授权。签发、停用与计量补记见[工程维护](./docs/engineering.md)。历史 Jev 回放会调用付费服务，需单独授权。回放分数与当前签名审查结果分开统计。

##### 归档与恢复

从完整克隆备份主线和标签。将 `WIKI_DIR` 指向 Wiki 的完整克隆。读取 GitHub 记录需要已登录的 `gh`。选择未使用的恢复目录。

```bash
mkdir -p tmp/backup
pnpm --silent topology > tmp/backup/topology.json
pnpm archive:history capture tmp/backup/history "${WIKI_DIR:?请先设置 Wiki 完整克隆目录}"
pnpm archive:forge capture --out tmp/backup/forge.json
pnpm archive:forge verify --in tmp/backup/forge.json
pnpm archive:history restore tmp/backup/history tmp/recovered-git
pnpm archive:forge restore --in tmp/backup/forge.json --out tmp/recovered-forge
```

核对恢复后的提交、标签和 `gaps` 中的缺项。决策档案仅保存脱敏摘要，与 Git 备份分开保管。原始讨论、凭据和工具轨迹不入档。恢复只写入本机新目录。可从 `INDEX.md` 查回决策。请在受控位置另存校验值和恢复工具。

#### 发布与恢复

在 `main` 手动运行 [publish](./.github/workflows/publish.yml)，保持 `publish=false` 和 `verify_only=false` 进行预演。维护者审核预演并明确批准后，才可重新运行并设置 `publish=true`。

中断后先用 `verify_only=true` 核对已发布版本。若同版本包内容冲突，请停止并核对[恢复判定](./scripts/release-recovery.ts)，避免覆盖已有产物。
