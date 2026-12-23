# DSH Web tools

The model-visible contract remains `web_search` and `web_fetch`. Provider selection stays behind `ctx.web`.

- `web_search` accepts `queries`.
- `web_fetch` accepts one HTTP(S) `url`.
- DSH-Reach must not add provider-specific model tools to the core path.
- An enabled service that supports the operation and has configured credentials calls its official account endpoint directly, with no free-eligibility, wallet, or usage preflight. Its plan may charge for the request. Anonymous access is available on supported services when no key is configured.
- Fetch tries direct HTTP first when enabled. If direct access fails under the fallback rules or returns empty text, cloud fallback uses enabled fetch services in configured order. Cloud fetch has no separate master switch, and an old `cloudFetchEnabled: false` value is ignored.
- If a successful direct response identifies a raster image such as PNG or JPEG, `web_fetch` returns `WEB_UNSUPPORTED_CONTENT_TYPE` and stops. PDFs and pages that need JavaScript can still use fallback. With direct HTTP disabled, enabled fetch services handle the URL without a separate type probe.
- URLs with a query or fragment, including an empty delimiter, are restricted to direct HTTP. Private or reserved addresses, credentials, signatures, restricted paths, login walls, challenges, and HTTP 401/403 from the target site stop cloud fallback.
- Check the returned source URL before citing a page. AnySearch rejects an echoed URL that differs from the request. Exa may report a different public page. The plugin checks the returned URL against the same cloud safety rules.
- Fast fetch normally tries one cloud service. If TinyFish or Crawl4AI rejects the configured account credentials with HTTP 401, fast fetch can try one more service. HTTP 402 and 429 stop fast fetch.
- A script prompt alone does not count as page content. Preserve the source URL and report truncation when the returned text reaches the configured limit.

Source: https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/web/tool-web
