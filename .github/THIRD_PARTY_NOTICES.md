# Third-party notices

DSH-Reach is licensed under [MITNC-1.0](../LICENSE) (MIT + NO CLAUDE). This file lists third-party code and dependencies retained by the repository. Each item remains under its own license.

## Ported source

### @keenable/dsh-keenable 0.1.2

`src/providers/keenable.ts` is ported from [@keenable/dsh-keenable](https://github.com/keenableai/dsh-keenable) version 0.1.2.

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

## Runtime npm dependencies

| Package | License | Role |
| --- | --- | --- |
| [`@deepseek-ai/schemastery`](https://github.com/deepseek-ai/deepseek-harness/tree/master/vendor/schemastery) | MIT | Configuration schema validation |
| [`entities`](https://github.com/fb55/entities) | [BSD-2-Clause](https://github.com/fb55/entities/blob/v9.0.0/LICENSE) | Decode HTML character references in page text and links |

## Peer dependencies

These packages are provided by the DSH host and are not bundled with this plugin.

| Package | License | Role |
| --- | --- | --- |
| [`@deepseek-ai/cordis`](https://github.com/cordiverse/cordis) | MIT | Plugin runtime |
| `@deepseek-ai/dsh-credentials` | MIT | Credential lookup |
| `@deepseek-ai/dsh-tool-web` | MIT | Web search and web fetch tools |
| `@deepseek-ai/dsh-tools` | MIT | Tool registry |
| `@deepseek-ai/dsh-web` | MIT | Web provider contract |

## Development dependencies

Development-only packages are declared in `package.json` and pinned in `pnpm-lock.yaml`. They are not distributed with the plugin.
