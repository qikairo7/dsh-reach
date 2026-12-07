# 评审规则

[English](REVIEW.en.md) | 中文

这页写给评审者与提交者：范围怎么定、发现怎么写、这个仓库的地形、44 条规则与按路径挂载、严重度与输出。规则从 `main` 读，一次评审只对一个具体提交负责。

## 怎么读

评审只看 diff 的新侧。上下文用来理解意图，不评没有改动的代码，不评删除代码的对错。每条发现写清三件事：触发条件、实际行为、证据（文件与行、命令输出、注入后的结果）。缺证据的降级或丢弃，不混进结论。

不做对抗性代码审查。要找的是设计问题与能验证的代码问题，不是把每个写法都批一遍。假阳性静默丢弃：无关测试通过不能反驳一条发现，单次失败的尝试也不能证明一条发现。

每个有实质改动的 diff 先过这 13 个问题：

1. 有没有 code judo，用更小的改动把整个问题消掉。
2. 能不能化成更少的概念、分支或 helper 层。
3. 局部架构是变好还是变坏。
4. 是否在缺抽象的地方加了分支。
5. 原本内聚的模块是否更耦合、更多状态、更难扫视。
6. 逻辑是否在对的文件与层。
7. 是否把文件推过健康体积。
8. 重复条件是否说明缺模型或 helper。
9. 实现是直接可读，还是靠特判与偶然控制流。
10. 抽象配得上存在，还是只是包装。
11. 是否引入 cast、可选性、临时对象形状来掩盖真实不变量。
12. 逻辑落在规范层，还是漏过了边界。
13. 编排是否比需要的更串行或更不原子。

结构性问题是结构性问题，不接受「也许改个名」当结论。有更简单的想法就写出来，不满足于把同一个想法擦干净一点。

修法优先这些形状：删掉整层间接而不是打磨它、重排状态模型让条件消失、换归属边界让特性变成既有抽象的自然延伸、把特判收进更少例外的默认流程、抽 helper 或纯函数、拆大文件、把特性逻辑移到专属抽象后面、用类型化模型或显式分发替换条件链、把编排与业务分开、合并重复分支、删掉没让 API 更清楚的包装、复用规范 helper、把类型边界写明、把逻辑移到已经拥有这个概念的层、并行化独立工作、把相关更新重组成更原子的流程。

输出按七个优先级排：

1. 结构性回归。
2. 错失的大幅简化。
3. 面条式分支。
4. 边界与类型契约。
5. 文件体积与拆分。
6. 模块化与抽象。
7. 可读性。

有大的结构问题时，不用低价值的小问题淹没它。

分级四分：critical 与 high 合并阻断，medium 记录，low 可丢弃，纯风格不阻断。

规则表里的级别与它对应：阻断是必须改，记录是建议改；diff 之前就存在的问题归原本就有。

### 评审者

评审者由没写过这段代码的子代理担任，输入三段：diff、改动文件全文、验证产物的路径与结论。规则从主分支读，一次只审一个具体提交，评审结果绑定提交号。发现分三组：必须改、建议改、原本就有，第三组不挡合并。

| 项       | 规定                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------ |
| 输入     | diff、改动文件全文、验证产物的路径与结论                                                                           |
| 读什么   | 本页，从主分支读；上一轮的发现与历史失败                                                                           |
| 做什么   | 对照规则表里触发的条目；作者声称的验证自己跑一遍或核对产物；跨文件的影响追到底；看结构有没有变乱                   |
| 不做什么 | 不找茬，不报风格，不对着代码空想缺陷，不报半成品结论，不派生子代理                                                 |
| 输出     | 按必须改、建议改、原本就有分组，按结构回归、错失的大幅简化、分支与耦合增长、边界与类型契约、文件规模与拆分的顺序排 |

## 地形与规范层

`src/` 顶层是宿主接线与共享层：`index.ts` 注册插件与 provider，`host.ts` 管地址与私网判定，`http.ts` 管出网与响应读取，`deadline.ts` 管时间预算，`errors.ts` 管错误码，`catalog.ts` 与 `settings.ts` 管后端清单与配置，`quality.ts` 与 `providerRunner.ts` 管检索管线，`health.ts` 注册宿主路由，`client/index.ts` 是设置页。

