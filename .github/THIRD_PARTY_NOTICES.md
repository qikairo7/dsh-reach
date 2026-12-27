# Third-party notices

The original code in DSH-Reach is licensed under [MITNC-1.0](../LICENSE) (MIT + NO CLAUDE). The ported code and external packages listed below retain their own licenses. Source paths refer to the DSH-Reach repository.

## Ported source

### @keenable/dsh-keenable 0.1.2

`src/providers/keenable.ts` is ported from [@keenable/dsh-keenable](https://github.com/keenableai/dsh-keenable) [version 0.1.2](https://www.npmjs.com/package/@keenable/dsh-keenable/v/0.1.2).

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

`src/providers/anysearchClient.ts` is ported from [@anysearch/anysearch-dsh](https://github.com/anysearch-team/anysearch-dsh) [version 0.1.8](https://www.npmjs.com/package/@anysearch/anysearch-dsh/v/0.1.8). The client labels upstream error details as untrusted data. DSH-Reach marks search and fetch results as untrusted in `src/clean.ts`.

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

The Node.js build imports these packages at runtime. The package manager installs them separately.

- [`@deepseek-ai/schemastery`](https://www.npmjs.com/package/@deepseek-ai/schemastery) (MIT) defines and validates plugin settings.
- [`entities`](https://www.npmjs.com/package/entities) (BSD-2-Clause) decodes HTML character references and escapes text in reconstructed tables.

## Peer dependencies

These packages are provided by the DSH host and are not bundled with this plugin.

- [`@deepseek-ai/cordis`](https://www.npmjs.com/package/@deepseek-ai/cordis) (MIT) provides the plugin context.
- [`@deepseek-ai/dsh-credentials`](https://www.npmjs.com/package/@deepseek-ai/dsh-credentials) (MIT) resolves credential references.
- [`@deepseek-ai/dsh-tool-web`](https://www.npmjs.com/package/@deepseek-ai/dsh-tool-web) (MIT) exposes the search and fetch tools.
- [`@deepseek-ai/dsh-tools`](https://www.npmjs.com/package/@deepseek-ai/dsh-tools) (MIT) provides the tool registry.
- [`@deepseek-ai/dsh-web`](https://www.npmjs.com/package/@deepseek-ai/dsh-web) (MIT) defines the web provider interfaces and errors.

## Host UI modules

The settings page loads [`react`](https://github.com/facebook/react/blob/main/LICENSE) (MIT) and [`@deepseek-ai/dsh-client-ui-primitives`](https://www.npmjs.com/package/@deepseek-ai/dsh-client-ui-primitives) (MIT) through the DSH Web module loader. The host supplies both modules.

## Development dependencies

The repository lists development tools and local copies of peer dependencies in `devDependencies` in [`package.json`](../package.json). The development tools are not bundled with the plugin.
