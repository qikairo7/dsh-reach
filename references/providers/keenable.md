---
id: 'keenable'
name: 'Keenable'
status: evaluating
catalog_ids: [keenable]
integration:
  search_role: 'search with site and date constraints'
  fetch_role: 'ordinary URL extraction and Markdown cleaning'
  applied_operators: ['site', 'date']
  request_paths: ['/v1/search', '/v1/search/public', '/v1/fetch', '/v1/fetch/public']
official_docs: UNRESOLVED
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
  description: 'Checks the account monthly free allowance first, then uses the public path when the account route is not eligible; prepaid credits are not used'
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
  fallback_class: 'none'
  quality_intents: [general, technical, news, ai-news, chinese-community]
  fast_intents: [technical, news, ai-news, chinese-community]
  primary_role: 'search and fetch with quota preflight'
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