`src/providers/` 是检索管线：每家后端一个文件，`router.ts` 管自动检索与自动抓取，`shared.ts` 放 provider 共用的请求与结果封装。`src/tools/` 是站点工具，X、B 站、小红书各自一套发送、签名与归一。`src/client/` 是设置页的界面与状态。`scripts/` 是确定性门禁与文档生成。`e2e/` 是行为验证：`replay.mjs` 跑录制夹具，`live.mjs` 打真实接口。

### 规范 helper

| helper                   | 位置                      | 负责什么                                                      |
| ------------------------ | ------------------------- | ------------------------------------------------------------- |
| `joinURL`                | `src/http.ts`             | 拼 base URL 与路径，base 不是 http(s) 时直接报错              |
| `readResponseText`       | `src/http.ts`             | 按字节上限读响应体，超限、取消与超时都映射成带码的错误        |
| `requestJSON`            | `src/http.ts`             | 单次出网请求，管超时、重定向与 JSON 解析                      |
| `requestText`            | `src/http.ts`             | `requestJSON` 的文本模式                                      |
| `webError`               | `src/errors.ts`           | 造带 code 的 `WebError`，错误类由宿主注入                     |
| `parseOrder`             | `src/settings.ts`         | 解析后端顺序，丢弃未知 id 并回退默认                          |
| `assertPublicHttpUrl`    | `src/host.ts`             | 解析域名并拒私网，返回可钉住的地址表                          |
| `settingsKeyForProvider` | `src/catalog.ts`          | 由 provider id 取设置键                                       |
| `providerOperation`      | `src/providers/shared.ts` | provider 单次请求的统一封装，超时、错误映射与结果映射走这里   |
| `attemptTimeoutMs`       | `src/deadline.ts`         | 把单次尝试的超时压到剩余 deadline 之内                        |
| `createProviders`        | `src/index.ts`            | 按 catalog 建 provider 实例，并给带 Key 的后端包上多 Key 轮换 |

### 不算发现

- 宿主边界上的 unknown：宿主契约传进来的值在入口收窄，收窄动作本身不算 A09 的类型逃逸。
- vendored 代码：`src/tools/xhs/static/` 与 `src/tools/x/static/` 是平台自带的脚本与静态数据，按上游原样保留，不评风格与抽象。
- 生成的表格：`docs/` 里 `gen:` 标记之间的区段由 `scripts/gen-doc-tables.mjs` 生成，改表格改生成器。

## 质量线与规则表

44 条分四类：A 结构与可维护性取自热核审查技能，B 正确性与异步取自 OpenCodeReview 的 TypeScript 规则，C 安全与边界取自 OpenCodeReview 的跨语言与通用规则，D 是本仓库的事故规则。D 类由 20 条事故合并成 14 条：事故 1 并入 C01 与 C02，事故 5 与 A09 同源另留 D03，事故 13 与 B07 同源另留 D10，事故 15 并入 A03，事故 17 到 20 合并成 D13。

规则按路径挂载，改到哪个路径才展开哪一组，对照表在本节最后。

### A 结构与可维护性（11 条）

