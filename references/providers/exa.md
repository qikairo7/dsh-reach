---
id: 'exa'
name: 'Exa'
status: evaluating
catalog_ids: [exa]
integration:
  search_role: 'semantic web search and source discovery'
  fetch_role: 'page fetch through the Exa official Contents API or public MCP tool'
  applied_operators: []
  api_version: 'unversioned REST; MCP protocol 2025-06-18'
  credential_header: 'API key header on official REST/MCP; omitted on public MCP'
  source_url: 'Search returns result url; keyed Contents uses the returned result url when valid, otherwise the requested URL; public MCP fetch returns the requested URL'
  request_paths: ['https://api.exa.ai/search', 'https://api.exa.ai/contents', 'https://mcp.exa.ai/mcp']
official_docs: 'https://exa.ai/docs/reference/search'
official_fetch_docs: 'https://exa.ai/docs/reference/get-contents'
official_mcp_docs: 'https://exa.ai/docs/get-started/exa-mcp'
official_pricing_docs: 'https://exa.ai/docs/admin/pricing'
official_billing_docs: 'https://exa.ai/docs/admin/billing'
official_pricing: 'https://exa.ai/pricing'
official_signup: 'https://dashboard.exa.ai'
repository: UNRESOLVED
api_base_url: 'https://api.exa.ai'
capabilities:
  search: true
  fetch: true
  domain_search: false
  dynamic_rendering: true
quota:
  description: 'Configured keys use the official Exa Search and Contents APIs under the account; without an official-route key the adapter uses the public MCP path'
  enforcement: 'upstream-response'
  credits: 'Starter $10 credits/month; Developer prepaid pay-as-you-go; Growth annual; Enterprise custom'
  rate_limit: 'Starter 10 QPS search, Developer 25 QPS, Growth 50 QPS; /contents 100 QPS; public MCP free rate limit'
  concurrency: UNRESOLVED
  search_allowance: 'Starter $10 credits/month; /search auto/fast $7 per 1,000 requests and lite $4 per 1,000'
  search_rate_limit: 'Starter 10 QPS; Developer 25 QPS; Growth 50 QPS'
  fetch_allowance: 'Starter $10 credits/month; /contents $1 per 1,000 pages per content type'
  fetch_rate_limit: '/contents 100 QPS on Starter, Developer and Growth'
  unit_costs: '/search auto/fast $7 per 1,000 requests plus $1 per 1,000 results above 10; /contents $1 per 1,000 pages per content type'
  failure_billing: '503 requests are not processed and not billed; other failure billing UNRESOLVED'
  shared_pool: 'Search and Contents share the team credit balance'
  wallet: 'Prepaid team credits; Starter free grant resets monthly'
  reset: 'Starter free balance resets to $10 on the first day of each calendar month; unused grant does not accumulate'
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
  fallback_class: 'none'
  quality_intents: [general, technical, news, ai-news, chinese-community]
  fast_intents: [technical]
  primary_role: 'semantic search and source discovery'
  anti_bot_role: 'public-page retrieval only; never bypass explicit access controls'
safety:
  private_network_blocked: true
  login_wall_behavior: stop
  challenge_page_behavior: stop
  source_url_validation: required
boundaries:
  dynamic_rendering: 'Official Contents handles JavaScript-rendered pages; public MCP fetch is text extraction and is not separately verified'
  self_hosted: UNRESOLVED
  cloud: 'Hosted REST API with account key or public MCP path; keyless MCP requires direct IPv4 per official docs'
validation:
  status: UNRESOLVED
  last_checked: '2026-12-22'
verification:
  oracle: 'pnpm exec vitest run e2e/oracles/provider-references.test.ts'
  entries:
    [
      e2e/contracts/check-account-routing.ts,
      e2e/contracts/check-exa-keyed.ts,
      e2e/contracts/check-network-services.ts,
      e2e/contracts/check-provider-contract.ts,
    ]
---
