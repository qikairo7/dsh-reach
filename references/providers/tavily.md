---
id: 'tavily'
name: 'Tavily'
status: evaluating
catalog_ids: [tavily]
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
  description: 'Proven free account credits first, otherwise the keyless route; rate-limited by the service'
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
  free_access_mode: keyless
  search_default_order: true
  chinese_search_order: true
  fetch_order: true
  clean_fetch_order: true
  paid_search_fallback: true
  paid_fetch_fallback: true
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

# Tavily

This reference is an external-source index. Runtime behavior and tests remain authoritative.