| 编号 | 规则                                           | 触发条件                                                                                                                                           | 怎么查或怎么验                                                                                                        | 级别                                |
| ---- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| A01  | 有新层或整类分支时，先找能把它删掉的重排       | 新增一层 helper、模式开关、成组条件，或同一判断在 3 处以上出现                                                                                     | 写出「去掉这层后最少要几个概念」的具体形状；写不出来才放过                                                            | 记录；能删整层时阻断                |
| A02  | 只搬代码不减概念的重构不通过                   | 自称 refactor，diff 以移动、提取、改名为主                                                                                                         | 比较改动前后读者要装的概念数（模块、状态、布尔、参数）；不减就写清差在哪                                              | 记录                                |
| A03  | 文件不许从千行以下被推过千行                   | 改后 1000 行及以上且改前不到 1000 行；或新增文件直接到 1000 行                                                                                     | `git show HEAD:<file>` 取改前行数对比改后；给拆分点，或让作者写结构理由。对应的门禁见「门禁接替」；门禁落地后本条删除 | 阻断                                |
| A04  | 特判不许插进无关流程                           | 新条件落在 `router`、`providerRunner`、`http`、`clean`、`quality` 这类既有通用流程，且只服务一个新特性                                             | 指出该函数原职责与条件该落的层；给落到专属模块后的形状                                                                | 阻断                                |
| A05  | 一次性布尔、可空模式、开关参数不许进既有控制流 | 新增 boolean 参数、可选参数、可空模式，调用点不超过 2 个                                                                                           | 数调用点；能由类型或默认流程替代就要求替代                                                                            | 记录；调用点 1 个且只服务一次时阻断 |
| A06  | 薄包装、恒等抽象、纯转发 helper 不收           | 新函数体只有一次调用、参数原样透传、或原值返回                                                                                                     | 读函数体；给出删掉后的调用形状                                                                                        | 记录                                |
| A07  | 特性逻辑不许漏进共享层                         | 公共模块（`src` 顶层、`providers/shared.ts`、`http.ts`）出现具体 provider 名、站点名或 site 分支                                                   | 对照 `scripts/check-architecture.mjs` 的层规则，指出该逻辑归 `src/providers/` 或 `src/tools/`                         | 阻断                                |
| A08  | 先复用规范 helper，再谈新 helper               | 新函数与 `joinURL`、`readResponseText`、`attemptTimeoutMs`、`webError`、`parseOrder`、`assertPublicHttpUrl`、`settingsKeyForProvider` 之一职责重叠 | grep 既有函数名列出可替代项；确实要新函数就写清差别                                                                   | 阻断                                |
| A09  | cast、可选性、临时对象形状不许掩盖不变量       | 新增 `as`、`as unknown as`、`as any`、`@ts-ignore`、`Promise<unknown>` 返回或可选参数，用来绕过类型                                                | 写出真实不变量该在哪个入口收窄；把返回值改坏跑 tsc，看报不报                                                          | 阻断（掩盖不变量时）                |
| A10  | 独立工作别串行，相关更新别留半截状态           | 连续 await 互不依赖；或多步写状态中间可失败                                                                                                        | 列依赖关系给并行形状；给原子化后的写入顺序                                                                            | 记录                                |
| A11  | 逻辑待在对的层                                 | 只有某 provider 或工具用的逻辑写进共享文件；或 provider 反向 import `src/index.ts`                                                                 | 跑 `check-architecture` 的 B10 看依赖方向，再人工判归属概念在哪个模块                                                 | 阻断                                |

### B 正确性与异步（13 条）

| 编号 | 规则                                        | 触发条件                                                                                                          | 怎么查或怎么验                                                                                                        | 级别                 |
| ---- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------- |
| B01  | 失败不许被吞成成功或空结果                  | 新增 catch 返回 null、空数组、空串；`catch {}`；或用 `?? 默认值` 盖住失败路径                                     | 注入一次失败（改坏上游响应或解析），确认抛 WEB 错误而不是零结果；重抛带 cause                                         | 阻断                 |
| B02  | 每个出网点继承调用方 deadline 与取消        | 新增 fetch、`requestJSON`、`requestText`、pinnedFetch、wreq.fetch 调用；新增 setTimeout 不 clear；重试不查 signal | 看是否 `AbortSignal.any` 或走 `src/http.ts`；跑 `check-routing-tables` 的 C34、C37、D15 与 `check-fetch-safety` 的 B3 | 阻断                 |
| B03  | controller、timer、监听器在所有可达路径释放 | 新增 AbortController、setTimeout、setInterval、addEventListener、流读取                                           | 走成功、抛错、提前返回、取消四条路径；异常路径要有 finally；跑 `check-fetch-safety` 的 B3                             | 阻断                 |
| B04  | fire-and-forget 必须说得出谁观察失败        | `void promise`、空 catch、async 事件回调无 catch、后台刷新无停止开关                                              | 让作者指出错误进哪个 sink；说不出就阻断；设置页后台刷新要有停止点                                                     | 阻断                 |
| B05  | 重试写清次数、退避、预算、取消              | 新增重试循环、retry 参数、429 或 5xx 处理                                                                         | 四项逐条对；确认读了 Retry-After（`check-fetch-safety` 的 A9 已覆盖）                                                 | 阻断                 |
| B06  | async 路径不做同步 IO 与长 CPU              | async 函数里 readFileSync、execSync、大 JSON.parse、长循环                                                        | 换异步等价物，或移到启动期加载；请求与抓取路径上一律阻断                                                              | 记录；请求路径上阻断 |
| B07  | 外部输入必须有大小与数量上限                | 新增读响应体、`JSON.parse` 未走 `readResponseText`、数组或分页无上限                                              | 低于、介于、超过三档各跑一次；对照 `MAX_RESPONSE_BODY_BYTES` 与 provider 本地的 5 MB                                  | 阻断                 |
| B08  | 边界入口先收窄再进业务                      | `JSON.parse` 结果直接 `as T`；`response.data.x` 直接用；可选字段解构后直接用；上游返回 204 或空体                 | 构造畸形响应（空体、错类型、超长），确认报 `WEB_INVALID_RESPONSE`；对照 `check-provider-contract` 的 A4、C2、C5       | 阻断                 |
| B09  | 嵌套三元与长条件链改查表或分发              | 三元套三元；4 个以上分支的 if/else 决定同一枚举                                                                   | 给查表、switch 或显式分发形状                                                                                         | 记录                 |
| B10  | 对外键名与消息措辞要对                      | 新增或改名 settings key、provider id、catalog 字段、错误码；日志或错误消息拼写错                                  | 与同族命名对照；跑 `pnpm docs:gen` 与 `check-error-vocabulary` 的 A11、A12                                            | 记录                 |
| B11  | 关键路径要有 e2e 覆盖                       | 新增回退分支、失败分类、取消路径、provider 解析分支，e2e 无对应用例                                               | 对照 `e2e/lib/cases.mjs`；补回放用例，不写单测；跑 `pnpm e2e`                                                         | 记录                 |
| B12  | 配置、URL、限额不许散成字面量               | diff 出现完整 URL、域名、限额、超时、并发数或密钥字面量（界面文案与 e2e 夹具不算）                                | URL 与限额进 `src/catalog.ts` 或设置项；密钥走凭据引用；对照 `check-architecture` 的 C65、C66                         | 记录；密钥阻断       |
| B13  | 共享可变状态要能说出并发边界                | 新增模块级 Map 或 let、跨 await 读写的共享状态、先查后写                                                          | 指出写者与读者；给串行队列或原子替换；对照 `keyring` 的 restingUntil 与 `quotaStore` 的 readings                      | 记录                 |

