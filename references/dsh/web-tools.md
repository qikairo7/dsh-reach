# DSH Web tools

The model-visible contract remains `web_search` and `web_fetch`. Provider selection stays behind `ctx.web`.

- `web_search` accepts `queries`.
- `web_fetch` accepts one HTTP(S) `url`.
- DSH-Reach must not add provider-specific model tools to the core path.
- Cloud fallback must stop for private addresses, login walls, challenge pages, explicit refusal, or URL mismatch.

Source: https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/web/tool-web
