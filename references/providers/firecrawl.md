---
id: 'firecrawl'
name: 'Firecrawl'
status: evaluating
catalog_ids: [firecrawl]
integration:
  search_role: 'search with site, date, and news support'
  fetch_role: 'ordinary page extraction'
  applied_operators: ['site', 'date', 'news']
  request_paths: ['/v2/search', '/v2/scrape']
official_docs: 'https://docs.firecrawl.dev/features/scrape'
official_pricing: 'https://www.firecrawl.dev/pricing'
official_signup: 'https://www.firecrawl.dev/referral?rid=WUS6B3V8'
repository: UNRESOLVED
api_base_url: 'https://api.firecrawl.dev'
capabilities:
  search: true
  fetch: true
  domain_search: false
  dynamic_rendering: UNRESOLVED
quota:
  description: 'The adapter uses the provider anonymous request path and is rate-limited by the service; configured keys are not sent with search or fetch requests'
  enforcement: 'upstream-response'
  credits: UNRESOLVED
  rate_limit: UNRESOLVED
  concurrency: UNRESOLVED
  search_allowance: UNRESOLVED
  search_rate_limit: UNRESOLVED
  fetch_allowance: UNRESOLVED
  fetch_rate_limit: UNRESOLVED
  unit_costs: UNRESOLVED
  failure_billing: UNRESOLVED
  shared_pool: UNRESOLVED
  wallet: UNRESOLVED
routing:
  model_visible_tools: [web_search, web_fetch]
  access:
    credential: 'ignored'
    registration: 'recommended'
    route: 'anonymous'
    automatic_paid_calls: false
  search_default_order: true
  chinese_search_order: true
  fetch_order: true
  clean_fetch_order: true
  fallback_class: 'eligible-source-tail'
  quality_intents: [technical, news, ai-news]
  fast_intents: []
  primary_role: 'search and page extraction fallback'
  anti_bot_role: 'public-page retrieval only; never bypass explicit access controls'
safety:
  private_network_blocked: true
  login_wall_behavior: stop
  challenge_page_behavior: stop
  source_url_validation: required
boundaries:
  dynamic_rendering: UNRESOLVED
  self_hosted: UNRESOLVED
  cloud: UNRESOLVED
validation:
  status: UNRESOLVED
  last_checked: '2026-12-18'
---
