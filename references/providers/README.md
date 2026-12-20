# Provider reference schema check

This check is intentionally small. It verifies that each external provider reference keeps the required routing and quota fields, while leaving volatile values sourced from official pages.

Required provider references:

- anysearch
- keenable
- tavily
- firecrawl
- tinyfish
- Crawl4AI
- zhihu
- exa

Required fields per file:

- `id`
- `name`
- `capabilities`
- `quota`
- `routing`
- `safety`
- `validation`

TinyFish must describe Search as `500 searches/hour` and Fetch as `1000 URLs/day`.
Crawl4AI must describe `1000 credits/month`, shared tool credits, `10 requests/minute`, and concurrency `2`.