### C 安全与边界（6 条）

| 编号 | 规则                                        | 触发条件                                                                                                               | 怎么查或怎么验                                                                                                                                             | 级别 |
| ---- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| C01  | 新出网口要登记并过公网检查                  | 新增或改动 `requestJSON`、`requestText`、fetch、wreq.fetch、pinnedFetch 的调用点                                       | 加进 `check-architecture` 的 A10、C68 与 `B10_OUTBOUND` 白名单；公网检查走 `assertPublicHttpUrl`；跑 `check-fetch-safety` 的 B1 到 B7                      | 阻断 |
| C02  | 上游给的地址要重新过公网检查                | 从响应里取 URL 再请求：重定向、字幕、logo、下一次请求                                                                  | 逐跳校验；私网命中报 `WEB_PRIVATE_URL` 且不再回退；跑 `check-fetch-safety` 的 C15 到 C22                                                                   | 阻断 |
| C03  | 凭据不进源码、日志、错误、URL 与缓存键      | Key 或 Cookie 字面量；console 打印配置或请求头；错误消息拼 header；URL 带 key；缓存键含凭据                            | 跑 `check-credential-leaks` 的 L1 到 L4；夹具只用占位符；缓存键形状由 `check-cache-keys` 的 C6、C7 管                                                      | 阻断 |
| C04  | 外部数据不许进执行或 HTML 上下文            | 新增 eval、new Function、字符串 setTimeout、document.write、原型赋值、innerHTML，或 dangerouslySetInnerHTML 接外部数据 | 沙箱隔离由 `check-architecture` 的 C69 钉；设置页唯一一处 dangerouslySetInnerHTML 接模块内 LOGOS 常量，`Object.prototype.hasOwnProperty.call` 不算污染原型 | 阻断 |
| C05  | 权限与注册面不许扩大                        | 新增宿主路由、工具注册、provider id；或改 `src/health.ts` 的同源校验                                                   | 跑 `check-provider-contract` 的 C38 到 C40 与 `check-fetch-safety` 的 C12；新路由要同源校验                                                                | 阻断 |
| C06  | CI 工作流要有超时、最小权限、pin 与注入防护 | 新增或修改 `.github/workflows/` 下的工作流                                                                             | 逐 job 看 timeout-minutes 与 permissions；uses 是否 pin 到提交号；`${{ github.event.* }}` 是否直接进 run                                                   | 阻断 |

### D 本仓库事故规则（14 条）

