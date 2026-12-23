---
id: 'crawl4ai'
name: 'Crawl4AI'
status: evaluating
catalog_ids: [crawl4ai]
integration:
  search_role: 'cloud search for complex public pages'
  fetch_role: 'cloud scrape for complex public pages'
  applied_operators: []
  api_version: 'Cloud toolkit unversioned; open-source library docs v0.9.x'
  credential_header: 'Authorization: Bearer <API_KEY>'
  source_url: 'Search returns row url; Scrape returns the requested URL'
  request_paths: ['/tools/search', '/tools/scrape']
official_docs: 'https://docs.crawl4ai.com/'
official_pricing: 'https://crawl4ai.com/pricing'
official_signup: 'https://crawl4ai.com/r/qhyqhy-aaf3'
official_cloud_docs: 'https://crawl4ai.com/docs'
official_toolkit_docs: 'https://crawl4ai.com/docs/toolkit'
official_errors_docs: 'https://crawl4ai.com/docs/errors'
repository: 'https://github.com/unclecode/crawl4ai'
api_base_url: 'https://api.crawl4ai.com'
capabilities:
  search: true
  fetch: true
  domain_search: false
  dynamic_rendering: true
quota:
  description: 'Requires a key; configured keys call the official tools directly, while x-c4-balance headers and rate-limit responses are observed without preflight'
  enforcement: 'response-observation'
  credits: 'Free 1,000 credits/month; Starter 10,000/$10; Builder 125,000/$99; Scale 750,000/$499; Enterprise custom'
  rate_limit: 'Free 10 requests/minute; Starter 120; Builder 600; Scale 1,500'
  concurrency: 'Free 2; Starter 10; Builder 27; Scale 50'
  search_allowance: 'Search costs 1.1 credits; shared monthly credit pool'
  search_rate_limit: 'Same plan requests/minute as all tools'
  fetch_allowance: 'Plain page 0.1 credit, real browser page 0.8, hard site 3; shared monthly credit pool'
  fetch_rate_limit: 'Same plan requests/minute as all tools'
  unit_costs: '1 credit=$0.001; plain page 0.1, real browser page 0.8, hard site 3, search 1.1; cached result half'
  failure_billing: 'Failed calls are free; 504 timeout is free'
  shared_pool: 'All tools share one monthly credit pool; extra credits never expire'
  wallet: 'Plan credits and extra credits; no separate Wallet balance endpoint used by this adapter'
  reset: 'Monthly plan allowance resets on the 1st; extra credits never expire'
routing:
  model_visible_tools: [web_search, web_fetch]
  access:
    credential: 'required'
    registration: 'required'
    route: 'key-and-provider-response'
    automatic_paid_calls: true
    automatic_paid_calls_require_key: true
  search_default_order: true
  chinese_search_order: true
  fetch_order: true
  clean_fetch_order: true
  fallback_class: 'eligible-source-tail'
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
  dynamic_rendering: 'Official pricing distinguishes a real browser page at 0.8 credit; a dynamic public page was fetched successfully in isolated DSH'
  self_hosted: 'Open-source library can run locally or in Docker; browser, proxy and hosting costs remain with the operator'
  cloud: 'Hosted API uses one key and provider-managed service capacity; browser and proxy behavior remains provider-defined'
validation:
  status: UNRESOLVED
  last_checked: '2026-12-22'
verification:
  oracle: 'pnpm exec vitest run e2e/oracles/provider-references.test.ts'
  entries:
    [
      e2e/contracts/check-required-key.ts,
      e2e/contracts/check-network-services.ts,
      e2e/contracts/check-provider-contract.ts,
      e2e/contracts/check-routing-tables.ts,
    ]
---
