# Provider reference schema

Each provider reference is an external-source index. Runtime behavior and tests remain authoritative. The machine-checked schema lives in `e2e/oracles/provider-references.test.ts`.

Required provider references:

- anysearch
- keenable
- tavily
- firecrawl
- tinyfish
- Crawl4AI
- zhihu
- exa

Each file records these groups:

- `id`
- `name`
- `catalog_ids`
- official source links
- `capabilities`
- `integration`
- `quota`
- `routing`
- `safety`
- `boundaries`
- `validation`
- `verification` with the test command and the files that check the integration

`routing.access.credential` is `optional` or `required`. `routing.access.route` describes how the adapter chooses an endpoint.

All eight providers set `routing.access.automatic_paid_calls` and `routing.access.automatic_paid_calls_require_key` to `true`. When you configure a key, automatic mode can use the account balance or plan. Without a key, automatic mode must not create a paid path. It can only use a public endpoint or skip the provider. These flags record permission, not a claim that every call is charged.

`quota.enforcement` records how the adapter handles quota. With `upstream-response`, the provider enforces limits when it receives the request. With `response-observation`, the adapter also records usage or balance data from responses. Neither value guarantees a remaining allowance.

`routing.fallback_class` describes the route catalog position. Paid-call permission is governed by `routing.access.automatic_paid_calls` and `routing.access.automatic_paid_calls_require_key`.
