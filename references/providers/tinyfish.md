---
id: 'tinyfish'
name: 'TinyFish'
status: evaluating
catalog_ids: [tinyfish]
integration:
  search_role: 'agent search with site, language, date, and news support'
  fetch_role: 'browser-rendered fetch for dynamic public pages'
  applied_operators: ['site', 'language', 'date', 'news']
  api_version: 'unversioned TinySearch/TinyFetch; wallet v1'
  credential_header: 'X-API-Key'
  source_url: 'Search returns result url; Fetch uses final_url after redirects when valid, otherwise the requested URL'
  request_paths: ['https://api.search.tinyfish.ai/', 'https://api.fetch.tinyfish.ai/', 'https://agent.tinyfish.ai/v1/wallet']
official_docs: 'https://docs.tinyfish.ai/'
official_pricing: 'https://www.tinyfish.ai/pricing'
official_signup: 'https://agent.tinyfish.ai/api-keys'
official_wallet: 'https://agent.tinyfish.ai/wallet'
official_search_docs: 'https://docs.tinyfish.ai/tinysearch'
official_fetch_docs: 'https://docs.tinyfish.ai/tinyfetch'
official_fetch_behavior: 'https://docs.tinyfish.ai/tinyfetch/explanation/how-fetch-reads-a-page'
official_limits: 'https://docs.tinyfish.ai/account-billing/limits'
official_wallet_docs: 'https://docs.tinyfish.ai/account-billing/wallet/api'
repository: UNRESOLVED
api_base_url: 'https://api.search.tinyfish.ai'
fetch_api_base_url: 'https://api.fetch.tinyfish.ai'
capabilities:
  search: true
  fetch: true
  domain_search: false
  dynamic_rendering: true
quota:
  description: 'Requires a key; configured keys call TinySearch and TinyFetch directly, while Wallet balance is only read on explicit manual query'
  enforcement: 'upstream-response'
  credits: 'Hobby free up to 500 searches/hour and 1,000 fetched URLs/day; Builder bills $0.005/search and $0.001/URL'
  rate_limit: 'Hobby 30 search requests/minute and 150 fetch URLs/minute; Builder 150 search/minute and 250 fetch URLs/minute'
  concurrency: UNRESOLVED
  search_allowance: '500 searches/hour on Hobby; resets daily at 00:00 UTC'
  search_rate_limit: '30 requests/minute on Hobby; 150 on Builder'
  fetch_allowance: '1000 fetched URLs/day on Hobby; resets daily at 00:00 UTC'
  fetch_rate_limit: '150 URLs/minute on Hobby; 250 on Builder'
  unit_costs: 'Builder $0.005/search and $0.001/URL; Hobby free within allowance; FastPass $3 for 60 minutes'
  failure_billing: 'Failed calls are not counted in usage or billed units'
  shared_pool: 'Hobby Search and Fetch free allowances are separate; Builder charges both to the Wallet'
  wallet: 'Hobby Search and Fetch do not consume Wallet; Builder bills Wallet; adapter reads Wallet only on manual query'
  reset: 'Daily allowances reset at 00:00 UTC; switching back to Hobby restores its allowance, resuming at next reset if already used'
routing:
  model_visible_tools: [web_search, web_fetch]
  access:
    credential: 'required'
    registration: 'required'
    route: 'keyed'
    automatic_paid_calls: true
    automatic_paid_calls_require_key: true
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
  dynamic_rendering: 'Official TinyFetch renders JavaScript-heavy pages in a real browser when needed; adapter requests markdown'
  self_hosted: UNRESOLVED
  cloud: 'Hosted TinySearch and TinyFetch APIs; Hobby Search and Fetch allowances do not draw from Wallet'
validation:
  status: UNRESOLVED
  last_checked: '2026-12-22'
verification:
  oracle: 'pnpm exec vitest run e2e/oracles/provider-references.test.ts'
  entries:
    [
      e2e/contracts/check-required-key.ts,
      e2e/contracts/check-tinyfish.ts,
      e2e/contracts/check-network-services.ts,
      e2e/contracts/check-network-quota.ts,
    ]
---
