# Third-party notices

DSH-Reach is licensed under [MIT](../LICENSE). This file lists third-party code and data that the repository contains or depends on. Each item remains under its own license; nothing here changes those terms.

## Ported source

### @keenable/dsh-keenable 0.1.2

`src/providers/keenable.ts` is ported from [@keenable/dsh-keenable](https://github.com/keenableai/dsh-keenable) version 0.1.2.

### catbus（MIT，小红书签名脚本）

`src/tools/xhs/` 从 [catbus](https://github.com/cv-cat/catbus) `src/platforms/xhs/web` 移植。移植基线 commit `3577fae19dc9f52c484c4c16a562006a7d761001`（catbus 0.3.0）。TypeScript 部分逐文件裁剪如下（来源 → 本仓库文件 → 裁剪）：

| catbus 来源 | 本仓库文件 | 裁剪 |
|---|---|---|
| `src/platforms/xhs/web/js.ts` 的 `load()` | `src/tools/xhs/vm.ts` | 只保留 CommonJS 载入器；`node:child_process`、`fetch`、确定性模式和子进程路径不移植，改为单隔离上下文、`require` 只放行同目录脚本 |
| `src/platforms/xhs/web/state.ts` | `src/tools/xhs/state.ts` | 只保留签名状态用的 cookie、seq、loadts 与 MNS 档位常量；翻页、b1 画像、风控全表与 DS 程序不移植 |
| `src/platforms/xhs/web/js.ts` 的 `signFull` | `src/tools/xhs/sign.ts` | `signFull` 与 `generateB1` 的薄封装 |

平台签名脚本原样复制、一个字节不改（`src/tools/xhs/static/xhs_core/js/` 下）：

| 文件 | 字节 | sha256 |
|---|---:|---|
| `sign.js` | 9947 | `0fc32f689ab95261eaae7ff0ba15f02c1877488f3ee007dfdb00bc7ef59dbe11` |
| `mns.js` | 12974 | `81fa29bf3577f2c24aa2e39550fc7e0d9593220597591cb9108810bd2838eeed` |
| `b1.js` | 8219 | `944c17f17b41f00244a0252a61e272b0058ee5631e65ea8d7eedddcefce0216b` |
| `xs_common.js` | 3239 | `752e0da8f476465f6e0365c6a3c835a4149584f36fc3a7788e5d759b1f60af4c` |
| `mns_keystreams.json` | 2753 | `b3b5d635c03429990cb4ebbe9a1515253c255261939c476c87f1e3d2455aace4` |
| `mns_0101_keystream.json` | 306 | `b43be6754aceecca4c48e0797524dfa3b8bd97031fb039ad57bcb52da57e001e` |

脚本是小红书平台的产物，catbus 的 MIT 许可不覆盖它们。本仓库只在 `node:vm` 的隔离上下文里执行、不修改、不再分发其衍生品。这条许可灰区由维护者在 #248 拍板接受。

搜索这条只读路径从同一批 catbus 文件移植，逐文件裁剪如下（来源 → 本仓库文件 → 裁剪）：

| catbus 来源 | 本仓库文件 | 裁剪 |
|---|---|---|
| `src/platforms/xhs/web/api.ts` 的 `searchNotes()`、`searchId()` | `src/tools/xhs/api.ts` | 只保留搜索参数表与请求体拼装；详情、评论、用户、直播、私信与写操作不移植 |
| `src/platforms/xhs/web/normalize.ts` 的 `noteUrl()`、`card()` | `src/tools/xhs/normalize.ts` | 只保留搜索结果卡片的字段映射到 seam sources；其余 item、comment、live、profile 归一化不移植 |
| `src/platforms/xhs/web/client.ts` 的 `pcSignedHeaders()`、`businessOrder()` 与 `src/platforms/xhs/web/profile.ts` 的 `orderedHeaders()`、`PC_ORDER` | `src/tools/xhs/http.ts` | 保留 POST、签名头序与 cookie 头；cookie 罐、cookie 续期、`x-rap-param`、登录链与子进程路径不移植 |
| `src/platforms/xhs/web/client.ts` 的 `checkStatus()`、`check()`、`riskOf()` | `src/tools/xhs/errors.ts` | 保留 461/471/406/429 与业务码表、“上游已变”提示；`RISK_WORDS` 措辞表未移植，登录态刷新与重试不移植 |
| `src/platforms/xhs/index.ts` | `src/providers/xhs.ts`（入口） | 只保留笔记搜索一条只读路径，不注册独立工具 |

MIT License

Copyright (c) 2026 Keenable

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### @anysearch/anysearch-dsh 0.1.8

`src/providers/anysearchClient.ts` is ported from [@anysearch/anysearch-dsh](https://github.com/anysearch-team/anysearch-dsh) version 0.1.8. The untrusted-content notice from that package is inlined in the same module.

MIT License

Copyright (c) 2026 AnySearch Team

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### DDDMUC/dsh-free-search

The Bing SERP parsing in `src/providers/bing.ts` — the `b_algo` block mapping, the `bing.com/ck/a` `u`-parameter unwrap, the one-request-no-retry rule, and the token-overlap relevance gate for unrelated cache pages — is adapted from [DDDMUC/dsh-free-search](https://github.com/DDDMUC/dsh-free-search). This repository keeps the corresponding code in `src/providers/bing.ts` and `src/providers/shared.ts`.

MIT License

Copyright (c) 2026 DDDMUC

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### catbus（MIT）

`src/tools/x/` 从 [catbus](https://github.com/cv-cat/catbus) `src/platforms/x` 与部分 `src/core` 移植。移植基线 commit `163424c67471d323ac3b1cb68e2b35a3427398ce`（catbus 0.2.1）。只移植 MIT TypeScript 实现，逐文件裁剪如下（来源 → 本仓库文件 → 裁剪）：

| catbus 来源 | 本仓库文件 | 裁剪 |
|---|---|---|
| `src/platforms/x/web/profile.ts` | `src/tools/x/profile.ts` | 保留常量与 GraphQL 头；FORM/UPLOAD 头不移植 |
| `src/platforms/x/web/graphql.ts` | `src/tools/x/graphql.ts` | 注册表裁剪到 SearchTimeline；GET queryParams 不移植 |
| `src/platforms/x/web/transaction.ts` | `src/tools/x/transaction.ts` | 全量移植 |
| `src/platforms/x/web/client.ts` | `src/tools/x/client.ts` | 保留 cookie 会话与 graphqlPostQuery；GET/mutation/REST/媒体不移植 |
| `src/platforms/x/web/normalize.ts` | `src/tools/x/normalize.ts` | 保留 item、tweetResults、cursorOf；comment/user/chat 不移植 |
| `src/platforms/x/web/api.ts`、`commands.ts` | `src/tools/x/search.ts` | 只保留 searchWork 与 itemSearch；其余命令不移植 |
| `src/core/cookies.ts`、`http.ts` | `src/tools/x/http.ts` | 保留 cookie 罐与 JSON POST；form/multipart/跳转跟随不移植 |
| `src/core/py.ts` | `src/tools/x/py.ts` | 只保留 quote 与 compactJson |
| `src/core/errors.ts` | `src/tools/x/errors.ts` | 保留 X 错误词表与“上游已变”提示 |
| `src/platforms/x/index.ts` | `src/providers/x.ts`（入口）与 `src/tools/x/` 各模块 | 只保留推文搜索一条只读路径，不注册独立工具 |
| `static/x/graphql.json` | `src/tools/x/static/graphql.json` | 裁剪到 SearchTimeline 操作，featureDefaults 全量保留 |
| `static/x/transaction_l1.json` | `src/tools/x/static/transaction_l1.json` | 原样分发 |

未移植的 core 模块：auth-store、login、files、fsutil、export、log、registry、toolkit、schemas、options、vocab 等；不引入 `zod`，仅新增运行时依赖 `wreq-js`。

### catbus（MIT，B 站读路径）

`src/tools/bili/` 与 `src/providers/bilibili.ts` 从 [catbus](https://github.com/cv-cat/catbus) `src/platforms/bilibili` 移植。移植基线 commit `3577fae19dc9f52c484c4c16a562006a7d761001`（catbus 0.3.0）。只移植 MIT TypeScript 实现，逐文件裁剪如下（来源 → 本仓库文件 → 裁剪）：

| catbus 来源 | 本仓库文件 | 裁剪 |
|---|---|---|
| `src/platforms/bilibili/web/sign.ts` | `src/tools/bili/wbi.ts` | 只保留 WBI 四件套与它依赖的 quote/quote_plus/md5Hex；bili_ticket、av/bv、murmur3、dm_img、设备值与续期登录不移植 |
| `src/platforms/bilibili/web/profile.ts` | `src/tools/bili/profile.ts` | GET 的 13 个请求头与 catbus 第 94 到 121 行逐项同序同值；`DOC`、`POST`、`FORM` 三类头、cookie 顺序与其余 origin 不移植 |
| `src/platforms/bilibili/web/api.ts` | `src/tools/bili/api.ts` | 只保留 nav 与 searchType；详情、字幕、播放地址与写操作不移植 |
| `src/platforms/bilibili/web/normalize.ts` | `src/tools/bili/normalize.ts` | 只保留 searchVideo 的字段映射到 seam sources；其余 item/comment/live 归一化不移植 |
| `src/platforms/bilibili/web/client.ts`、`src/core/cookies.ts` | `src/tools/bili/http.ts` | 保留 GET、cookie 罐与业务码映射；风控重试、cookie 续期、指纹上报与写操作不移植 |
| `src/platforms/bilibili/web/client.ts` 的 `check()` | `src/tools/bili/errors.ts` | 保留业务码词表与“上游已变”提示 |
| `src/platforms/bilibili/index.ts` | `src/providers/bilibili.ts`（入口）与 `src/tools/bili/` 各模块 | 只保留视频搜索一条只读路径，不注册独立工具 |

未移植：详情、字幕、弹幕、登录、极验、上传与账号续期；不引入 `zod`、opencv 或 `node:vm`。

MIT License

Copyright (c) 2026 cv-cat

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

上游溯源：catbus 的 X 模块包装 [cv-cat/XApis](https://github.com/cv-cat/XApis)（Python），catbus 锁定其 commit `3fe6ea7d9700a415c14919e267d5826fc9be3e34`。XApis 无许可证；本仓库未复制其任何 Python 源码，仅在此记录来源。

## Runtime npm dependencies

| Package | License | Role |
|---|---|---|
| [`@deepseek-ai/schemastery`](https://github.com/deepseek-ai/deepseek-harness/tree/master/vendor/schemastery) | MIT | Configuration schema validation |
| [`wreq-js`](https://github.com/sqdshguy/wreq-js) | MIT | X 搜索的浏览器 TLS 指纹 HTTP 客户端 |

## Peer dependencies

These packages are provided by the DSH host and are not bundled with this plugin.

| Package | License | Role |
|---|---|---|
| [`@deepseek-ai/cordis`](https://github.com/cordiverse/cordis) | MIT | Plugin runtime |
| `@deepseek-ai/dsh-credentials` | MIT | Credential lookup |
| `@deepseek-ai/dsh-tool-web` | MIT | Web search and web fetch tools |
| `@deepseek-ai/dsh-tools` | MIT | Tool registry |
| `@deepseek-ai/dsh-web` | MIT | Web provider contract |

## Development dependencies

Development-only packages are declared in `package.json` and pinned in `pnpm-lock.yaml`. They are not distributed with the plugin. The full transitive closure and each package's license are recorded in the lockfile; inspect them with `pnpm licenses list`.
