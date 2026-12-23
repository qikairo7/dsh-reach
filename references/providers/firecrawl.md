---
id: 'firecrawl'
name: 'Firecrawl'
status: evaluating
catalog_ids: [firecrawl]
integration:
  search_role: 'search with site, date, and news support'
  fetch_role: 'ordinary page extraction'
  applied_operators: ['site', 'date', 'news']
  api_version: 'v2'
  credential_header: 'Authorization: Bearer <API_KEY>; omitted without a key'
  source_url: 'Search returns result url; Scrape uses metadata.url when present, otherwise the requested URL'
  request_paths: ['/v2/search', '/v2/scrape']
official_docs: 'https://docs.firecrawl.dev/'
official_search_docs: 'https://docs.firecrawl.dev/features/search'
official_scrape_docs: 'https://docs.firecrawl.dev/features/scrape'
official_rate_limit_docs: 'https://docs.firecrawl.dev/rate-limits'
official_pricing: 'https://www.firecrawl.dev/pricing'
official_signup: 'https://www.firecrawl.dev/referral?rid=WUS6B3V8'
repository: 'https://github.com/firecrawl/firecrawl'
api_base_url: 'https://api.firecrawl.dev'
capabilities:
  search: true
  fetch: true
  domain_search: false
  dynamic_rendering: true
quota:
  description: 'Configured keys use the official Firecrawl API under the account; without a key the adapter uses the anonymous path'
  enforcement: 'upstream-response'
  credits: 'Free 1,000 credits/month; Hobby 15,000/$19; Standard 100,000/$99; Growth 500,000/$399; Scale 1,000,000/$749; Enterprise custom'
  rate_limit: 'Free 10 requests/minute per endpoint; Hobby 100; Standard 500; Growth 5,000; Scale 10,000'
  concurrency: 'Free 2; Hobby 5; Standard 25; Growth 50; Scale 100'
  search_allowance: 'Shares the monthly credit balance with Scrape; Search costs 2 credits per 10 results'
  search_rate_limit: 'Free 10 requests/minute; paid plans 100-10,000 requests/minute'
  fetch_allowance: 'Shares the monthly credit balance with Search; Scrape costs 1 credit per page'
  fetch_rate_limit: 'Free 10 requests/minute; paid plans 100-10,000 requests/minute'
  unit_costs: 'Search 2 credits per 10 results; Scrape 1 credit/page; JSON/Question/Highlight +4 credits/page; PDF +1 credit/page'
  failure_billing: 'Scrape with no result or target 401/403/429 is not charged; target 404/500 still costs 1 credit'
  shared_pool: 'Search and Scrape share one credit balance across endpoints'
  wallet: 'Free 1,000 credits/month; paid plans include monthly credits and optional pay-as-you-go'
  reset: 'Free and monthly credits refresh monthly; unused credits roll over only on Scale (one month) and Enterprise'
routing:
  model_visible_tools: [web_search, web_fetch]
  access:
    credential: 'optional'
    registration: 'recommended'
    route: 'key-then-public'
    automatic_paid_calls: true
    automatic_paid_calls_require_key: true
  search_default_order: true
  chinese_search_order: true
  fetch_order: true
  clean_fetch_order: true
  fallback_class: 'eligible-source-tail'
  quality_intents: [technical, news, ai-news]
  fast_intents: []
  primary_role: 'search and page extraction fallback'
  anti_bot_role: 'public-page retrieval only; never bypass explicit access controls'
safety:
  private_network_blocked: true
  login_wall_behavior: stop
  challenge_page_behavior: stop
  source_url_validation: required
boundaries:
  dynamic_rendering: 'Official Scrape documentation states it handles JS-heavy pages and dynamic apps; provider-side rendering behavior remains external'
  self_hosted: UNRESOLVED
  cloud: 'Hosted API; keyless and keyed paths use provider-managed capacity'
validation:
  status: UNRESOLVED
  last_checked: '2026-12-22'
verification:
  oracle: 'pnpm exec vitest run e2e/oracles/provider-references.test.ts'
  entries:
    [
      e2e/contracts/check-account-routing.ts,
      e2e/contracts/check-network-services.ts,
      e2e/contracts/check-firecrawl.ts,
      e2e/contracts/check-fetch-safety.ts,
    ]
---
