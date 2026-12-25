## 改了什么

一两句说明外部可观察行为变化（改了哪个入口行为、设置项或安全边界），不写内部过程流水账。

## 风险分区

- [ ] 绿区：不触及 `scripts/green-zone.ts` 定义的红线，必过检查全绿后自动合并。
- [ ] 红线：涉及计费/配额、凭据与密钥、出网安全、`.github/`、`.ael/`、`config/`、`package.json` 或门禁脚本，需维护者审查并手动合并。

红线 PR 补充影响面、回滚办法与验证记录。

## 验证

按改动范围运行并在 PR 勾选确认（完整验证与合并门禁以 CI 为准）：

```bash
pnpm check
node scripts/e2e-run.ts --target logic --no-coverage-gate
pnpm e2e
```

- [ ] 已运行与本次改动相关的验证并通过，未验证项已注明。
- [ ] 未修改 `.ael` pin 锁定的测试断言，未下调 `config/coverage.ts` 阈值或跳过必跑测试。
- [ ] 代码、脚本、配置与 YAML 保持 0 注释。
- [ ] 未写入密钥、本机绝对路径或内部模型/网关标识。

关联工单：Closes #
