---
id: 'tinyfish'
name: 'TinyFish'
status: evaluating
catalog_ids: [tinyfish]
integration:
  search_role: 'agent search with site, language, date, and news support'
  fetch_role: 'browser-rendered fetch for dynamic public pages'
  applied_operators: ['site', 'language', 'date', 'news']
  request_paths: ['https://api.search.tinyfish.ai/', 'https://api.fetch.tinyfish.ai/', '/v1/wallet']
official_docs: 'https://docs.tinyfish.ai/'
official_pricing: 'https://www.tinyfish.ai/pricing'
official_signup: 'https://agent.tinyfish.ai/api-keys'
official_wallet: 'https://agent.tinyfish.ai/wallet'
official_search_docs: 'https://docs.tinyfish.ai/tinysearch'
official_fetch_docs: 'https://docs.tinyfish.ai/tinyfetch'
official_fetch_behavior: 'https://docs.tinyfish.ai/tinyfetch/explanation/how-fetch-reads-a-page'
official_limits: 'https://docs.tinyfish.ai/account-billing/limits'
repository: UNRESOLVED
api_base_url: 'https://api.search.tinyfish.ai'
fetch_api_base_url: 'https://api.fetch.tinyfish.ai'
capabilities:
  search: true
  fetch: true
  domain_search: false
  dynamic_rendering: true
quota:
  description: 'Requires a key and checks the official wallet before automatic calls; zero or unavailable balance skips the provider'
  enforcement: 'local-preflight'
  credits: UNRESOLVED
  rate_limit: '30 searches/minute; 150 fetched URLs/minute'
  concurrency: UNRESOLVED
  search_allowance: '500 searches/hour'
  search_rate_limit: '30 requests/minute'
  fetch_allowance: '1000 fetched URLs/day'
  fetch_rate_limit: '150 requests/minute'
  unit_costs: UNRESOLVED
  failure_billing: UNRESOLVED
  shared_pool: UNRESOLVED
  wallet: 'Search and Fetch do not consume Wallet balance'
routing:
  model_visible_tools: [web_search, web_fetch]
  access:
    credential: 'required'
    registration: 'required'
    route: 'key-and-wallet-preflight'
    automatic_paid_calls: false
  search_default_order: true
  chinese_search_order: true
  fetch_order: true
  clean_fetch_order: true
  fallback_class: 'eligible-source-tail'
  quality_intents: [technical, news, ai-news]
  fast_intents: []
  primary_role: 'agent search and browser-rendered fetch'
  anti_bot_role: 'public-page retrieval only; never bypass explicit access controls'
safety:
  private_network_blocked: true
  login_wall_behavior: stop
  challenge_page_behavior: stop
  source_url_validation: required
boundaries:
  dynamic_rendering: 'JavaScript-heavy public pages were fetched successfully in isolated DSH; provider-side allowance rules remain external observations'
  self_hosted: UNRESOLVED
  cloud: 'Hosted TinySearch and TinyFetch APIs; Hobby Search and Fetch allowances do not draw from Wallet'
validation:
  status: UNRESOLVED
  last_checked: '2026-12-18'
---
