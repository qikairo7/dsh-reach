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

`routing.access` distinguishes an unused, optional, or required credential from the provider's public or account route. `routing.automatic_paid_calls` states the project boundary and must remain `false` unless the product decision changes.

`quota.enforcement` records whether the adapter performs a local preflight, observes the provider response, or relies on an upstream response. It does not turn a provider page's allowance into a local guarantee.

`routing.fallback_class` describes the route catalog position. It does not mean that the adapter silently spends paid credits.
