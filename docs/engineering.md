# 工程维护与验收门槛

## 审查和恢复

一个可独立验收与回退的变更使用一个分支和一个 PR。后续修正继续提交到同一 PR。若[凭据扫描](../.github/workflows/qa-security.yml)发现真实泄露，请立即撤销或轮换凭据，再处理受影响的历史记录。

在启用[云端审查](../.github/workflows/cloud-review.yml)前，请确认允许向[所选服务](../config/cloud-review.json)发送公开差异和相关调用上下文。官方 OpenCodeReview Action 会公开评论并保存报告和错误日志。请勿提交敏感材料。审查可能计费，未设 Token 预算上限。审查卡片用于定位问题，放行依据是可信主线核对过的签名和检查记录。

- 云端审查使用仓库 Secret `ANTDIGITAL_API_KEY`。签名私钥 `REVIEW_SIGNER` 仅放在限制为 `main` 的 `review` 环境，公钥放在仓库变量 `CLOUD_REVIEW_PUBLIC_KEY`。签发和验签端升级时一起核对固定版本。
- 重试时，在 `main` 手动运行 `cloud-review` 并填写 PR 编号。只汇总统计时留空。工作流本身有变更时，另行核对可信基准与实际运行结果。
- 主线异常时先暂停后续合并。要停用自动审查，先禁用工作流并取消在途合并，再撤销环境密钥和对应公钥。恢复前重新审查。

补录 Windows 验收时，参照[兼容性记录](./compatibility.md#windows-验收记录)关联同仓已合并的 PR、受测提交和成功运行。[取证脚本](../scripts/pr-review/run-evidence.ts)会核对三者。

本地备用审查需在与远端 `main` 一致的干净工作树中运行。将 `REVIEW_CODEX_HOME` 设为隔离配置目录的绝对路径，在 `config.toml` 中固定模型和路由。签发与验签分别使用 `REVIEW_PRIVATE_KEY` 和 `REVIEW_PUBLIC_KEY`。仅向专用模型进程传递 `REVIEW_PROVIDER_TOKEN`。如需计量，将 `REVIEW_METER` 指向签发端的私有 JSONL 文件。

`pnpm review:independent <PR号>` 默认只在本地保存审查收据。获得派发授权后才可追加 `--dispatch`，将收据发送到合并工作流。

## 计量失败和误判复盘

计量失败后，在 PR 更新前从 `main` 手动运行 `cloud-review`，只填写 `recover_run`。填入原始运行编号，若已重试，填入 `运行编号.尝试次数`。补记需要原作业日志，且 PR 最新提交须与原记录一致。补记不会调用模型、签名或合并。官方 OCR 只提供批次总量，无法据此推算请求次数。费用按供应商账单核对，缺失数据保留为未知。

观察期结束后由维护者标记 `delivery:observed`。发生回滚或事故时加上 `delivery:rollback` 或 `delivery:incident`。只用已观察的 PR 计算比率。修复标题不足以判定事故。

复盘时隐藏修复和标签，用同一输入回放正常版与故障版。独立维护者可在对应提交的 PR 审查首行填写 `DSH-Reach: TP`、`FP`、`TN` 或 `FN`，附可复核的触发条件与证据。缺少独立标注时保留未知。

## 当前门槛

每个手写代码文件最多 500 行。第 501 行会被 `pnpm check:standards` 拒绝。

下表由 `pnpm docs:generate` 从工程检查脚本和覆盖率配置生成。三个范围分别统计，单个关键模块还要通过对应的门槛。

| 范围                   |  行 | 分支 |   函数 |
| ---------------------- | --: | ---: | -----: |
| 服务端                 | 90% |  60% |    70% |
| 插件入口               | 95% |  60% |    80% |
| 客户端                 | 90% |  65% |    80% |
| `src/cloudPolicy.ts`   | 83% |  67% | 不单设 |
| `src/settings.ts`      | 92% |  46% | 不单设 |
| `src/searchResults.ts` | 68% |  44% | 不单设 |
| `src/officialDocs.ts`  | 90% |  38% | 不单设 |
