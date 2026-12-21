---
id: 'tavily'
name: 'Tavily'
status: evaluating
catalog_ids: [tavily]
integration:
  search_role: 'AI search, domain search, date filtering, and news freshness'
  fetch_role: 'basic Markdown extraction'
  applied_operators: ['site', 'language', 'date', 'news']
  request_paths: ['/search', '/extract']
official_docs: UNRESOLVED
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
  description: 'Checks free account allowance first, then uses the official public path when the account route is not eligible; automatic routing does not use paid allowance'
  enforcement: 'local-preflight'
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
    credential: 'optional'
    registration: 'recommended'
    route: 'account-free-then-public'
    automatic_paid_calls: false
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
  dynamic_rendering: UNRESOLVED
  self_hosted: UNRESOLVED
  cloud: UNRESOLVED
validation:
  status: UNRESOLVED
  last_checked: '2026-12-18'
---
