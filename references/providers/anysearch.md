---
id: 'anysearch'
name: 'AnySearch'
status: evaluating
catalog_ids: [anysearch]
integration:
  search_role: 'general web search and source discovery'
  fetch_role: 'ordinary URL extraction and Markdown cleaning'
  applied_operators: ['language']
  api_version: 'v1'
  credential_header: 'Authorization: Bearer <API_KEY>; omitted for anonymous'
  source_url: 'Search returns results[].url; Extract validates the provider URL echo but the adapter returns the requested URL'
  request_paths: ['/v1/search', '/v1/extract']
official_docs: 'https://www.anysearch.com/docs'
official_auth_docs: 'https://www.anysearch.com/docs/auth'
official_limits_docs: 'https://www.anysearch.com/docs/usage-and-rate-limits'
official_search_docs: 'https://www.anysearch.com/docs/api-endpoints/v1-search'
official_extract_docs: 'https://www.anysearch.com/docs/api-endpoints/v1-extract'
official_pricing: 'https://anysearch.com/pricing'
official_pricing_docs: 'https://www.anysearch.com/pricing.md'
official_signup: 'https://www.anysearch.com/login?mode=signUp'
repository: 'https://github.com/anysearch-team/anysearch-dsh'
api_base_url: 'https://api.anysearch.com'
capabilities:
  search: true
  fetch: true
  domain_search: false
  dynamic_rendering: UNRESOLVED
quota:
  description: 'Configured keys use the official AnySearch API under the account; without a key the adapter uses the anonymous public path'
  enforcement: 'upstream-response'
  credits: 'Keyless 20 calls/day; Free 1000 calls/day; Student/Developer 2000 calls/day; Pro $3 per 1000 calls as one-time credit packs'
  rate_limit: 'Keyless 5 QPS; Free 10 QPS; Student/Developer and Pro 20 QPS; Enterprise 50 QPS default'
  concurrency: UNRESOLVED
  search_allowance: 'Keyless 20 calls/day per IP; Free 1000 calls/day; Student/Developer 2000 calls/day per verified account'
  search_rate_limit: 'Keyless 5 QPS; Free 10 QPS; Student/Developer and Pro 20 QPS'
  fetch_allowance: 'Shares the account daily allowance and Pro balance with Search'
  fetch_rate_limit: 'Shares the account QPS limit with Search'
  unit_costs: 'Search 1 credit per successful request; Extract 1 credit for valid content; Pro $3 per 1000 calls'
  failure_billing: 'Failed, timed-out, or invalid requests use no credits; free-plan Extract 4XX not caused by AnySearch is charged'
  shared_pool: 'Search and Extract share the account daily free quota and Pro balance; all keys under one account share the pool'
  wallet: 'No separate wallet; Pro credit packs are prepaid and do not expire'
  reset: 'Daily free quota resets at 00:00 UTC; unused free calls do not roll over; Pro credits do not expire'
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
  primary_role: 'search and ordinary URL extraction'
  anti_bot_role: 'public-page retrieval only; never bypass explicit access controls'
safety:
  private_network_blocked: true
  login_wall_behavior: stop
  challenge_page_behavior: stop
  source_url_validation: required
boundaries:
  dynamic_rendering: 'Official Extract decides server-side whether rendering is needed; rendering is not guaranteed and cannot be requested per call'
  self_hosted: UNRESOLVED
  cloud: 'Hosted official API; keyed and anonymous paths use the same provider-managed service'
validation:
  status: UNRESOLVED
  last_checked: '2026-12-22'
verification:
  oracle: 'pnpm exec vitest run e2e/oracles/provider-references.test.ts'
  entries:
    [
      e2e/contracts/check-account-routing.ts,
      e2e/contracts/check-network-services.ts,
      e2e/contracts/check-provider-adapters.ts,
      e2e/contracts/check-fetch-safety.ts,
      e2e/oracles/anysearch-private-matrix.test.ts,
    ]
---