| 编号 | 规则                                                                            | 触发条件                                                                                                | 怎么查或怎么验                                                                                                                                                                                                               | 级别 |
| ---- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| D01  | 设置字段、校验、planField 改动要过三道                                          | 改 `SETTINGS_SPEC`、`SETTINGS_UI`、`planField`、`resolveSetting`，或新增 number 字段                    | 跑 `check-settings-spec` 与 `check-ui-contract`；number 字段补整数与小数用例；真机点一次保存。界面放行 2.5 并提交时宿主回 `settings/rejected`，配置不落盘                                                                    | 阻断 |
| D02  | 客户端闭包不许藏可变状态；组件的状态与 effect 归组件实例所有，effect 要返回清理 | `src/client/index.ts` 的组件或 `createDraft` 闭包新增 let、Map、模块级变量；或新增没有返回清理的 effect | 用 `scripts/helpers/client-fixture.mjs` 的 `openSettingsPage()` 返回的 `remount()` 重挂一次，比对横幅、草稿、密钥状态是否残留；保存被拒后重挂，横幅仍在即失败                                                                | 阻断 |
| D03  | provider 返回不许用 `Promise<unknown>` 糊过去                                   | provider 方法返回 `Promise<unknown>`，或写 `as unknown as` 双重断言                                     | 把返回值改坏跑 `pnpm check:types`，看 tsc 报不报；不报说明类型边界已失效。对应的门禁见「门禁接替」；门禁落地后本条删除                                                                                                       | 阻断 |
| D04  | 扫源码的门禁要喂对抗语料                                                        | 新增或修改用正则扫 .ts 或 .mjs 源码的门禁                                                               | 喂模板字符串、正则字面量、`=>` 后接正则、跨行拼接；跑 `check-syntax` 与该门禁                                                                                                                                                | 阻断 |
| D05  | 回放不许碰真实网络                                                              | 改 `e2e/lib/recorder.mjs`、`run.mjs`、`cases.mjs` 或 `e2e/fixtures/**`                                  | 断言真实 fetch 零调用；漏命中必须失败；`--loose` 落回真实网络，用之前要说明；跑 `pnpm e2e`。对应的门禁见「门禁接替」；门禁落地后本条删除                                                                                     | 阻断 |
| D06  | 不变量编号全仓唯一                                                              | 新增 check 脚本用例表项或不变量                                                                         | 全仓扫两种注册写法（`invariant('ID'` 与 `['ID', fn]`），重号即失败。对应的门禁见「门禁接替」；门禁落地后本条删除                                                                                                             | 阻断 |
| D07  | 站点 profile、UA、档位、发送层要联调                                            | 动 X、B 站、小红书的 profile、UA、档位、发送层                                                          | 跑 `check-provider-contract` 的 E1 到 E4 与 D22；UA 与档位对齐；真实凭据跑一次 `pnpm e2e:live`                                                                                                                               | 阻断 |
| D08  | 出网与超时不许开平行管道                                                        | 新增自建发送层（node:http 直连、自管 AbortController），或新增一套超时分类                              | 走 `src/http.ts` 或共享层；确需自带时错误报文逐字段对拍（code、message、status、cause）                                                                                                                                      | 阻断 |
| D09  | keyring 冷却、轮换、环解析改动跑三种环                                          | 改 `src/keyring.ts` 或 `src/credentials.ts`                                                             | 跑 `check-keyref-ring` 的 C9 到 C11 与 D6 到 D11；单 Key、多 Key、10 上限三种环各跑一次                                                                                                                                      | 阻断 |
| D10  | 阈值改动跑三档                                                                  | 改 `src/http.ts` 或 anysearch 的大小上限、截断阈值、`minDirectHtmlChars`、SPA 判定                      | 低于、介于、超过三档各跑一次；跑 `check-fetch-safety` 的 D20、D21                                                                                                                                                            | 阻断 |
| D11  | 只写可擦除语法，import 带 .ts，只用公开 AST                                     | 新增 .ts 文件，或用到 TypeScript 包接口                                                                 | tsconfig 的 `erasableSyntaxOnly` 与 `allowImportingTsExtensions` 必须过；只用 node_modules 里 `typescript/unstable/ast` 的声明；不调 tsc 或 createProgram                                                                    | 阻断 |
| D12  | 门禁脚本先共用基建，再进观察模式                                                | 新增 `scripts/check-*.mjs`                                                                              | 公共层之外不许本地定义断言、桩、注册器；`check-cache-keys`、`check-keyref-ring`、`check-routing-tables` 各有一份 `ok`、`equal`、`Skipped`。对应的门禁见「门禁接替」；门禁落地后本条删除                                      | 阻断 |
| D13  | 兼容性四问                                                                      | 改设置规格、缓存键形状、录制响应形状、后端 id                                                           | 旧配置还能安全加载吗；旧缓存会失效吗（缓存是进程内 Map，重启即清，风险只在热重载）；旧夹具还能重放吗（跑 `pnpm e2e`）；旧 id 的开关还在吗（全仓 grep 旧 id）                                                                 | 阻断 |
| D14  | 新增 export 要有使用者                                                          | src 新增 export                                                                                         | 在 src、e2e、scripts 里找引用；只给门禁用的进允许清单；`ANYSEARCH_DEFAULT_BASE_URL`、`COOKIE_DOMAIN`、`EXA_DEFAULT_BASE_URL`、`KEENABLE_DEFAULT_BASE_URL` 四个常量全仓无人引用。对应的门禁见「门禁接替」；门禁落地后本条删除 | 记录 |

