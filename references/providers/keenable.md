---
id: 'keenable'
name: 'Keenable'
status: evaluating
catalog_ids: [keenable]
integration:
  search_role: 'search with site and date constraints'
  fetch_role: 'ordinary URL extraction and Markdown cleaning'
  applied_operators: ['site', 'date']
  api_version: 'v1'
  credential_header: 'X-API-Key (keyed); X-Keenable-Title (all search and fetch requests)'
  source_url: 'Search returns result url; Fetch returns the final URL after redirects, while the adapter currently returns the requested URL'
  request_paths: ['/v1/search', '/v1/search/public', '/v1/fetch', '/v1/fetch/public']
official_docs: 'https://docs.keenable.ai/'
official_auth_docs: 'https://docs.keenable.ai/authentication'
official_rate_limit_docs: 'https://docs.keenable.ai/rate-limits'
official_pricing_docs: 'https://docs.keenable.ai/pricing'
official_search_docs: 'https://docs.keenable.ai/products/search'
official_fetch_docs: 'https://docs.keenable.ai/products/fetch'
official_pricing: 'https://keenable.ai/pricing'
official_signup: 'https://app.keenable.ai/signup'
repository: UNRESOLVED
api_base_url: 'https://api.keenable.ai'
capabilities:
  search: true
  fetch: true
  domain_search: false
  dynamic_rendering: UNRESOLVED
quota:
  description: 'The adapter uses account endpoints with a key and /public endpoints without a key. Both routes send X-Keenable-Title.'
  enforcement: 'upstream-response'
  credits: '100,000 requests/month free per organization; then $4 per 1,000 requests from prepaid balance'
  rate_limit: 'Keyed 10 requests/second per organization by default, 25 after $1,000 top-ups in 90 days; keyless per-IP limits are shared by search and fetch'
  concurrency: UNRESOLVED
  search_allowance: '100,000 requests/month per organization; keyless per-IP limits and monthly budget'
  search_rate_limit: 'Keyed 10 requests/second default; keyless per-IP per-second limit shared with fetch'
  fetch_allowance: 'Shared with search in the organization monthly request allowance; each fetched URL is billed'
  fetch_rate_limit: 'Shared with search in the keyed organization limit and keyless per-IP limit'
  unit_costs: 'search.pro/search.realtime/fetch/fetch.live $4 per 1,000 requests (1 credit = $0.004); Fetch bills each page'
  failure_billing: 'Failed calls cost nothing; Time Machine fetch may bill a failed read after capture starts'
  shared_pool: 'Search and Fetch share the organization monthly allowance and prepaid balance; all keys in the organization share'
  wallet: 'Prepaid USD balance; purchased credits never expire, promotional or grant credits may expire'
  reset: 'Monthly allowance resets on the organization activation day at 00:00 UTC, using the last day of shorter months; keyless hourly reset is reported in X-RateLimit-Reset'
routing:
  model_visible_tools: [web_search, web_fetch]
  access:
    credential: 'optional'
    registration: 'recommended'
    route: 'key-then-public'
    automatic_paid_calls: true
    automatic_paid_calls_require_key: true
  search_default_order: true
  chinese_search_order: true
  fetch_order: true
  clean_fetch_order: true
  fallback_class: 'none'
  quality_intents: [general, technical, news, ai-news, chinese-community]
  fast_intents: [technical, news, ai-news, chinese-community]
  primary_role: 'search and fetch on account or public endpoints'
  anti_bot_role: 'public-page retrieval only; never bypass explicit access controls'
safety:
  private_network_blocked: true
  login_wall_behavior: stop
  challenge_page_behavior: stop
  source_url_validation: required
boundaries:
  dynamic_rendering: 'UNRESOLVED: official Fetch docs do not document JavaScript rendering; indexed copy versus live read is provider-defined'
  self_hosted: UNRESOLVED
  cloud: 'Hosted API; keyed and public endpoints use provider-managed service capacity'
validation:
  status: UNRESOLVED
  last_checked: '2026-12-22'
verification:
  oracle: 'pnpm exec vitest run e2e/oracles/provider-references.test.ts'
  entries:
    [
      e2e/contracts/check-account-routing.ts,
      e2e/contracts/check-network-services.ts,
      e2e/contracts/check-provider-contract.ts,
      e2e/contracts/check-network-quota.ts,
    ]
---
