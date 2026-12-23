# 核对模型、机器码与 TypeScript 实现

当规则能写成对所有输入都成立的性质，且关键假设可以明确列出时，用 Lean 验证模型。涉及实际解析、宿主接线或网络行为时，从 TypeScript 入口补观察。

## 云端抓取隔离

在仓库根目录按 [CI](../../../../.github/workflows/check.yml) 使用 [lean-toolchain](../../../../lean-toolchain) 指定的工具链，运行 `lean -DwarningAsError=true proofs/CloudIsolation.lean`。

对照 [Lean 模型](../../../../proofs/CloudIsolation.lean) 和 [CloudFetchGuard](../../../../src/cloudPolicy.ts)，逐段核对同一输入的决定。

- 请求阶段将 `cloudBeginRequest` 对应到 `begin`，核对服务与抓取能力开关、请求地址是否存在，以及 `assertCloudFetchUrl` 的校验结果。
- 返回阶段用 [TinyFish C575](../../../../e2e/contracts/check-tinyfish.ts) 对照 `cloudCommitResult` 和 `private_return_rejected`。用同一份公网请求许可直接调用 `CloudFetchGuard.commit`，确认守卫接受有效公网结果、拒收私网结果。
- `cloudRun` 串联模型中的请求和返回阶段，区分跳过请求、拒收结果和成功返回。只切换直连私网调试开关，三个阶段的决定都应保持不变。

C575 只验证守卫。用同一文件的 C588 对照 `private_return_rejected_end_to_end`，核对宿主 `auto` 入口如何处理 TinyFish 模拟响应中的私网 `final_url`。[C585](oracles.md) 验证 AnySearch 请求和原地址回显。`data.url` 无法反映重定向终点，回显被拒也不能证明宿主把私网结果交给了 `commit`。

## 发现漂移时

Lean 把地址分类、网址是否合法和页面是否有效当作输入。证明通过不能确认 TypeScript 如何解析 URL、处理 DNS 应答或识别页面，也不能确认每个来源都经过守卫。

改动任一侧时，按[契约绑定和已知缺口](../../../../.ael/cloud-fetch.k)检查受影响的分支。用[独立反例](oracles.md)核对实现。若模型与实现不一致，记录最小输入、两侧结果和失效的假设，回到需求确认应改哪一侧。分别报告证明结果、实现观察和未覆盖范围。

## TypeScript 有限状态检查

运行 `pnpm check:tla`，对照[模型](../../../../e2e/oracles/attempts.tla.ts)与[生产策略](../../../../src/attemptPolicy.ts)。逐项核实以下规则。

| 规则 | 判定条件 |
| --- | --- |
| `configuredLimit` | 初始上限和快速抓取收到 401 后的上限均符合预期。 |
| `dispatchedOnly` | 尝试次数等于已发出的请求数。跳过来源且未发送请求时不计次。 |
| `neverOverspend` | 已发请求数不超过预期上限。 |
| `noDispatchAfterRejection` | 安全检查拒绝后不再发出请求。 |
| `onlyFastPrefers` | 只有快速模式使用符合条件的首选来源。 |

编译诊断须为空，核对生成状态数和可达状态数，状态搜索须完成。七个错误实现都应触发对应规则的反例。`configuredLimit` 分别覆盖快速搜索、云端抓取和快速抓取收到 401 后的上限。敏感输入在模型中表示为安全校验已拒绝，URL 解析和 DNS 仍从公开入口验收。

## Zero 功能性证明

调整次数规则时，先对照[意图和规格](../../../../proofs/zero/README.md)与真实配置范围，再运行 `pnpm prove:zero`。核对格式化后的完整规格、正确输出、错误输出、四份证明与四份指令变异的结论。`pnpm check` 对照 TypeScript、Wasm 和独立预期，不调用 Zero 或 Z3。没有运行求解器时，不得写成已证明机器码。