### 门禁接替

这六条与确定性门禁重复：门禁落地后删掉规则表里对应的行，规则表从 44 条降到 38 条。

| 规则 | 门禁              | 门禁管什么                                               |
| ---- | ----------------- | -------------------------------------------------------- |
| A03  | 千行棘轮          | 越线文件按当前行数冻结，其他文件不许越过 1000 行         |
| D03  | provider 类型出口 | provider 方法不许返回 `Promise<unknown>`                 |
| D05  | 回放零出网        | 回放期真实网络零调用，未命中夹具即失败                   |
| D06  | 编号唯一          | 两种注册写法的用例编号全仓唯一                           |
| D12  | 门禁断言重复      | 公共层之外不许本地定义断言、桩、注册器                   |
| D14  | 孤儿导出          | src 的导出在 src 与 e2e 有使用者，只给门禁用的进允许清单 |

### 按路径挂载

| 路径模式                                                                                                 | 该挂的规则                                                          |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `src/providers/**`                                                                                       | A04 A07 A08 A11 B01 B02 B05 B07 B08 B12 C01 C02 D03 D07 D10         |
| `src/tools/**`（x、bili、xhs）                                                                           | A07 A11 B01 B03 B07 C01 C02 C03 C04 D07 D08 D09                     |
| `src/http.ts`、`src/pinnedFetch.ts`、`src/host.ts`、`src/deadline.ts`                                    | B02 B03 B05 B06 B07 B08 C01 C02 D08 D10                             |
| `src/client/**`                                                                                          | A03 A05 A09 B04 B09 C04 D01 D02                                     |
| `src/settings.ts`、`src/catalog.ts`、`src/roles.ts`                                                      | A08 B10 B12 C05 D01 D13 D14                                         |
| `src/keyring.ts`、`src/credentials.ts`                                                                   | B05 B13 C03 D09 D13                                                 |
| `src/quality.ts`、`src/providerRunner.ts`、`src/providers/router.ts`、`src/health.ts`、`src/realtime.ts` | A01 A02 A04 A10 A11 B01 B04 B05 B13 C05                             |
| `scripts/check-*.mjs`、`scripts/helpers/**`                                                              | D04 D06 D12                                                         |
| `e2e/**`（lib、fixtures）                                                                                | B11 D05 D13                                                         |
| `.github/workflows/**`                                                                                   | C06                                                                 |
| `docs/**`、`README.md`、`AGENTS.md`、`CONTRIBUTING.md`                                                   | 只按「怎么读」评；文档本身受文档门禁管束                            |
| `config/cordis.patch.yml`                                                                                | C05（provider id 冲突由 `check-host-constraints` 的 C78 到 C80 钉） |
| `src/**`                                                                                                 | A06 A09 A10 D11                                                     |
| `config/**`                                                                                              | D11                                                                 |
| `scripts/**`                                                                                             | A03 A06 D12                                                         |

仓库根文件（`package.json`、`pnpm-lock.yaml`、`.i18n/` 等）不归组，改到时按「怎么读」逐条判断。

## 严重度与输出

必须改对应正确性、安全与结构回归。建议改对应可读性与小范围简化，记进结论，不挡合并。纯风格不收。

每条发现写清文件与行号、类别、严重度、证据、建议动作。有大的结构问题时先写它，再写边界与类型契约，最后写可读性；不用小问题淹没大问题。

输出分三组：必须改、建议改、原本就有。原本就有的问题不挡合并。
