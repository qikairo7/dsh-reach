---
id: 'zhihu'
name: 'Zhihu'
status: evaluating
catalog_ids: [zhihu, zhihu-site]
integration:
  search_role: 'Chinese web and Zhihu site search'
  fetch_role: 'not supported'
  applied_operators: ['site', 'date', 'news']
  request_paths: ['/api/v1/search', '/api/v1/quota']
official_docs: 'https://developer.zhihu.com/docs'
official_pricing: UNRESOLVED
official_signup: 'https://developer.zhihu.com'
repository: UNRESOLVED
api_base_url: 'https://developer.zhihu.com'
capabilities:
  search: true
  fetch: false
  domain_search: false
  dynamic_rendering: UNRESOLVED
quota:
  description: 'Requires a key; web and site search use separate daily allowances, stopping when either is insufficient and never using paid balance'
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
  model_visible_tools: [web_search]
  access:
    credential: 'required'
    registration: 'required'
    route: 'key-and-daily-quota'
    automatic_paid_calls: false
  search_default_order: false
  chinese_search_order: true
  fetch_order: false
  clean_fetch_order: false
  fallback_class: 'none'
  quality_intents: [chinese-community]
  fast_intents: [chinese-community]
  primary_role: 'Chinese and Zhihu site search'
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
