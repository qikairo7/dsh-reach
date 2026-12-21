---
id: 'anysearch'
name: 'AnySearch'
status: evaluating
catalog_ids: [anysearch]
integration:
  search_role: 'general web search and source discovery'
  fetch_role: 'ordinary URL extraction and Markdown cleaning'
  applied_operators: ['language']
  request_paths: ['/v1/search', '/v1/extract']
official_docs: 'https://www.anysearch.com/docs/auth'
official_pricing: 'https://anysearch.com/pricing'
official_signup: 'https://www.anysearch.com/login?mode=signUp'
repository: 'https://github.com/anysearch-team/anysearch-dsh'
api_base_url: 'https://api.anysearch.com'
capabilities:
  search: true
  fetch: true
  domain_search: false
  dynamic_rendering: UNRESOLVED
quota:
  description: 'The adapter uses the provider public path; AnySearch account, allowance, and rate-limit rules remain authoritative'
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
    credential: 'unused'
    registration: 'recommended'
    route: 'public-anonymous'
    automatic_paid_calls: false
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
  dynamic_rendering: UNRESOLVED
  self_hosted: UNRESOLVED
  cloud: UNRESOLVED
validation:
  status: UNRESOLVED
  last_checked: '2026-12-18'
---
