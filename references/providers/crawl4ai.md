---
id: 'crawl4ai'
name: 'Crawl4AI'
status: evaluating
catalog_ids: [crawl4ai]
official_docs: 'https://docs.crawl4ai.com/'
official_pricing: 'https://crawl4ai.com/pricing'
official_signup: 'https://crawl4ai.com/r/qhyqhy-aaf3'
official_cloud_docs: 'https://crawl4ai.com/docs'
repository: 'https://github.com/unclecode/crawl4ai'
api_base_url: 'https://api.crawl4ai.com'
capabilities:
  search: true
  fetch: true
  domain_search: false
  dynamic_rendering: true
quota:
  description: 'Uses the configured key automatically and skips after a server rejection when the balance is zero; view the balance in the provider dashboard'
  credits: '1000 credits/month'
  rate_limit: '10 requests/minute'
  concurrency: 2
  search_allowance: UNRESOLVED
  search_rate_limit: UNRESOLVED
  fetch_allowance: UNRESOLVED
  fetch_rate_limit: UNRESOLVED
  unit_costs: 'plain page 0.1 credit; real browser page 0.8 credit; hard site 3 credits'
  failure_billing: 'Failed calls are free'
  shared_pool: 'scrape, extract, search, serp and answer share the same monthly credit pool'
  wallet: UNRESOLVED
routing:
  model_visible_tools: [web_search, web_fetch]
  free_access_mode: keyed
  search_default_order: true
  chinese_search_order: true
  fetch_order: true
  clean_fetch_order: true
  paid_search_fallback: true
  paid_fetch_fallback: true
  quality_intents: [technical]
  fast_intents: []
  primary_role: 'cloud scrape, extract, search and page fetch'
  anti_bot_role: 'public-page retrieval only; never bypass explicit access controls'
safety:
  private_network_blocked: true
  login_wall_behavior: stop
  challenge_page_behavior: stop
  source_url_validation: required
boundaries:
  dynamic_rendering: 'Cloud handles JavaScript-heavy pages and bot walls automatically; self-hosted use requires operator-managed browser and proxy settings'
  self_hosted: 'Open-source library can run locally or in Docker; browser, proxy and hosting costs remain with the operator'
  cloud: 'Hosted API uses one key and shared monthly credits; cloud handles browsers and proxies'
validation:
  status: UNRESOLVED
  last_checked: '2026-12-18'
---

# Crawl4AI

This reference is an external-source index. Runtime behavior and tests remain authoritative.
