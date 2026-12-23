---
id: 'tavily'
name: 'Tavily'
status: evaluating
catalog_ids: [tavily]
integration:
  search_role: 'AI search, domain search, date filtering, and news freshness'
  fetch_role: 'basic Markdown extraction'
  applied_operators: ['site', 'language', 'date', 'news']
  api_version: 'unversioned'
  credential_header: 'Authorization: Bearer <API_KEY>; X-Tavily-Access-Mode: keyless without a key'
  source_url: 'Search returns result url; Fetch returns the requested URL even when Extract returns a different result url'
  request_paths: ['/search', '/extract']
official_docs: 'https://docs.tavily.com/'
official_search_docs: 'https://docs.tavily.com/documentation/api-reference/endpoint/search'
official_fetch_docs: 'https://docs.tavily.com/documentation/api-reference/endpoint/extract'
official_credits_docs: 'https://docs.tavily.com/documentation/api-credits'
official_rate_limit_docs: 'https://docs.tavily.com/documentation/rate-limits'
official_pricing: 'https://www.tavily.com/pricing'
official_signup: 'https://app.tavily.com'
repository: UNRESOLVED
api_base_url: 'https://api.tavily.com'
capabilities:
  search: true
  fetch: true
  domain_search: true
  dynamic_rendering: UNRESOLVED
quota:
  description: 'Configured keys use the official Tavily API under the account; without a key the adapter sends X-Tavily-Access-Mode: keyless'
  enforcement: 'upstream-response'
  credits: 'Researcher free 1,000 credits/month; Project 4,000/$30; Bootstrap 15,000/$100; Startup 38,000/$220; Growth 100,000/$500; PAYGO $0.008/credit'
  rate_limit: 'Researcher 100 RPM; PAYGO/Project/Bootstrap/Startup 1,000 RPM; Growth/Scale 1,500 RPM; Enterprise custom'
  concurrency: UNRESOLVED
  search_allowance: 'Researcher 1,000 credits/month; search basic costs 1 credit, advanced 2'
  search_rate_limit: 'Researcher 100 RPM; paid plans 1,000-1,500 RPM'
  fetch_allowance: 'Shares the account API credit pool with Search; Extract bills successful URLs'
  fetch_rate_limit: 'Same per-plan RPM as Search; Extract has no separate lower limit listed'
  unit_costs: 'Search basic 1 credit, advanced 2; Extract basic 1 credit per 5 successful URLs, advanced 2 per 5'
  failure_billing: 'Failed URL extractions are not charged; failed Map requests are not charged; Search failure billing UNRESOLVED'
  shared_pool: 'Search and Extract draw from the same account API credit pool'
  wallet: 'Account API credits; pay-as-you-go is available after plan credits are exhausted'
  reset: 'Monthly API credits reset on the first day of each month regardless of billing date'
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
  fallback_class: 'eligible-source-tail'
  quality_intents: [technical, news, ai-news]
  fast_intents: [news, ai-news]
  primary_role: 'AI search, extract and crawl'
  anti_bot_role: 'public-page retrieval only; never bypass explicit access controls'
safety:
  private_network_blocked: true
  login_wall_behavior: stop
  challenge_page_behavior: stop
  source_url_validation: required
boundaries:
  dynamic_rendering: 'UNRESOLVED for this adapter: official Extract supports JavaScript-rendered pages at advanced depth, while the adapter sends basic depth'
  self_hosted: UNRESOLVED
  cloud: 'Hosted API; keyless mode uses X-Tavily-Access-Mode: keyless and keyed mode uses the configured account'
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
      e2e/contracts/check-provider-contract.ts,
    ]
---
