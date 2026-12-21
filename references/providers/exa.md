---
id: 'exa'
name: 'Exa'
status: evaluating
catalog_ids: [exa]
integration:
  search_role: 'semantic web search and source discovery'
  fetch_role: 'page fetch through the Exa MCP tool'
  applied_operators: []
  request_paths: ['https://mcp.exa.ai/mcp']
official_docs: UNRESOLVED
official_pricing: 'https://exa.ai/pricing'
official_signup: 'https://dashboard.exa.ai'
repository: UNRESOLVED
api_base_url: 'https://mcp.exa.ai/mcp'
capabilities:
  search: true
  fetch: true
  domain_search: false
  dynamic_rendering: UNRESOLVED
quota:
  description: 'The adapter uses the public Exa MCP path and is rate-limited by the service; account keys are not read'
  enforcement: 'none'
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
    route: 'public-mcp'
    automatic_paid_calls: false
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
  dynamic_rendering: UNRESOLVED
  self_hosted: UNRESOLVED
  cloud: UNRESOLVED
validation:
  status: UNRESOLVED
  last_checked: '2026-12-18'
---
