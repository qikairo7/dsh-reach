# 请求次数的机器码验证

## 意图和规格

用户把快速搜索回退次数设为零时，只允许第一次尝试。正值最多再试一次。抓取先判断有没有可用来源，再按模式确定初始上限。服务认证失败后的换源、私网检查、真实出网次数和并发时序另有测试。

| 意图     | 输入                                                               | 期望输出 `attempts`                                                               | 规格                                 |
| -------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------ |
| 快速搜索 | 无符号整数 `fallbacks`                                             | 零返回 1，其余返回 2                                                              | [fast-search](fast-search/spec.json) |
| 云端抓取 | `available` 为 0 或 1，`mode` 为 0、1 或 2，`sources` 为无符号整数 | 不可用返回 0。可用时，快速返回 1，自动返回 2，质量返回来源数并将结果限制到 1 至 3 | [cloud-fetch](cloud-fetch/spec.json) |

所有参数和结果均为 32 位无符号整数。云端参数按表中顺序传入。桌面抓取设置 `fast` 对应 0，`clean` 对应 2。1 表示路由内部的自动模式。来源数是解析后的配置长度。目录中有十个标识，其中七家服务支持云端抓取。

## 运行

项目使用 [Zero 0.14.4](https://github.com/vercel-labs/zerolang/releases/tag/v0.14.4) 的[实验性功能证明](https://github.com/vercel-labs/zerolang/blob/v0.14.4/docs/experimental/prove.md) 和 [Z3 5.5.0](https://github.com/Z3Prover/z3/releases/tag/z3-5.5.0)。将对应平台的 `zero` 和 `z3` 放入 `PATH`，也可通过 `ZERO_BIN` 指定 Zero 可执行文件。安装项目开发依赖后从仓库根目录运行。

```sh
pnpm prove:zero
```

GitHub Actions 的 `07. Zero Proof` 在 `pull_request` 和手动 `workflow_dispatch` 时自动运行同一命令。工作流固定下载 Zero 0.14.4 的 `zero-linux-x64` 和 Z3 5.5.0 的 manylinux wheel，用硬编码的官方 SHA256 经 `sha256sum -c -` 校验，确认 `z3 --version` 为 5.5.0 后执行 `pnpm prove:zero`。

1. [离线检查](../../e2e/contracts/check-zero.ts) 执行 [TypeScript 策略](../../src/attemptPolicy.ts) 和 Wasm 的 `limit` 导出。逐项对照[独立预期表](../../e2e/oracles/zero-cases.ts)，覆盖回退值 0 到 5、两种可用状态、三个内部模式和来源数 0 到 10。该步骤也随 `pnpm check` 运行。
2. [证明脚本](../../e2e/oracles/prove-zero.ts) 用 `spec-fmt` 对照审阅过的完整参数、前置条件和返回规则，再用 `spec-check` 核对规格格式，使用 `spec-eval` 接受 72 组正确输出，并要求 360 组错误输出都违反后置条件。这样能发现只写了恒真条件的规格。
3. 对每个策略的 `linux-x86_64.hex` 和 `wasm32.hex` 运行 `zero --experimental=prove prove`。要求 Z3 确认前置条件可满足，所有功能性反例查询均不可满足，回执为 `PROVED`。对每个目标另外改变一条指令，要求得到 `REFUTED`。工具缺失、求解未完成或回执异常都会使命令失败。

这里验证的是四段独立编写的指令。x86-64 使用 Linux System V 参数顺序，Wasm 使用导出函数。Zero 对这些字节做符号验证，Node 只执行 Wasm。插件仍运行构建后的 JavaScript。这个结果不证明 TypeScript 编译器、JIT、整个路由流程或任何第三方服务的行为。运行时不依赖 Zero 或 Z3。
