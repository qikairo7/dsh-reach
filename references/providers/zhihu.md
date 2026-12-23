---
id: 'zhihu'
name: 'Zhihu'
status: evaluating
catalog_ids: [zhihu, zhihu-site]
integration:
  search_role: 'Chinese web and Zhihu site search'
  fetch_role: 'not supported'
  applied_operators: ['site', 'date', 'news']
  api_version: 'v1'
  credential_header: 'Authorization: Bearer <ACCESS_SECRET>; X-Request-Timestamp'
  source_url: 'Search returns provider Url including openapi_platform UTM parameters; adapter keeps the returned URL'
  request_paths: ['/api/v1/content/global_search', '/api/v1/content/zhihu_search', '/api/v1/quota']
official_docs: 'https://developer.zhihu.com/docs'
official_auth_docs: 'https://developer.zhihu.com/docs?key=authorization'
official_quota_docs: 'https://developer.zhihu.com/docs?key=quota'
official_pricing_docs: 'https://developer.zhihu.com/docs?key=billing_price'
official_global_search_docs: 'https://developer.zhihu.com/docs?key=global_search'
official_site_search_docs: 'https://developer.zhihu.com/docs?key=zhihu_search'
official_pricing: 'https://developer.zhihu.com/docs?key=billing_price'
official_signup: 'https://developer.zhihu.com'
repository: UNRESOLVED
api_base_url: 'https://developer.zhihu.com'
capabilities:
  search: true
  fetch: false
  domain_search: false
  dynamic_rendering: UNRESOLVED
quota:
  description: 'Requires a key; configured keys call the official search endpoints directly, while daily quota is only read on explicit manual query'
  enforcement: 'upstream-response'
  credits: 'Daily free quota varies by account and service; paid prices after free quota are global search ¥5 per 1,000 and Zhihu search ¥20 per 1,000'
  rate_limit: UNRESOLVED
  concurrency: UNRESOLVED
  search_allowance: 'Daily free quota by natural day; amount and shared groups are shown in /api/v1/quota and personal center'
  search_rate_limit: UNRESOLVED
  fetch_allowance: UNRESOLVED
  fetch_rate_limit: UNRESOLVED
  unit_costs: 'After daily free quota: global search ¥5 per 1,000 calls; Zhihu search ¥20 per 1,000 calls'
  failure_billing: 'Authentication failures, invalid parameters, and rate-limited requests are not charged'
  shared_pool: 'Some Zhihu services share a daily quota group; multiple Access Secrets under the same Zhihu account share the account quota'
  wallet: 'Free daily quota followed by trial or recharge balance per official pricing'
  reset: 'Daily free quota resets at 00:00 Beijing time; unused quota does not carry over'
routing:
  model_visible_tools: [web_search]
  access:
    credential: 'required'
    registration: 'required'
    route: 'keyed'
    automatic_paid_calls: true
    automatic_paid_calls_require_key: true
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
  dynamic_rendering: 'Not applicable to this search-only integration; the adapter exposes no fetch path'
  self_hosted: UNRESOLVED
  cloud: 'Hosted developer API; search results require an Access Secret and are provider-indexed'
validation:
  status: UNRESOLVED
  last_checked: '2026-12-22'
verification:
  oracle: 'pnpm exec vitest run e2e/oracles/provider-references.test.ts'
  entries:
    [
      e2e/contracts/check-account-routing.ts,
      e2e/contracts/check-required-key.ts,
      e2e/contracts/check-network-services.ts,
      e2e/contracts/check-routing-tables.ts,
      e2e/contracts/check-network-quota.ts,
    ]
---
